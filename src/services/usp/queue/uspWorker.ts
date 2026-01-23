import { Worker, Job } from 'bullmq';
import { USPGenerator } from '../uspGenerator';
import { createLogger } from '../../../utils/logger';
import Widget from '../../../db/models/Widget';

const logger = createLogger('USP_WORKER');

let worker: Worker | null = null;
let generator: USPGenerator | null = null;

/**
 * Handle single USP generation job
 */
async function handleGenerateUSP(job: Job): Promise<any> {
  const { widgetId } = job.data;

  if (!generator) {
    generator = new USPGenerator();
  }

  logger.info(`Processing USP generation for widget ${widgetId}`);

  const result = await generator.generate(widgetId);

  if (!result.success) {
    throw new Error(result.error || 'USP generation failed');
  }

  return result;
}

/**
 * Handle scheduled refresh of all USPs
 * This job regenerates USPs for all widgets with USP enabled
 */
async function handleRefreshAll(job: Job): Promise<any> {
  if (!generator) {
    generator = new USPGenerator();
  }

  // Get all widgets with USP enabled
  const widgets = await Widget.findAll({
    where: {
      uspEnabled: true,
      status: 'active',
    },
  });

  logger.info(`Refreshing USPs for ${widgets.length} widgets`);

  const results = {
    total: widgets.length,
    success: 0,
    failed: 0,
    errors: [] as string[],
  };

  for (const widget of widgets) {
    try {
      const result = await generator.generate(widget.id);
      if (result.success) {
        results.success++;
      } else {
        results.failed++;
        results.errors.push(`Widget ${widget.id}: ${result.error}`);
      }
    } catch (error: any) {
      logger.error(`Failed to refresh USP for widget ${widget.id}:`, error);
      results.failed++;
      results.errors.push(`Widget ${widget.id}: ${error.message}`);
    }

    // Update progress
    const progress = Math.round(((results.success + results.failed) / results.total) * 100);
    await job.updateProgress(progress);
  }

  logger.info(`USP refresh complete: ${results.success} succeeded, ${results.failed} failed`);

  return results;
}

/**
 * Start the USP worker
 */
export function startUSPWorker(): void {
  if (worker) {
    logger.warn('USP worker already running');
    return;
  }

  const redisHost = process.env.REDIS_HOST || 'redis';
  const redisPort = parseInt(process.env.REDIS_PORT || '6379', 10);

  const connection = {
    host: redisHost,
    port: redisPort,
  };

  worker = new Worker(
    'usp-generation',
    async (job: Job) => {
      logger.info(`Processing job ${job.id}: ${job.name}`);

      try {
        switch (job.name) {
          case 'generate-usp':
            return await handleGenerateUSP(job);

          case 'refresh-all-usps':
            return await handleRefreshAll(job);

          default:
            throw new Error(`Unknown job type: ${job.name}`);
        }
      } catch (error: any) {
        logger.error(`Job ${job.id} (${job.name}) failed:`, error);
        throw error;
      }
    },
    {
      connection,
      concurrency: 3, // Process up to 3 jobs simultaneously
      limiter: {
        max: 10,
        duration: 60000, // Max 10 jobs per minute (rate limiting for LLM APIs)
      },
    }
  );

  // Event handlers
  worker.on('completed', (job: Job, result: any) => {
    logger.info(`Job ${job.id} completed successfully`, { result });
  });

  worker.on('failed', (job: Job | undefined, error: Error) => {
    logger.error(`Job ${job?.id || 'unknown'} failed:`, error);
  });

  worker.on('error', (error: Error) => {
    logger.error('Worker error:', error);
  });

  logger.info(`USP worker started, connected to Redis at ${redisHost}:${redisPort}`);
}

/**
 * Stop the USP worker gracefully
 */
export async function stopUSPWorker(): Promise<void> {
  if (worker) {
    logger.info('Stopping USP worker...');
    await worker.close();
    worker = null;
  }

  if (generator) {
    await generator.close();
    generator = null;
  }

  logger.info('USP worker stopped');
}

/**
 * Check if worker is running
 */
export function isWorkerRunning(): boolean {
  return worker !== null;
}
