import { Queue } from 'bullmq';
import { logger } from '../../config/logger';

/**
 * BullMQ producer for cache imports (T2-P3): a video whose transcript is already in the
 * transcript cache is imported from the canonical object instead of being transcribed.
 * Same Redis as the USP queue (REDIS_HOST / REDIS_PORT).
 *
 * Job id `cache-import-<videoId>` dedupes a double fan-out while a job is queued or
 * running. BullMQ rejects ':' in custom ids, hence '-'. Finished jobs are removed so a
 * later re-request of the same video (re-process after a failure) can enqueue again.
 */

export const CACHE_IMPORT_QUEUE = 'cache-import';

export interface CacheImportJobData {
  videoId: string;
  cacheId: string;
}

export function cacheImportJobId(videoId: string): string {
  return `cache-import-${videoId}`;
}

export function redisConnection(): { host: string; port: number } {
  return {
    host: process.env.REDIS_HOST || 'redis',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
  };
}

class CacheImportQueue {
  private queue: Queue<CacheImportJobData> | null = null;

  private getQueue(): Queue<CacheImportJobData> {
    if (!this.queue) {
      const connection = redisConnection();
      this.queue = new Queue<CacheImportJobData>(CACHE_IMPORT_QUEUE, {
        connection,
        defaultJobOptions: {
          // Bounded retries (R8); only the last failed attempt fails and refunds the video.
          attempts: Math.max(1, Number(process.env.CACHE_IMPORT_ATTEMPTS || 3)),
          backoff: { type: 'exponential', delay: Math.max(0, Number(process.env.CACHE_IMPORT_BACKOFF_MS || 5000)) },
          removeOnComplete: true,
          removeOnFail: true,
        },
      });
      logger.info(`Cache import queue initialized with Redis at ${connection.host}:${connection.port}`);
    }
    return this.queue;
  }

  /**
   * Enqueue one import. Bounded by CACHE_IMPORT_ENQUEUE_TIMEOUT_MS (default 5000): the
   * BullMQ client buffers commands while Redis is down, and callers must fail fast so they
   * can fall back to transcribing (a paid video is never stranded on a cache outage).
   */
  async enqueue(data: CacheImportJobData): Promise<void> {
    const timeoutMs = Number(process.env.CACHE_IMPORT_ENQUEUE_TIMEOUT_MS || 5000);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`cache-import enqueue timed out after ${timeoutMs}ms`)), timeoutMs);
    });
    try {
      await Promise.race([
        this.getQueue().add('cache-import', data, { jobId: cacheImportJobId(data.videoId) }),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async close(): Promise<void> {
    if (this.queue) {
      await this.queue.close();
      this.queue = null;
    }
  }
}

export const cacheImportQueue = new CacheImportQueue();
