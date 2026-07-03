import Channel from '../../db/models/Channel';
import Video from '../../db/models/Video';
import { fetchVideoDetails, canProcessVideo } from '../youtube/videoFetcher';
import { videoProcessorService } from '../processing/videoProcessor';
import { parseDuration } from '../../utils/helpers';
import { config } from '../../config/environment';
import { problems } from '../../api/middlewares/problemDetails';
import { logger } from '../../config/logger';

const YOUTUBE_VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

/**
 * /v1 write-side ingestion (DM1: video only). Creates the Source row and
 * hands it to the EXISTING async video pipeline — Pub/Sub
 * video-processing-requests -> transcriptor -> progress topic ->
 * videoProcStatusSubscriber, which updates videos.processing_status. The
 * /v1 Source status (queued -> ingesting -> ready/error) is a pure read
 * mapping over that column (mappers.ts), so pipeline progress surfaces
 * through GET /v1/sources/{id} with no extra wiring.
 */
class V1IngestionService {
  /**
   * Add a YouTube video to a channel and queue it for transcription.
   * Returns the created Video still in its `pending` (-> `queued`) state:
   * the 202 body reflects acceptance; processing advances asynchronously.
   */
  async addVideoSource(channel: Channel, youtubeVideoId: string): Promise<Video> {
    if (!YOUTUBE_VIDEO_ID_PATTERN.test(youtubeVideoId)) {
      throw problems.badRequest('youtube_video_id is not a valid YouTube video id.', [
        { field: 'youtube_video_id', message: 'must be an 11-character YouTube video id' }
      ]);
    }

    const existing = await Video.findOne({
      where: { channelId: channel.id, youtubeId: youtubeVideoId }
    });
    if (existing) {
      throw problems.conflict(
        `Video '${youtubeVideoId}' already exists in channel '${channel.id}' as source '${existing.id}'.`
      );
    }

    const details = await fetchVideoDetails([youtubeVideoId], config.youtube.apiKey);
    const item = details?.items?.[0];
    if (!item) {
      throw problems.badRequest(
        `YouTube video '${youtubeVideoId}' could not be found (or the YouTube Data API is unavailable).`,
        [{ field: 'youtube_video_id', message: 'video not found on YouTube' }]
      );
    }

    const privacyStatus = item.status?.privacyStatus || null;
    if (!canProcessVideo(privacyStatus, channel.channelType)) {
      throw problems.badRequest(
        `YouTube video '${youtubeVideoId}' is ${privacyStatus} and cannot be transcribed.`,
        [{ field: 'youtube_video_id', message: `video is ${privacyStatus}` }]
      );
    }

    const video = await Video.create({
      youtubeId: youtubeVideoId,
      title: item.snippet.title,
      description: item.snippet.description,
      thumbnailUrl: item.snippet.thumbnails?.default?.url || '',
      channelId: channel.id,
      status: 'active',
      processingStatus: 'pending',
      selectedForProcessing: true,
      publishedAt: item.snippet.publishedAt ? new Date(item.snippet.publishedAt) : undefined,
      duration: item.contentDetails.duration,
      durationSeconds: parseDuration(item.contentDetails.duration),
      viewCount: parseInt(item.statistics?.viewCount || '0', 10) || 0,
      likeCount: parseInt(item.statistics?.likeCount || '0', 10) || 0,
      privacyStatus,
      processingProgress: 0,
      processingError: null
    });

    // Reuse the existing pipeline entry point (publishes the canonical
    // video-processing-requests message and flips the row to `processing`).
    let queuedCount = 0;
    try {
      queuedCount = await videoProcessorService.queueVideosForProcessing([video.id]);
    } catch (error: any) {
      logger.error(`v1 ingestion: failed to queue video ${video.id}: ${error.message}`);
    }

    if (queuedCount === 0) {
      // Nothing was published; remove the orphan row so a client retry
      // (same or new Idempotency-Key) starts clean instead of hitting 409.
      await video.destroy().catch(() => undefined);
      throw new Error(`Failed to queue video '${youtubeVideoId}' for processing.`);
    }

    return video;
  }
}

export const v1IngestionService = new V1IngestionService();
