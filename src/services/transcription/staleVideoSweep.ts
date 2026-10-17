/**
 * staleVideoSweep.ts (T2-P3)
 *
 * Nothing a buyer paid for may sit in `processing` or `waiting_cache` forever. A
 * setInterval singleton in the API process (modelled on demoCleanupJob), registered in
 * src/app.ts beside it. Each run handles at most STALE_SWEEP_BATCH videos per bucket:
 *
 *   1. Stuck processing: no status update for STALE_VIDEO_TIMEOUT_MINUTES -> failed and
 *      refunded; a stuck creator also fails (and refunds) the videos waiting on it.
 *   2. Orphaned waiters (`pending` + `waiting_cache`): row completed (missed fan-out) ->
 *      released to cache-import; row failed or gone -> failed and refunded; row still
 *      processing but no creator is processing it and the row is older than the timeout
 *      -> the row and its waiters are failed and refunded.
 *
 * Every failure goes through the guarded writes and ingestJobService.onVideoTerminal, so a
 * refund happens exactly as for any other failure (idempotent per video).
 */

import { Op } from 'sequelize';
import { logger } from '../../config/logger';
import Video from '../../db/models/Video';
import TranscriptCache from '../../db/models/TranscriptCache';
import { transcriptCacheService, WAITING_CACHE_STAGE } from './transcriptCacheService';

export interface SweepCounts {
  stuckFailed: number;
  waitersReleased: number;
  waitersFailed: number;
  rowsAbandoned: number;
}

function minutes(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

class StaleVideoSweep {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  /** Idempotent; a no-op under NODE_ENV=test. */
  start(): void {
    if (this.timer || process.env.NODE_ENV === 'test') return;
    const intervalMs = minutes('STALE_SWEEP_INTERVAL_MINUTES', 10) * 60 * 1000;
    this.timer = setInterval(() => { void this.runOnce(); }, intervalMs);
    logger.info('Stale video sweep started', { intervalMs });
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      logger.info('Stale video sweep stopped');
    }
  }

  async runOnce(now: Date = new Date()): Promise<SweepCounts> {
    const counts: SweepCounts = { stuckFailed: 0, waitersReleased: 0, waitersFailed: 0, rowsAbandoned: 0 };
    if (this.running) return counts;
    this.running = true;
    try {
      const timeoutMinutes = minutes('STALE_VIDEO_TIMEOUT_MINUTES', 180);
      const batch = Math.floor(minutes('STALE_SWEEP_BATCH', 200));
      const cutoff = new Date(now.getTime() - timeoutMinutes * 60 * 1000);
      await this.failStuckProcessing(cutoff, timeoutMinutes, batch, counts);
      await this.resolveOrphanedWaiters(cutoff, batch, counts);
      const total = counts.stuckFailed + counts.waitersReleased + counts.waitersFailed + counts.rowsAbandoned;
      if (total > 0) {
        logger.info('Stale video sweep', counts);
      } else {
        logger.debug('Stale video sweep: nothing to do');
      }
    } catch (error: unknown) {
      logger.error(`Stale video sweep error: ${error instanceof Error ? error.message : error}`);
    } finally {
      this.running = false;
    }
    return counts;
  }

  private async failStuckProcessing(cutoff: Date, timeoutMinutes: number, batch: number, counts: SweepCounts): Promise<void> {
    const stuck = await Video.findAll({
      where: {
        processingStatus: 'processing',
        [Op.or]: [
          { processingLastUpdated: { [Op.lt]: cutoff } },
          { processingLastUpdated: null, updatedAt: { [Op.lt]: cutoff } },
        ],
      },
      attributes: ['id'],
      limit: batch,
    });
    const message = `Timed out after ${timeoutMinutes} minutes without a status update`;
    for (const video of stuck) {
      try {
        const [affected] = await Video.update(
          { processingStatus: 'failed', processingError: message, processingLastUpdated: new Date() },
          { where: { id: video.id, processingStatus: 'processing' } }
        );
        if (affected === 0) continue;
        logger.warn(`Stale video sweep: failed stuck video ${video.id} (${message})`);
        counts.stuckFailed++;
        // Imported lazily so the sweep does not load the billing/ingest graph at startup.
        const { ingestJobService } = await import('../ingest/ingestJobService');
        await ingestJobService.onVideoTerminal(video.id, 'failed', message);
        await transcriptCacheService.onVideoTerminal(video.id, 'failed', message);
      } catch (error: unknown) {
        logger.error(`Stale video sweep: could not fail video ${video.id}: ${error instanceof Error ? error.message : error}`);
      }
    }
  }

  private async resolveOrphanedWaiters(cutoff: Date, batch: number, counts: SweepCounts): Promise<void> {
    const waiters = await Video.findAll({
      where: { processingStatus: 'pending', processingStage: WAITING_CACHE_STAGE },
      attributes: ['id', 'transcriptCacheId'],
      limit: batch,
    });
    const handledRows = new Set<string>();
    for (const waiter of waiters) {
      try {
        const rowId = waiter.transcriptCacheId;
        if (rowId && handledRows.has(rowId)) continue;
        const row = rowId ? await TranscriptCache.findByPk(rowId, { attributes: ['id', 'status', 'error', 'updatedAt'] }) : null;
        if (!row) {
          if (await transcriptCacheService.failWaiter(waiter.id, 'Shared transcript entry no longer exists')) {
            logger.warn(`Stale video sweep: failed waiter ${waiter.id} (cache row gone)`);
            counts.waitersFailed++;
          }
          continue;
        }
        handledRows.add(row.id);
        if (row.status === 'completed') {
          counts.waitersReleased += await transcriptCacheService.fanOut(row.id);
        } else if (row.status === 'failed') {
          const siblings = await Video.findAll({
            where: { transcriptCacheId: row.id, processingStatus: 'pending', processingStage: WAITING_CACHE_STAGE },
            attributes: ['id'],
          });
          for (const sibling of siblings) {
            if (await transcriptCacheService.failWaiter(sibling.id, `Shared transcription failed: ${row.error || 'unknown error'}`)) {
              logger.warn(`Stale video sweep: failed waiter ${sibling.id} (cache ${row.id} failed)`);
              counts.waitersFailed++;
            }
          }
        } else if (row.updatedAt < cutoff) {
          const creators = await Video.count({ where: { transcriptCacheId: row.id, processingStatus: 'processing' } });
          if (creators === 0) {
            const failed = await transcriptCacheService.failRowAndWaiters(row.id, 'Shared transcription abandoned (no video is transcribing it)');
            logger.warn(`Stale video sweep: abandoned cache ${row.id}; failed ${failed} waiter(s)`);
            counts.rowsAbandoned++;
            counts.waitersFailed += failed;
          }
        }
      } catch (error: unknown) {
        logger.error(`Stale video sweep: could not resolve waiter ${waiter.id}: ${error instanceof Error ? error.message : error}`);
      }
    }
  }
}

export const staleVideoSweep = new StaleVideoSweep();
