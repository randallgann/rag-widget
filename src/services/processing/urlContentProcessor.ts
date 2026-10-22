/**
 * URL Content Processor
 * Processes URL crawling requests via Pub/Sub using the widget-centric ContentSource model
 */

import { PubSub, Subscription, Message } from '@google-cloud/pubsub';
import { EventEmitter } from 'events';
import crypto from 'crypto';
import { logger } from '../../config/logger';
import { config } from '../../config/environment';
import { firecrawlClient, CrawlResult, CrawlSummary } from '../crawling/firecrawlClient';
import Widget from '../../db/models/Widget';
import ContentSource from '../../db/models/ContentSource';
import { chunkText, getChunkStats } from './chunker';
import { UrlMetadata } from '../../types/contentSource';
import { attemptWhere, IN_FLIGHT_STATUSES } from '../billing/attemptGuard';

/**
 * Interface for widget content completion message
 */
interface WidgetContentCompletionMessage {
  message_id: string;
  type: 'widget_content';
  content_source_id: string;
  widget_id: string;
  user_id: string;
  source_type: 'url' | 'upload' | 'youtube';
  status: 'completed' | 'failed';
  segments: Array<{
    text: string;
    start_time: number;
    end_time: number;
  }>;
  metadata: {
    title: string;
    chunkCount: number;
    totalCharacters: number;
    [key: string]: any;
  };
  error?: string;
  timestamp: string;
}

/**
 * Interface for widget-centric URL processing request
 * Uses ContentSource model
 */
export interface WidgetUrlProcessingRequest {
  contentSourceId: string;
  widgetId: string;
  userId: string;
  url: string;
  crawlDepth: number;
}

/**
 * Service for processing URL crawl requests via Pub/Sub
 */
export class UrlContentProcessorService extends EventEmitter {
  private pubSubClient: PubSub;
  private subscription: Subscription;
  private resultsTopic: string;
  private isRunning: boolean = false;
  private processingCount: number = 0;
  private maxConcurrent: number = 3;

  constructor() {
    super();

    // Initialize GCP Pub/Sub client
    this.pubSubClient = new PubSub({
      projectId: config.gcp.projectId,
    });

    // URL processing subscription
    const subscriptionName = config.gcp.pubsub.urlProcessingSubscription;

    this.subscription = this.pubSubClient.subscription(subscriptionName);
    this.resultsTopic = config.gcp.pubsub.videoProcessingResultsTopic;
  }

  /**
   * Start listening for URL processing messages
   */
  async start(): Promise<void> {
    if (this.isRunning) {
      logger.warn('URL content processor service is already running');
      return;
    }

    // Check if Firecrawl is configured
    if (!firecrawlClient.isConfigured()) {
      logger.warn('Firecrawl API key not configured. URL processing will not be available.');
      return;
    }

    try {
      logger.info('Starting URL content processor service');

      // Check if subscription exists
      const [exists] = await this.subscription.exists();
      if (!exists) {
        logger.warn(`Subscription ${this.subscription.name} does not exist`);
        throw new Error(`Missing subscription: ${this.subscription.name}`);
      }

      logger.info(`Using subscription: ${this.subscription.name}`);

      // Set up message handler
      this.subscription.on('message', this.handleMessage.bind(this));
      this.subscription.on('error', (error) => {
        logger.error('URL processor subscription error:', error);
        this.emit('error', error);
      });

      this.isRunning = true;
      logger.info('URL content processor service started successfully');

    } catch (error: any) {
      logger.error('Failed to start URL content processor service:', error);
      throw error;
    }
  }

  /**
   * Stop listening for messages
   */
  async stop(): Promise<void> {
    if (!this.isRunning) {
      return;
    }

    try {
      logger.info('Stopping URL content processor service');
      await this.subscription.close();
      this.isRunning = false;
      logger.info('URL content processor service stopped successfully');
    } catch (error: any) {
      logger.error('Error stopping URL content processor service:', error);
      throw error;
    }
  }

  /**
   * Handle incoming URL processing messages
   */
  private async handleMessage(message: Message): Promise<void> {
    try {
      const messageStr = Buffer.from(message.data).toString();
      logger.debug(`Received URL processing message: ${messageStr.substring(0, 200)}...`);

      const request = JSON.parse(messageStr);

      // Validate this is a URL processing request
      if (request.type !== 'url') {
        logger.warn(`Unexpected message type on URL subscription: ${request.type}`);
        message.ack();
        return;
      }

      // Only handle widget-centric requests (contentSourceId)
      if (!request.contentSourceId) {
        logger.warn('URL processing message missing contentSourceId, skipping');
        message.ack();
        return;
      }

      // Validate required fields
      if (!request.userId || !request.url) {
        logger.warn('Invalid URL processing message, missing required fields', {
          hasContentSourceId: !!request.contentSourceId,
          hasUserId: !!request.userId,
          hasUrl: !!request.url,
        });
        message.ack();
        return;
      }

      // Check concurrent processing limit
      if (this.processingCount >= this.maxConcurrent) {
        logger.debug('Max concurrent processing reached, nacking message for later');
        message.nack();
        return;
      }

      logger.info(`Processing URL: ${request.url} (${request.contentSourceId})`);

      this.processingCount++;

      try {
        await this.processWidgetUrl({
          contentSourceId: request.contentSourceId,
          widgetId: request.widgetId,
          userId: request.userId,
          url: request.url,
          crawlDepth: request.crawlDepth || 0,
        });
        message.ack();

        this.emit('processed', {
          contentSourceId: request.contentSourceId,
          url: request.url,
        });

        logger.info(`URL processing completed: ${request.contentSourceId}`);

      } catch (processError: any) {
        logger.error(`URL processing failed: ${request.contentSourceId}`, processError);
        message.ack();

        this.emit('processingError', {
          contentSourceId: request.contentSourceId,
          error: processError.message,
        });
      } finally {
        this.processingCount--;
      }

    } catch (error: any) {
      logger.error('Error handling URL message:', error);
      message.ack();
    }
  }

  /**
   * Publish widget content completion message to results topic
   */
  private async publishWidgetContentCompletionMessage(message: WidgetContentCompletionMessage): Promise<void> {
    try {
      const topic = this.pubSubClient.topic(this.resultsTopic);
      await topic.publishMessage({
        json: message,
      });
      logger.debug(`Published widget content completion message: ${message.content_source_id}`);
    } catch (error) {
      logger.error('Failed to publish widget content completion message:', error);
    }
  }

  /**
   * Process a URL using widget-centric ContentSource model
   *
   * This processor handles:
   * - URL crawling via Firecrawl
   * - Content extraction and chunking
   * - Publishing completion message to Pub/Sub
   *
   * The actual embedding/import to chat-copilot is handled by TranscriptMemoryService
   * when it receives the completion message. This ensures consistent handling with
   * video transcripts and document uploads, and allows TranscriptMemoryService to
   * properly resolve the Qdrant collection name based on widget ownership model
   * (channel-based vs standalone widgets).
   */
  async processWidgetUrl(request: WidgetUrlProcessingRequest): Promise<void> {
    const { contentSourceId, widgetId, userId, url, crawlDepth } = request;
    // This attempt's start (#34 R22): stamped on the row, and the failure write is pinned to it.
    const attemptStartedAt = new Date();

    try {
      // Get content source and widget
      const contentSource = await ContentSource.findByPk(contentSourceId);
      if (!contentSource) {
        throw new Error(`ContentSource not found: ${contentSourceId}`);
      }

      const widget = await Widget.findByPk(widgetId);
      if (!widget) {
        throw new Error(`Widget not found: ${widgetId}`);
      }

      logger.info(`[URL_PROCESSOR] Processing URL for widget ${widgetId}: ${url}`);

      // Update status to processing
      await contentSource.update({
        processingStatus: 'processing',
        processingProgress: 0,
        processingStage: 'validating',
        processingStartedAt: attemptStartedAt,
        processingLastUpdated: new Date(),
      });

      // Crawl the URL
      await contentSource.update({
        processingProgress: 10,
        processingStage: 'crawling',
        processingLastUpdated: new Date(),
      });

      let crawlResults: CrawlResult[];
      let crawlSummary: CrawlSummary | null = null;

      if (crawlDepth > 1) {
        crawlSummary = await firecrawlClient.crawlSiteWithSummary(url, {
          maxDepth: crawlDepth,
          limit: 100,
        });
        crawlResults = crawlSummary.results;
      } else {
        const result = await firecrawlClient.scrapeUrl(url);
        crawlResults = [result];
      }

      if (crawlResults.length === 0) {
        throw new Error('No content extracted from URL');
      }

      // Log partial success info if applicable
      if (crawlSummary?.partialSuccess) {
        logger.warn(`[URL_PROCESSOR] Partial crawl success for ${url}: ${crawlSummary.totalSucceeded} succeeded, ${crawlSummary.totalFailed} failed`);
        if (crawlSummary.failedUrls.length > 0) {
          logger.warn(`[URL_PROCESSOR] Failed URLs: ${crawlSummary.failedUrls.slice(0, 10).join(', ')}${crawlSummary.failedUrls.length > 10 ? '...' : ''}`);
        }
      }

      // Update status - extracting
      await contentSource.update({
        processingProgress: 40,
        processingStage: 'extracting',
        processingLastUpdated: new Date(),
      });

      // Combine all page content
      const allContent = crawlResults.map((r) => r.markdown || r.content).join('\n\n');
      const mainTitle = crawlResults[0].title || url;

      // Calculate content hash for change detection
      const contentHash = crypto.createHash('sha256').update(allContent).digest('hex');

      // Update status - chunking
      await contentSource.update({
        processingProgress: 60,
        processingStage: 'chunking',
        processingLastUpdated: new Date(),
      });

      // Chunk the content
      const chunks = chunkText(allContent, {
        targetChars: 1000,
        overlapChars: 200,
        maxChars: 2000,
      });

      const stats = getChunkStats(chunks);

      // Convert chunks to segments format for completion message
      const segments = chunks.map((chunk, index) => ({
        text: chunk.text,
        startTime: index,
        endTime: index + 1,
      }));

      // Update ContentSource with metadata
      // Note: Status is set to 'processing' with stage 'awaiting_import' because
      // the actual embedding/import to chat-copilot happens in TranscriptMemoryService
      // when it receives the completion message
      const urlMetadata: UrlMetadata = {
        url,
        normalizedUrl: url.toLowerCase().replace(/\/$/, ''),
        crawlDepth,
        contentHash,
        characterCount: stats.totalCharacters,
        chunkCount: stats.totalChunks,
        pagesProcessed: crawlResults.length,
        ...(crawlSummary?.partialSuccess && {
          partialSuccess: true,
          pagesFailed: crawlSummary.totalFailed,
          failedUrls: crawlSummary.failedUrls.slice(0, 20), // Store up to 20 failed URLs
        }),
      };

      // Build processing message for partial success
      let processingNote = '';
      if (crawlSummary?.partialSuccess) {
        processingNote = `Processed ${crawlResults.length} pages successfully. ${crawlSummary.totalFailed} pages failed (likely expired or inaccessible URLs).`;
      }

      await contentSource.update({
        title: mainTitle,
        description: crawlResults[0].metadata?.description || null,
        processingStatus: 'processing',
        processingProgress: 80,
        processingStage: 'awaiting_import',
        processingLastUpdated: new Date(),
        metadata: urlMetadata,
        ...(processingNote && { processingError: processingNote }), // Store as note, not error
      });

      // Publish completion message using widget_content type
      await this.publishWidgetContentCompletionMessage({
        message_id: `widget-url-${contentSourceId}-${Date.now()}`,
        type: 'widget_content',
        content_source_id: contentSourceId,
        widget_id: widgetId,
        user_id: userId,
        source_type: 'url',
        status: 'completed',
        segments: segments.map((s) => ({
          text: s.text,
          start_time: s.startTime,
          end_time: s.endTime,
        })),
        metadata: {
          title: mainTitle,
          url,
          pageCount: crawlResults.length,
          chunkCount: stats.totalChunks,
          totalCharacters: stats.totalCharacters,
          contentHash,
          ...(crawlSummary?.partialSuccess && {
            partialSuccess: true,
            pagesFailed: crawlSummary.totalFailed,
          }),
        },
        timestamp: new Date().toISOString(),
      });

      logger.info(`Widget URL processing completed: ${contentSourceId}`);

    } catch (error: any) {
      logger.error(`Widget URL processing error for ${contentSourceId}:`, error);

      // Update status to failed
      try {
        await ContentSource.update(
          {
            processingStatus: 'failed',
            processingError: error.message || 'Unknown error',
            processingLastUpdated: new Date(),
          },
          { where: attemptWhere(contentSourceId, attemptStartedAt, IN_FLIGHT_STATUSES) }
        );
      } catch (updateError: any) {
        logger.error(`Failed to update content source status: ${updateError.message}`);
      }

      // Publish failure message
      await this.publishWidgetContentCompletionMessage({
        message_id: `widget-url-${contentSourceId}-${Date.now()}`,
        type: 'widget_content',
        content_source_id: contentSourceId,
        widget_id: widgetId,
        user_id: userId,
        source_type: 'url',
        status: 'failed',
        segments: [],
        metadata: {
          title: '',
          url,
          chunkCount: 0,
          totalCharacters: 0,
        },
        error: error.message || 'Unknown error',
        timestamp: new Date().toISOString(),
      });

      throw error;
    }
  }

  /**
   * Get current processing status
   */
  getStatus(): { isRunning: boolean; processingCount: number; maxConcurrent: number } {
    return {
      isRunning: this.isRunning,
      processingCount: this.processingCount,
      maxConcurrent: this.maxConcurrent,
    };
  }
}

// Export singleton instance
export const urlContentProcessorService = new UrlContentProcessorService();
