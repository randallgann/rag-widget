import { Worker, Job } from 'bullmq';
import { Op } from 'sequelize';
import { logger } from '../../config/logger';
import Video from '../../db/models/Video';
import TranscriptCache from '../../db/models/TranscriptCache';
import { transcriptCacheService } from './transcriptCacheService';
import { transcriptMemoryService } from './transcriptMemoryService';
import { CACHE_IMPORT_QUEUE, CacheImportJobData, redisConnection } from './cacheImportQueue';
import { IN_FLIGHT_STATUSES } from '../billing/attemptGuard';

/**
 * BullMQ worker for cache imports (T2-P3): reads the canonical transcript object of a
 * completed cache row and imports it for one video through the same path a worker
 * completion takes (importTranscriptForVideo, with fromCache so the row is not
 * re-recorded). Started beside the USP worker in app.ts; never under NODE_ENV=test.
 */

let worker: Worker<CacheImportJobData> | null = null;

export async function handleCacheImport(job: Pick<Job<CacheImportJobData>, 'id' | 'data'>): Promise<{ skipped?: string; imported?: boolean }> {
  const { videoId, cacheId } = job.data;
  const video = await Video.findByPk(videoId);
  if (!video) {
    return { skipped: 'video not found' };
  }
  if (video.processingStatus === 'completed') {
    return { skipped: 'already completed' };
  }
  if (video.transcriptCacheId !== cacheId) {
    // Taken over (e.g. a Redis-down fallback published it to the worker); never import twice.
    return { skipped: 'video no longer points at this cache row' };
  }
  const row = await TranscriptCache.findByPk(cacheId);
  if (!row || row.status !== 'completed') {
    throw new Error(`Transcript cache ${cacheId} is not completed (${row ? row.status : 'missing'})`);
  }
  const data = await transcriptCacheService.readTranscript(row);
  await transcriptMemoryService.importTranscriptForVideo(video, data, {
    fromCache: true,
    videoUrl: `https://www.youtube.com/watch?v=${video.youtubeId}`,
  });
  // The import just completed the video. Stamp what the transcript is, as recordCompletion
  // does on the fresh path (which fromCache skips): the row's actual source and the track
  // language, else the row's key language. A stamp failure is logged, not retried: the
  // video is already completed and a retry would skip it.
  try {
    await Video.update(
      { transcriptSource: row.source, language: row.trackLanguage ?? row.language },
      { where: { id: video.id } }
    );
  } catch (stampError: unknown) {
    logger.error(`Cache import ${job.id}: could not stamp video ${videoId} from cache ${cacheId}: ${stampError instanceof Error ? stampError.message : stampError}`);
  }
  logger.info(`Cache import ${job.id}: video ${videoId} imported from cache ${cacheId} (${data.segments.length} segments)`);
  return { imported: true };
}

/**
 * After the last attempt: fail the video (only while it is in flight, #34 R22) and refund it.
 * This runs in-process for the video's current ingest job, so it is that attempt's failure.
 */
export async function handleCacheImportFailure(data: CacheImportJobData, error: Error): Promise<void> {
  const message = `Cache import failed: ${error.message}`;
  try {
    // #34 R22: pinned to the ingest job (the attempt) read here; the refund goes to that job only.
    const current = await Video.findByPk(data.videoId, { attributes: ['id', 'ingestJobId'] });
    const ingestJobId = current?.ingestJobId ?? null;
    const [affected] = await Video.update(
      { processingStatus: 'failed', processingError: message, processingLastUpdated: new Date() },
      { where: { id: data.videoId, processingStatus: { [Op.in]: [...IN_FLIGHT_STATUSES] }, ...(ingestJobId ? { ingestJobId } : {}) } }
    );
    if (affected === 0) {
      return;
    }
    // Imported lazily so this module does not load the billing/ingest graph at startup.
    const { ingestJobService } = await import('../ingest/ingestJobService');
    if (ingestJobId) {
      await ingestJobService.onVideoTerminal(data.videoId, 'failed', message, { ingestJobId });
    } else {
      await ingestJobService.onVideoTerminal(data.videoId, 'failed', message);
    }
    await transcriptCacheService.onVideoTerminal(data.videoId, 'failed', message);
    const video = await Video.findByPk(data.videoId, { attributes: ['id', 'youtubeId', 'channelId'] });
    // Issue #6: the owner routes the event to that user's connections only (null fails closed).
    // Imported lazily like ingestJobService above, so this module does not construct the subscriber.
    const { resolveVideoOwnerUserId } = await import('../processing/videoProcStatusSubscriber');
    transcriptMemoryService.emit('statusUpdate', {
      videoId: video?.youtubeId,
      databaseId: data.videoId,
      youtubeId: video?.youtubeId,
      ownerUserId: video ? await resolveVideoOwnerUserId(video) : null,
      processingStatus: 'failed',
      processingProgress: 0,
      processingStage: null,
      processingError: message,
      processingLastUpdated: new Date(),
    });
    logger.error(`Cache import for video ${data.videoId} failed after retries: ${error.message}`);
  } catch (failError: unknown) {
    logger.error(`Could not fail video ${data.videoId} after cache import failure: ${failError instanceof Error ? failError.message : failError}`);
  }
}

export function startCacheImportWorker(): void {
  if (worker) {
    logger.warn('Cache import worker already running');
    return;
  }
  const connection = redisConnection();
  worker = new Worker<CacheImportJobData>(CACHE_IMPORT_QUEUE, handleCacheImport, {
    connection,
    concurrency: Number(process.env.CACHE_IMPORT_CONCURRENCY || 2),
  });
  worker.on('failed', (job: Job<CacheImportJobData> | undefined, error: Error) => {
    if (!job) return;
    const attempts = job.opts.attempts ?? 1;
    if (job.attemptsMade >= attempts) {
      void handleCacheImportFailure(job.data, error);
    } else {
      logger.warn(`Cache import ${job.id} attempt ${job.attemptsMade}/${attempts} failed: ${error.message}`);
    }
  });
  worker.on('error', (error: Error) => {
    logger.error('Cache import worker error:', error);
  });
  logger.info(`Cache import worker started, connected to Redis at ${connection.host}:${connection.port}`);
}

export async function stopCacheImportWorker(): Promise<void> {
  if (worker) {
    logger.info('Stopping cache import worker...');
    await worker.close();
    worker = null;
  }
}
