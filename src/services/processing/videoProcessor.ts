import { pubSubService } from '../messaging/pubSubService';
import { logger } from '../../config/logger';
import Video from '../../db/models/Video';
import Channel from '../../db/models/Channel';
import IngestJob from '../../db/models/IngestJob';
import {
  transcriptCacheService,
  ClaimResult,
  CACHE_IMPORT_STAGE,
  WAITING_CACHE_STAGE,
} from '../transcription/transcriptCacheService';
import { cacheImportQueue } from '../transcription/cacheImportQueue';
import { config } from '../../config/environment';

/**
 * Service for handling video processing tasks
 */
export class VideoProcessorService {
  /**
   * Queues videos for processing via Google Cloud Pub/Sub
   * @param videoIds Array of video IDs to process
   * @returns Number of videos successfully queued
   */
  async queueVideosForProcessing(videoIds: string[]): Promise<number> {
    try {
      // Filter out any undefined, null, or empty values
      const validVideoIds = videoIds.filter(id => id && id.trim().length > 0);
      
      if (validVideoIds.length === 0) {
        logger.warn('No valid video IDs provided');
        return 0;
      }
      
      logger.info(`Queueing ${validVideoIds.length} videos for processing`);
      
      // Get videos with their channel information
      const videos = await Video.findAll({
        where: { id: validVideoIds },
        include: [{
          model: Channel,
          as: 'channel',
          attributes: ['id', 'userId', 'name'],
          required: true // Ensure only videos with valid channel associations are returned
        }, {
          // Transcription API videos carry the tier the buyer paid for (T2); dashboard
          // videos have no job and send neither field (worker defaults: standard, en).
          model: IngestJob,
          as: 'ingestJob',
          attributes: ['quality', 'language'],
          required: false
        }]
      });
      
      // Log the video IDs that were successfully found
      logger.info(`Found ${videos.length} videos with valid channel associations out of ${validVideoIds.length} requested IDs`);
      
      if (videos.length === 0) {
        logger.warn('No videos found for the provided IDs');
        return 0;
      }
      
      let queuedCount = 0;
      
      // Queue each video for processing
      for (const video of videos) {
        try {
          if (!video.channel) {
            logger.warn(`Video ${video.id} is not associated with a channel`);
            continue;
          }
          
          // Create video URL from ID
          const videoUrl = `https://www.youtube.com/watch?v=${video.youtubeId}`;
          
          const ingestJob = (video as Video & { ingestJob?: Pick<IngestJob, 'quality' | 'language'> | null }).ingestJob;
          const quality = ingestJob?.quality;
          const language = ingestJob ? (ingestJob.language ?? video.language ?? undefined) : undefined;

          // Transcript cache (T2-P3): hit -> import the cached object, wait -> someone is
          // transcribing it now, create -> this video transcribes it. Keyed on the
          // REQUESTED tier and language (R7). A completed video being re-processed skips
          // the claim (it would hit itself) and drops its pointer, so its completion
          // records the requested key instead of overwriting the row it was served from.
          let claimed: ClaimResult | null = null;
          if (video.processingStatus !== 'completed') {
            const requestedLanguage = (ingestJob ? (ingestJob.language ?? video.language) : video.language) ?? 'en';
            claimed = await transcriptCacheService.claim(video, quality ?? 'standard', requestedLanguage);
          } else if (video.transcriptCacheId) {
            await video.update({ transcriptCacheId: null });
          }

          if (claimed?.kind === 'hit') {
            await video.update({
              transcriptCacheId: claimed.row.id,
              processingStatus: 'processing',
              processingProgress: 0,
              processingStage: CACHE_IMPORT_STAGE,
              processingLastUpdated: new Date()
            });
            try {
              await cacheImportQueue.enqueue({ videoId: video.id, cacheId: claimed.row.id });
              logger.info(`Video ${video.id}: cache hit on ${claimed.row.id}; importing without transcription`);
              queuedCount++;
              continue;
            } catch (enqueueError: unknown) {
              // Redis down: transcribe instead. The video is no longer served by that row.
              logger.warn(`Video ${video.id}: cache import unavailable, publishing for transcription instead: ${enqueueError instanceof Error ? enqueueError.message : enqueueError}`);
              await video.update({ transcriptCacheId: null, processingStage: null });
              claimed = null;
            }
          } else if (claimed?.kind === 'wait') {
            await video.update({
              transcriptCacheId: claimed.row.id,
              processingStatus: 'pending',
              processingProgress: 0,
              processingStage: WAITING_CACHE_STAGE,
              processingLastUpdated: new Date()
            });
            // The creator may have completed between the claim and this stamp; its fan-out
            // would then have missed us.
            await transcriptCacheService.releaseIfCompleted(claimed.row.id);
            logger.info(`Video ${video.id}: waiting on in-flight transcription ${claimed.row.id}`);
            queuedCount++;
            continue;
          } else if (claimed?.kind === 'create') {
            await video.update({ transcriptCacheId: claimed.row.id });
          }

          // Log the values being used for processing
          logger.info(`Processing video - ID: ${video.id}, YouTube ID: ${video.youtubeId}, Channel ID: ${video.channel.id}, User ID: ${video.channel.userId}, Model Type: ${config.gcp.processing.defaultModelType}, Quality: ${quality ?? 'default'}`);

          // Publish message to Pub/Sub
          try {
            await pubSubService.publishVideoProcessingMessage({
              video: {
                id: video.id, // Use the database ID instead of youtubeId
                url: videoUrl,
                title: video.title,
                duration: video.duration
              },
              channel: {
                id: video.channel.id,
                name: video.channel.name
              },
              user: {
                id: video.channel.userId
              },
              model_type: config.gcp.processing.defaultModelType,
              quality,
              language
            });
          } catch (publishError: unknown) {
            if (claimed?.kind === 'create') {
              // Nobody will transcribe the claimed row: fail it and anyone already waiting.
              const reason = publishError instanceof Error ? publishError.message : String(publishError);
              try {
                await transcriptCacheService.failRowAndWaiters(claimed.row.id, `Failed to queue for processing: ${reason}`);
              } catch (releaseError: unknown) {
                logger.error(`Video ${video.id}: could not fail cache ${claimed.row.id} after a publish error: ${releaseError instanceof Error ? releaseError.message : releaseError}`);
              }
            }
            throw publishError;
          }

          // Update video status to processing
          await video.update({
            processingStatus: 'processing',
            processingProgress: 0
          });
          
          queuedCount++;
        } catch (error: any) {
          logger.error(`Error queueing video ${video.id} for processing:`, error);
          // Continue with other videos even if one fails
        }
      }
      
      logger.info(`Successfully queued ${queuedCount} videos for processing`);
      return queuedCount;
    } catch (error: any) {
      logger.error('Error in queueVideosForProcessing:', error);
      throw new Error(`Failed to queue videos for processing: ${error.message}`);
    }
  }
}

// Export singleton instance
export const videoProcessorService = new VideoProcessorService();