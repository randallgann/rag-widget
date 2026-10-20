/**
 * staleVideoSweep.ts (T2-P3)
 *
 * Nothing a buyer paid for may sit in `processing` or `waiting_cache` forever. A
 * setInterval singleton in the API process (modelled on demoCleanupJob), registered in
 * src/app.ts beside it. Each run handles at most STALE_SWEEP_BATCH videos per bucket:
 *
 *   1. Stuck processing, failed and refunded; a stuck creator also fails (and refunds) the
 *      videos waiting on it. Two windows (issue #8):
 *      1a. Transcribed, not imported: stage transcription_completed / memory_import /
 *          generating_embeddings, or captions at 90 % or more, with no update for
 *          STALE_IMPORT_TIMEOUT_MINUTES (30). Those are written only after the transcript
 *          exists (the captions path never sends transcription_completed; its 90 % message
 *          follows the upload), so a transcription in flight never matches. cache_import is
 *          left to 1b: its queue wait is unbounded.
 *      1b. No progress at all: any stage, no update for STALE_VIDEO_TIMEOUT_MINUTES (180).
 *   2. Orphaned waiters (`pending` + `waiting_cache`): row completed (missed fan-out) ->
 *      released to cache-import; row failed or gone -> failed and refunded; row still
 *      processing but no creator is processing it and the row is older than the timeout
 *      -> the row and its waiters are failed and refunded.
 *
 * Every failure goes through the guarded writes and ingestJobService.onVideoTerminal, so a
 * refund happens exactly as for any other failure (idempotent per video).
 *
 * One run at a time across replicas: each run holds a transaction-scoped Postgres advisory
 * lock (SWEEP_LOCK_KEY); a replica that cannot take it skips that interval.
 */

import { Op, QueryTypes, WhereOptions } from 'sequelize';
import { logger } from '../../config/logger';
import sequelize from '../../config/db';
import Video from '../../db/models/Video';
import TranscriptCache from '../../db/models/TranscriptCache';
import { transcriptCacheService, WAITING_CACHE_STAGE } from './transcriptCacheService';

/** Fixed advisory-lock key for this sweep (issue #8). */
export const SWEEP_LOCK_KEY = 7210019;

/** Stages written only after transcription finished, before the import completed. */
export const IMPORT_STAGES = ['transcription_completed', 'memory_import', 'generating_embeddings'];

/** The captions path's last progress before its completion: the transcript is uploaded. */
export const CAPTIONS_DONE_PROGRESS = 90;

/** How the sweep's failure messages begin (issue #25: a job credit reads them as timed_out). */
export const STALE_IMPORT_MESSAGE_PREFIX = 'Transcribed but not imported within';
export const STALE_PROCESSING_MESSAGE_PREFIX = 'Timed out after';

/** 1a: transcribed, not imported. */
const TRANSCRIBED_NOT_IMPORTED: WhereOptions = {
  [Op.and]: [{
    [Op.or]: [
      { processingStage: { [Op.in]: IMPORT_STAGES } },
      { processingStage: 'captions', processingProgress: { [Op.gte]: CAPTIONS_DONE_PROGRESS } },
    ],
  }],
};

export interface SweepCounts {
  /** 1a: transcribed, not imported within STALE_IMPORT_TIMEOUT_MINUTES. */
  importStale: number;
  /** 1b: no status update within STALE_VIDEO_TIMEOUT_MINUTES. */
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
    const counts: SweepCounts = { importStale: 0, stuckFailed: 0, waitersReleased: 0, waitersFailed: 0, rowsAbandoned: 0 };
    if (this.running) return counts;
    this.running = true;
    try {
      // The transaction only holds the lock (released at commit); the writes below run as before.
      await sequelize.transaction(async (transaction) => {
        const [lock] = await sequelize.query<{ locked: boolean }>(
          'SELECT pg_try_advisory_xact_lock(:key) AS locked',
          { replacements: { key: SWEEP_LOCK_KEY }, type: QueryTypes.SELECT, transaction }
        );
        if (!lock?.locked) {
          logger.debug('Stale video sweep: another instance holds the sweep lock');
          return;
        }
        await this.sweep(now, counts);
      });
    } catch (error: unknown) {
      logger.error(`Stale video sweep error: ${error instanceof Error ? error.message : error}`);
    } finally {
      this.running = false;
    }
    return counts;
  }

  private async sweep(now: Date, counts: SweepCounts): Promise<void> {
    const timeoutMinutes = minutes('STALE_VIDEO_TIMEOUT_MINUTES', 180);
    const importTimeoutMinutes = minutes('STALE_IMPORT_TIMEOUT_MINUTES', 30);
    const batch = Math.floor(minutes('STALE_SWEEP_BATCH', 200));
    const cutoff = new Date(now.getTime() - timeoutMinutes * 60 * 1000);
    const importCutoff = new Date(now.getTime() - importTimeoutMinutes * 60 * 1000);
    // 1a first, so a row past both windows is reported as the import that never ran.
    counts.importStale += await this.failStuckProcessing(
      TRANSCRIBED_NOT_IMPORTED,
      importCutoff,
      `${STALE_IMPORT_MESSAGE_PREFIX} ${importTimeoutMinutes} minutes`,
      batch
    );
    counts.stuckFailed += await this.failStuckProcessing(
      {},
      cutoff,
      `${STALE_PROCESSING_MESSAGE_PREFIX} ${timeoutMinutes} minutes without a status update`,
      batch
    );
    await this.resolveOrphanedWaiters(cutoff, batch, counts);
    const total = counts.importStale + counts.stuckFailed + counts.waitersReleased + counts.waitersFailed + counts.rowsAbandoned;
    if (total > 0) {
      logger.info('Stale video sweep', counts);
    } else {
      logger.debug('Stale video sweep: nothing to do');
    }
  }

  /** Fails (guarded) and refunds `processing` rows matching `extra` with no update since `cutoff`. */
  private async failStuckProcessing(extra: WhereOptions, cutoff: Date, message: string, batch: number): Promise<number> {
    const where: WhereOptions = {
      processingStatus: 'processing',
      ...extra,
      [Op.or]: [
        { processingLastUpdated: { [Op.lt]: cutoff } },
        { processingLastUpdated: null, updatedAt: { [Op.lt]: cutoff } },
      ],
    };
    const stuck = await Video.findAll({ where, attributes: ['id'], limit: batch });
    let failed = 0;
    for (const video of stuck) {
      try {
        // The whole predicate guards the write: a row that moved on since the read is left alone.
        const [affected] = await Video.update(
          { processingStatus: 'failed', processingError: message, processingLastUpdated: new Date() },
          { where: { ...where, id: video.id } }
        );
        if (affected === 0) continue;
        logger.warn(`Stale video sweep: failed stuck video ${video.id} (${message})`);
        failed++;
        // Imported lazily so the sweep does not load the billing/ingest graph at startup.
        const { ingestJobService } = await import('../ingest/ingestJobService');
        await ingestJobService.onVideoTerminal(video.id, 'failed', message);
        await transcriptCacheService.onVideoTerminal(video.id, 'failed', message);
      } catch (error: unknown) {
        logger.error(`Stale video sweep: could not fail video ${video.id}: ${error instanceof Error ? error.message : error}`);
      }
    }
    return failed;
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
