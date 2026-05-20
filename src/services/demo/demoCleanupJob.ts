/**
 * demoCleanupJob.ts
 *
 * Hourly TTL cleanup job for expired demo widgets.
 * Runs as a singleton setInterval in the API service process.
 *
 * Registered in src/app.ts post-listen startup block alongside other service .start() calls.
 */

import { Op } from 'sequelize';
import Widget from '../../db/models/Widget';
import { cleanupExpiredWidget } from './demoWidgetService';
import { logger } from '../../config/logger';

class DemoCleanupJob {
  private intervalMs: number;
  private timer: NodeJS.Timeout | null = null;

  constructor(intervalMs = 60 * 60 * 1000) { // 1h default
    this.intervalMs = intervalMs;
  }

  /**
   * Start the cleanup interval.
   * Idempotent — calling start() a second time is a no-op.
   */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.runCleanup(), this.intervalMs);
    logger.info('Demo cleanup job started', { intervalMs: this.intervalMs });
  }

  /**
   * Stop the cleanup interval (useful for graceful shutdown / tests).
   */
  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      logger.info('Demo cleanup job stopped');
    }
  }

  /**
   * Find all expired demo widgets and clean each one up.
   * Errors are caught per-widget so a single failure does not block the sweep.
   */
  private async runCleanup(): Promise<void> {
    try {
      const expiredWidgets = await Widget.findAll({
        where: {
          isDemo: true,
          expiresAt: { [Op.lt]: new Date() },
        },
      });

      if (expiredWidgets.length === 0) {
        logger.debug('Demo cleanup job: no expired widgets found');
        return;
      }

      logger.info(`Demo cleanup job: found ${expiredWidgets.length} expired widget(s)`);

      for (const widget of expiredWidgets) {
        await cleanupExpiredWidget(widget.id);
      }
    } catch (error: any) {
      logger.error(`Demo cleanup job error: ${error.message}`);
    }
  }
}

export const demoCleanupJob = new DemoCleanupJob();
