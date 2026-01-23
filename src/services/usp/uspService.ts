import { Queue } from 'bullmq';
import { createLogger } from '../../utils/logger';
import Widget from '../../db/models/Widget';
import WidgetUsp from '../../db/models/WidgetUsp';

const logger = createLogger('USP_SERVICE');

export interface USPGenerationOptions {
  regenerate?: boolean;
  priority?: 'high' | 'normal' | 'low';
}

export interface USPAnalytics {
  totalDisplays: number;
  activeUSP: WidgetUsp | null;
  history: WidgetUsp[];
}

class USPService {
  private queue: Queue | null = null;
  private queueInitialized: boolean = false;

  /**
   * Initialize the BullMQ queue connection lazily
   */
  private getQueue(): Queue {
    if (!this.queue) {
      const redisHost = process.env.REDIS_HOST || 'redis';
      const redisPort = parseInt(process.env.REDIS_PORT || '6379', 10);

      this.queue = new Queue('usp-generation', {
        connection: {
          host: redisHost,
          port: redisPort,
        },
        defaultJobOptions: {
          attempts: 3,
          backoff: {
            type: 'exponential',
            delay: 5000,
          },
          removeOnComplete: 100,
          removeOnFail: 1000,
        },
      });

      logger.info(`USP queue initialized with Redis at ${redisHost}:${redisPort}`);
    }
    return this.queue;
  }

  /**
   * Get current active USP for a widget
   */
  async getActiveUSP(widgetId: string): Promise<WidgetUsp | null> {
    try {
      const usp = await WidgetUsp.findOne({
        where: {
          widgetId,
          status: 'active',
        },
        order: [['version', 'DESC']],
      });
      return usp;
    } catch (error: any) {
      logger.error(`Error getting active USP for widget ${widgetId}:`, error);
      return null;
    }
  }

  /**
   * Toggle USP feature for a widget
   */
  async toggleUSP(widgetId: string, enabled: boolean): Promise<void> {
    const widget = await Widget.findByPk(widgetId);
    if (!widget) {
      throw new Error(`Widget ${widgetId} not found`);
    }

    await widget.update({ uspEnabled: enabled });

    // If enabling and no active USP exists, queue generation
    if (enabled) {
      const existingUSP = await this.getActiveUSP(widgetId);
      if (!existingUSP) {
        await this.queueGeneration(widgetId, { priority: 'high' });
      }
    }

    logger.info(`USP feature ${enabled ? 'enabled' : 'disabled'} for widget ${widgetId}`);
  }

  /**
   * Queue USP generation job
   */
  async queueGeneration(widgetId: string, options: USPGenerationOptions = {}): Promise<string> {
    const jobId = `usp-${widgetId}-${Date.now()}`;

    try {
      const queue = this.getQueue();

      const priorityMap: Record<string, number> = {
        high: 1,
        normal: 5,
        low: 10,
      };

      await queue.add(
        'generate-usp',
        { widgetId, options },
        {
          jobId,
          priority: priorityMap[options.priority || 'normal'],
          attempts: 3,
          backoff: {
            type: 'exponential',
            delay: 5000,
          },
        }
      );

      logger.info(`Queued USP generation job ${jobId} for widget ${widgetId}`);
      return jobId;
    } catch (error: any) {
      logger.error(`Failed to queue USP generation for widget ${widgetId}:`, error);
      throw new Error(`Failed to queue USP generation: ${error.message}`);
    }
  }

  /**
   * Track USP display (increment counter)
   */
  async trackDisplay(widgetId: string): Promise<void> {
    try {
      const usp = await this.getActiveUSP(widgetId);
      if (usp) {
        await usp.increment('displayCount');
        logger.debug(`Incremented display count for USP ${usp.id}`);
      }
    } catch (error: any) {
      logger.warn(`Failed to track USP display for widget ${widgetId}:`, error);
      // Don't throw - this is a non-critical operation
    }
  }

  /**
   * Get USP analytics for a widget
   */
  async getAnalytics(widgetId: string): Promise<USPAnalytics> {
    const activeUSP = await this.getActiveUSP(widgetId);
    const history = await WidgetUsp.findAll({
      where: { widgetId },
      order: [['createdAt', 'DESC']],
      limit: 10,
    });

    const totalDisplays = history.reduce((sum, usp) => sum + usp.displayCount, 0);

    return { totalDisplays, activeUSP, history };
  }

  /**
   * Get USP generation status
   */
  async getGenerationStatus(widgetId: string): Promise<{
    isGenerating: boolean;
    lastGenerated: Date | null;
    lastError: string | null;
  }> {
    // Check for any USP in 'generating' status
    const generatingUSP = await WidgetUsp.findOne({
      where: {
        widgetId,
        status: 'generating',
      },
    });

    // Get the most recent USP (any status)
    const latestUSP = await WidgetUsp.findOne({
      where: { widgetId },
      order: [['createdAt', 'DESC']],
    });

    return {
      isGenerating: !!generatingUSP,
      lastGenerated: latestUSP?.generatedAt || null,
      lastError: latestUSP?.status === 'failed'
        ? (latestUSP.generationMetadata?.error || 'Unknown error')
        : null,
    };
  }

  /**
   * Close queue connection gracefully
   */
  async close(): Promise<void> {
    if (this.queue) {
      await this.queue.close();
      this.queue = null;
      logger.info('USP queue connection closed');
    }
  }
}

export const uspService = new USPService();
