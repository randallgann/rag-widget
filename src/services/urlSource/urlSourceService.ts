/**
 * URL Source Service
 * Business logic for managing URL sources for widgets
 */

import { PubSub } from '@google-cloud/pubsub';
import UrlSource from '../../db/models/UrlSource';
import Widget from '../../db/models/Widget';
import Channel from '../../db/models/Channel';
import Folder from '../../db/models/Folder';
import { logger } from '../../config/logger';
import { config } from '../../config/environment';
import { AppError } from '../../api/middlewares/errorHandler';
import { validateUrl } from '../crawling/urlValidator';
import {
  CreateUrlSourceOptions,
  ListUrlSourcesOptions,
  UpdateUrlSourceStatusOptions,
  UrlProcessingRequest,
  BulkUrlImportResult,
  ProcessingStatus,
} from '../../types/urlSource';

// Pub/Sub configuration
// IMPORTANT: URL processing uses a SEPARATE topic from document upload processing
// to prevent message routing conflicts (document processor ACKing URL messages)
const pubsub = new PubSub({
  projectId: config.gcp.projectId,
});
const URL_PROCESSING_TOPIC = config.gcp.pubsub.urlProcessingTopic;

// Limits
const MAX_URLS_PER_WIDGET = 50;
const MAX_CRAWL_DEPTH = 5;
const DEFAULT_CRAWL_DEPTH = 1;

class UrlSourceService {
  /**
   * Add a URL to a widget
   */
  async addUrl(options: CreateUrlSourceOptions): Promise<UrlSource> {
    const { widgetId, userId, url, crawlDepth = DEFAULT_CRAWL_DEPTH } = options;

    // Validate URL
    const validationResult = validateUrl(url);
    if (!validationResult.isValid || !validationResult.normalizedUrl) {
      throw new AppError(validationResult.errors.join(', '), 400);
    }

    // Validate crawl depth
    if (crawlDepth < 1 || crawlDepth > MAX_CRAWL_DEPTH) {
      throw new AppError(`Crawl depth must be between 1 and ${MAX_CRAWL_DEPTH}`, 400);
    }

    // Verify widget exists and user has access
    const widget = await this.getWidgetWithAccess(widgetId, userId);

    // Check URL limit per widget
    const existingCount = await UrlSource.count({ where: { widgetId } });
    if (existingCount >= MAX_URLS_PER_WIDGET) {
      throw new AppError(`Maximum of ${MAX_URLS_PER_WIDGET} URLs per widget reached`, 400);
    }

    // Check for duplicate URL
    const existingUrl = await UrlSource.findOne({
      where: {
        widgetId,
        normalizedUrl: validationResult.normalizedUrl,
      },
    });

    if (existingUrl) {
      throw new AppError('This URL has already been added to this widget', 409);
    }

    // Create URL source record
    const urlSource = await UrlSource.create({
      widgetId,
      userId,
      url: url.trim(),
      normalizedUrl: validationResult.normalizedUrl,
      crawlDepth,
      processingStatus: 'pending',
      processingProgress: 0,
    });

    logger.info(`URL source created: ${urlSource.id} for widget ${widgetId}`);

    // Start processing
    await this.startProcessing(urlSource, widget);

    return urlSource;
  }

  /**
   * Add multiple URLs to a widget
   */
  async addBulkUrls(
    widgetId: string,
    userId: string,
    urls: string[],
    crawlDepth: number = DEFAULT_CRAWL_DEPTH
  ): Promise<BulkUrlImportResult> {
    const result: BulkUrlImportResult = {
      added: [],
      failed: [],
    };

    // Verify widget exists and user has access
    const widget = await this.getWidgetWithAccess(widgetId, userId);

    // Check remaining capacity
    const existingCount = await UrlSource.count({ where: { widgetId } });
    const remainingCapacity = MAX_URLS_PER_WIDGET - existingCount;

    if (remainingCapacity <= 0) {
      throw new AppError(`Maximum of ${MAX_URLS_PER_WIDGET} URLs per widget reached`, 400);
    }

    // Get existing normalized URLs for deduplication
    const existingUrls = await UrlSource.findAll({
      where: { widgetId },
      attributes: ['normalizedUrl'],
    });
    const existingNormalizedUrls = new Set(existingUrls.map((u) => u.normalizedUrl));

    // Process each URL
    let addedCount = 0;
    for (const url of urls) {
      if (addedCount >= remainingCapacity) {
        result.failed.push({
          url,
          error: 'Widget URL limit reached',
        });
        continue;
      }

      // Validate URL
      const validationResult = validateUrl(url);
      if (!validationResult.isValid || !validationResult.normalizedUrl) {
        result.failed.push({
          url,
          error: validationResult.errors.join(', '),
        });
        continue;
      }

      // Check for duplicate
      if (existingNormalizedUrls.has(validationResult.normalizedUrl)) {
        result.failed.push({
          url,
          error: 'URL already exists',
        });
        continue;
      }

      try {
        // Create URL source record
        const urlSource = await UrlSource.create({
          widgetId,
          userId,
          url: url.trim(),
          normalizedUrl: validationResult.normalizedUrl,
          crawlDepth,
          processingStatus: 'pending',
          processingProgress: 0,
        });

        result.added.push({
          id: urlSource.id,
          url: urlSource.url,
        });

        existingNormalizedUrls.add(validationResult.normalizedUrl);
        addedCount++;

        // Start processing
        await this.startProcessing(urlSource, widget);
      } catch (error: any) {
        logger.error(`Failed to add URL ${url}:`, error);
        result.failed.push({
          url,
          error: error.message || 'Failed to add URL',
        });
      }
    }

    logger.info(`Bulk URL import: ${result.added.length} added, ${result.failed.length} failed`);
    return result;
  }

  /**
   * Get URL sources for a widget
   */
  async getUrlSources(options: ListUrlSourcesOptions): Promise<{ urlSources: UrlSource[]; total: number }> {
    const { widgetId, userId, status, limit = 50, offset = 0 } = options;

    // Verify widget access
    await this.getWidgetWithAccess(widgetId, userId);

    const where: any = { widgetId };
    if (status) {
      where.processingStatus = status;
    }

    const { count, rows } = await UrlSource.findAndCountAll({
      where,
      limit,
      offset,
      order: [['createdAt', 'DESC']],
    });

    return {
      urlSources: rows,
      total: count,
    };
  }

  /**
   * Get a single URL source by ID
   */
  async getUrlSourceById(urlSourceId: string, widgetId: string, userId: string): Promise<UrlSource> {
    // Verify widget access
    await this.getWidgetWithAccess(widgetId, userId);

    const urlSource = await UrlSource.findOne({
      where: {
        id: urlSourceId,
        widgetId,
      },
    });

    if (!urlSource) {
      throw new AppError('URL source not found', 404);
    }

    return urlSource;
  }

  /**
   * Delete a URL source
   */
  async deleteUrlSource(urlSourceId: string, widgetId: string, userId: string): Promise<void> {
    // Verify widget access
    await this.getWidgetWithAccess(widgetId, userId);

    const urlSource = await UrlSource.findOne({
      where: {
        id: urlSourceId,
        widgetId,
      },
    });

    if (!urlSource) {
      throw new AppError('URL source not found', 404);
    }

    // TODO: Delete associated embeddings from Qdrant

    await urlSource.destroy();
    logger.info(`URL source deleted: ${urlSourceId}`);
  }

  /**
   * Recrawl a URL source
   */
  async recrawlUrlSource(urlSourceId: string, widgetId: string, userId: string): Promise<UrlSource> {
    // Verify widget access
    const widget = await this.getWidgetWithAccess(widgetId, userId);

    const urlSource = await UrlSource.findOne({
      where: {
        id: urlSourceId,
        widgetId,
      },
    });

    if (!urlSource) {
      throw new AppError('URL source not found', 404);
    }

    // Reset processing status
    await urlSource.update({
      processingStatus: 'pending',
      processingProgress: 0,
      processingStage: null,
      processingError: null,
      processingStartedAt: null,
      processingCompletedAt: null,
    });

    // Start processing
    await this.startProcessing(urlSource, widget);

    logger.info(`URL source recrawl started: ${urlSourceId}`);
    return urlSource;
  }

  /**
   * Update URL source processing status
   */
  async updateStatus(options: UpdateUrlSourceStatusOptions): Promise<UrlSource> {
    const { urlSourceId, status, progress, stage, error } = options;

    const urlSource = await UrlSource.findByPk(urlSourceId);
    if (!urlSource) {
      throw new AppError('URL source not found', 404);
    }

    const updates: Partial<UrlSource> = {
      processingStatus: status,
      processingLastUpdated: new Date(),
    };

    if (progress !== undefined) {
      updates.processingProgress = progress;
    }

    if (stage !== undefined) {
      updates.processingStage = stage;
    }

    if (error !== undefined) {
      updates.processingError = error;
    }

    if (status === 'processing' && !urlSource.processingStartedAt) {
      updates.processingStartedAt = new Date();
    }

    if (status === 'completed' || status === 'failed') {
      updates.processingCompletedAt = new Date();
    }

    await urlSource.update(updates);
    return urlSource;
  }

  /**
   * Update crawl metadata after successful crawl
   */
  async updateCrawlMetadata(
    urlSourceId: string,
    metadata: {
      title?: string;
      description?: string;
      contentHash?: string;
      pageCount?: number;
      chunkCount?: number;
      characterCount?: number;
    }
  ): Promise<UrlSource> {
    const urlSource = await UrlSource.findByPk(urlSourceId);
    if (!urlSource) {
      throw new AppError('URL source not found', 404);
    }

    await urlSource.update({
      ...metadata,
      lastCrawledAt: new Date(),
    });

    return urlSource;
  }

  /**
   * Get processing stats for a widget's URLs
   */
  async getProcessingStats(widgetId: string, userId: string): Promise<{
    total: number;
    pending: number;
    processing: number;
    completed: number;
    failed: number;
  }> {
    // Verify widget access
    await this.getWidgetWithAccess(widgetId, userId);

    const stats = await UrlSource.findAll({
      where: { widgetId },
      attributes: ['processingStatus'],
      raw: true,
    });

    const result = {
      total: stats.length,
      pending: 0,
      processing: 0,
      completed: 0,
      failed: 0,
    };

    for (const stat of stats) {
      const status = stat.processingStatus as ProcessingStatus;
      if (status in result) {
        result[status]++;
      }
    }

    return result;
  }

  /**
   * Start processing a URL source
   */
  private async startProcessing(urlSource: UrlSource, widget: Widget): Promise<void> {
    try {
      // Get context ID for Qdrant collection naming
      const contextId = await this.getContextId(widget);

      // Create processing request message
      const message: UrlProcessingRequest = {
        type: 'url',
        urlSourceId: urlSource.id,
        widgetId: urlSource.widgetId,
        userId: urlSource.userId,
        url: urlSource.url,
        crawlDepth: urlSource.crawlDepth,
        contextId,
      };

      // Publish to Pub/Sub
      const topic = pubsub.topic(URL_PROCESSING_TOPIC);
      await topic.publishMessage({
        json: message,
      });

      logger.info(`URL processing request published for ${urlSource.id}`);
    } catch (error) {
      logger.error(`Failed to publish processing request for ${urlSource.id}:`, error);

      // Update status to failed
      await urlSource.update({
        processingStatus: 'failed',
        processingError: 'Failed to queue processing request',
      });

      throw new AppError('Failed to start URL processing', 500);
    }
  }

  /**
   * Get context ID for Qdrant collection naming
   * New pattern: Use widget.slug or widget.id directly
   * Legacy pattern: Use folder.slug or channel.id via widget.channelId
   */
  private async getContextId(widget: Widget): Promise<string> {
    // New pattern: If widget has a slug, use it directly
    if (widget.slug) {
      return widget.slug;
    }

    // New pattern: If widget has no channel but has an ID, use widget ID
    if (!widget.channelId) {
      return widget.id;
    }

    // Legacy pattern: Get channel and folder for context
    const channel = await Channel.findByPk(widget.channelId, {
      include: [{
        model: Folder,
        as: 'folder',
        attributes: ['id', 'slug'],
        required: false,
      }],
    });

    if (!channel) {
      throw new AppError('Widget channel not found', 404);
    }

    // Use folder slug if available, otherwise use channel ID
    const folder = (channel as any).folder;
    return folder?.slug || channel.id;
  }

  /**
   * Verify widget exists and user has access
   */
  private async getWidgetWithAccess(widgetId: string, userId: string): Promise<Widget> {
    const widget = await Widget.findByPk(widgetId, {
      include: [{
        model: Channel,
        as: 'channel',
        attributes: ['id', 'userId'],
        required: true,
      }],
    });

    if (!widget) {
      throw new AppError('Widget not found', 404);
    }

    // Check if user owns the channel
    const channel = (widget as any).channel;
    if (channel.userId !== userId) {
      throw new AppError('Access denied', 403);
    }

    return widget;
  }
}

export const urlSourceService = new UrlSourceService();
