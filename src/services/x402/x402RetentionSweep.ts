/**
 * x402RetentionSweep.ts (T3-P3, ruling R4)
 *
 * Payer collections are kept while they are used: a collection owned by an x402 payer whose
 * last access (channels.last_accessed_at, or created_at when it was never read) is older
 * than X402_RETENTION_DAYS (30) is deleted through channelService.deleteChannel — which
 * drops its Qdrant collection by the resolver and destroys the row (videos, tokens and jobs
 * cascade). This is the ONE place the rig deletes a Qdrant collection.
 *
 * The selection JOINS users and requires user_kind = 'x402_payer': a keyed user's
 * collection is never selected, however old. A setInterval singleton like staleVideoSweep:
 * every X402_RETENTION_SWEEP_MINUTES (60), at most X402_RETENTION_BATCH (50) per run, one log
 * line per deletion with ids only, a no-op under NODE_ENV=test.
 */

import { QueryTypes } from 'sequelize';
import sequelize from '../../config/db';
import { logger } from '../../config/logger';

export interface RetentionCounts {
  selected: number;
  deleted: number;
  failed: number;
}

function positive(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Stale payer-owned collections, oldest first. Exported for the tests' SQL assertions. */
export const STALE_PAYER_COLLECTIONS_SQL = `
  SELECT c.id, c.user_id AS "userId"
  FROM channels c
  JOIN users u ON u.id = c.user_id
  WHERE c.kind = 'collection'
    AND u.user_kind = 'x402_payer'
    AND COALESCE(c.last_accessed_at, c.created_at) < :cutoff
  ORDER BY COALESCE(c.last_accessed_at, c.created_at) ASC
  LIMIT :batch`;

class X402RetentionSweep {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  /** Idempotent; a no-op under NODE_ENV=test. */
  start(): void {
    if (this.timer || process.env.NODE_ENV === 'test') return;
    const intervalMs = positive('X402_RETENTION_SWEEP_MINUTES', 60) * 60 * 1000;
    this.timer = setInterval(() => { void this.runOnce(); }, intervalMs);
    logger.info('x402 retention sweep started', { intervalMs });
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      logger.info('x402 retention sweep stopped');
    }
  }

  async runOnce(now: Date = new Date()): Promise<RetentionCounts> {
    const counts: RetentionCounts = { selected: 0, deleted: 0, failed: 0 };
    if (this.running) return counts;
    this.running = true;
    try {
      const days = positive('X402_RETENTION_DAYS', 30);
      const batch = Math.floor(positive('X402_RETENTION_BATCH', 50));
      const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
      const stale = await sequelize.query<{ id: string; userId: string }>(STALE_PAYER_COLLECTIONS_SQL, {
        replacements: { cutoff, batch },
        type: QueryTypes.SELECT,
      });
      counts.selected = stale.length;
      if (stale.length === 0) return counts;
      // Imported lazily: the channel service loads the kernel and Qdrant clients.
      const { ChannelService } = await import('../youtube/channelService');
      const channels = new ChannelService();
      for (const row of stale) {
        try {
          await channels.deleteChannel(row.id, row.userId);
          counts.deleted++;
          logger.info('x402 retention sweep: deleted payer collection', { channelId: row.id, userId: row.userId });
        } catch (error: unknown) {
          counts.failed++;
          // A Sequelize DatabaseError carries the Postgres error as `original`; its constraint name
          // says which rule refused the delete (RETENTION_FIX R3).
          const constraint = (error as { original?: { constraint?: unknown } } | null)?.original?.constraint;
          logger.error('x402 retention sweep: could not delete payer collection', {
            channelId: row.id, error: error instanceof Error ? error.message : String(error),
            ...(typeof constraint === 'string' ? { constraint } : {}),
          });
        }
      }
      logger.info('x402 retention sweep', counts);
    } catch (error: unknown) {
      logger.error(`x402 retention sweep error: ${error instanceof Error ? error.message : error}`);
    } finally {
      this.running = false;
    }
    return counts;
  }
}

export const x402RetentionSweep = new X402RetentionSweep();
