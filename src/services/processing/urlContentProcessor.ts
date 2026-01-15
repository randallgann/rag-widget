/**
 * URL Content Processor
 * Processes URL crawling requests via Pub/Sub
 */

import { PubSub, Subscription, Message } from '@google-cloud/pubsub';
import { EventEmitter } from 'events';
import crypto from 'crypto';
import { logger } from '../../config/logger';
import { config } from '../../config/environment';
import { firecrawlClient } from '../crawling/firecrawlClient';
import { urlSourceService } from '../urlSource/urlSourceService';
import Widget from '../../db/models/Widget';
import ContentSource from '../../db/models/ContentSource';
import { chunkText, getChunkStats } from './chunker';
import {
  UrlProcessingRequest,
  UrlProcessingStatusUpdate,
  CrawlResult,
} from '../../types/urlSource';
import { UrlMetadata } from '../../types/contentSource';

/**
 * Interface for chat-copilot import request (matching existing pattern)
 */
interface ChatCopilotImportRequest {
  userId: string;
  channelId: string;
  videoId: string;      // URL source ID for URLs
  videoTitle: string;   // Page title
  videoUrl: string;     // URL
  segments: Array<{
    text: string;
    startTime: number;
    endTime: number;
  }>;
}

/**
 * Interface for URL completion message (published to results topic) - legacy UrlSource-based
 */
interface UrlCompletionMessage {
  message_id: string;
  type: 'url';
  url_source_id: string;
  widget_id: string;
  user_id: string;
  context_id: string;
  status: 'completed' | 'failed';
  segments: Array<{
    text: string;
    start_time: number;
    end_time: number;
  }>;
  metadata: {
    url: string;
    title: string;
    pageCount: number;
    chunkCount: number;
    totalCharacters: number;
    contentHash: string;
  };
  error?: string;
  timestamp: string;
}

/**
 * Interface for widget content completion message (new widget_content type)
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
 * Uses ContentSource model instead of UrlSource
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
  private progressTopic: string;
  private isRunning: boolean = false;
  private processingCount: number = 0;
  private maxConcurrent: number = 3;
  private chatCopilotBaseUrl: string;

  constructor() {
    super();

    // Initialize GCP Pub/Sub client
    this.pubSubClient = new PubSub({
      projectId: config.gcp.projectId,
    });

    // IMPORTANT: URL processing uses a SEPARATE subscription from document processing
    // to prevent message routing conflicts (document processor ACKing URL messages)
    const subscriptionName = config.gcp.pubsub.urlProcessingSubscription;

    this.subscription = this.pubSubClient.subscription(subscriptionName);
    this.resultsTopic = config.gcp.pubsub.videoProcessingResultsTopic;
    this.progressTopic = config.gcp.pubsub.videoProcessingStatusTopic;
    this.chatCopilotBaseUrl = config.kernelApi?.baseUrl || 'http://chat-copilot-webapi:3080';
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
      // Since we're on a dedicated subscription, all messages should be URL type
      if (request.type !== 'url') {
        logger.warn(`Unexpected message type on URL subscription: ${request.type}`);
        message.ack(); // Ack to prevent infinite retries
        return;
      }

      // Determine if this is a new widget-centric request (contentSourceId) or legacy (urlSourceId)
      const isWidgetRequest = !!request.contentSourceId && !request.urlSourceId;
      const sourceId = request.contentSourceId || request.urlSourceId;

      // Validate required fields
      if (!sourceId || !request.userId || !request.url) {
        logger.warn('Invalid URL processing message, missing required fields', {
          hasSourceId: !!sourceId,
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

      logger.info(`Processing URL: ${request.url} (${sourceId}, isWidgetRequest: ${isWidgetRequest})`);

      this.processingCount++;

      try {
        if (isWidgetRequest) {
          // New widget-centric processing path (uses ContentSource model)
          await this.processWidgetUrl({
            contentSourceId: request.contentSourceId,
            widgetId: request.widgetId,
            userId: request.userId,
            url: request.url,
            crawlDepth: request.crawlDepth || 0,
          });
        } else {
          // Legacy processing path (uses UrlSource model)
          await this.processUrl(request as UrlProcessingRequest);
        }
        message.ack();

        this.emit('processed', {
          urlSourceId: sourceId,
          url: request.url,
        });

        logger.info(`URL processing completed: ${sourceId}`);

      } catch (processError: any) {
        logger.error(`URL processing failed: ${sourceId}`, processError);
        // Still ack the message to prevent infinite retries
        message.ack();

        this.emit('processingError', {
          urlSourceId: sourceId,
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
   * Process a single URL
   */
  private async processUrl(request: UrlProcessingRequest): Promise<void> {
    const { urlSourceId, url, crawlDepth, contextId, userId, widgetId } = request;

    try {
      // Update status to processing
      await this.updateStatus({
        urlSourceId,
        status: 'processing',
        progress: 0,
        stage: 'validating',
      });

      // Crawl the URL
      await this.updateStatus({
        urlSourceId,
        status: 'processing',
        progress: 10,
        stage: 'crawling',
      });

      let crawlResults: CrawlResult[];
      if (crawlDepth > 1) {
        // Multi-page crawl
        crawlResults = await firecrawlClient.crawlSite(url, {
          maxDepth: crawlDepth,
          limit: 100,
        });
      } else {
        // Single page scrape
        const result = await firecrawlClient.scrapeUrl(url);
        crawlResults = [result];
      }

      if (crawlResults.length === 0) {
        throw new Error('No content extracted from URL');
      }

      // Update status - extracting
      await this.updateStatus({
        urlSourceId,
        status: 'processing',
        progress: 40,
        stage: 'extracting',
      });

      // Combine all page content
      const allContent = crawlResults.map((r) => r.markdown || r.content).join('\n\n');
      const mainTitle = crawlResults[0].title || url;

      // Calculate content hash for change detection
      const contentHash = crypto.createHash('sha256').update(allContent).digest('hex');

      // Update status - chunking
      await this.updateStatus({
        urlSourceId,
        status: 'processing',
        progress: 60,
        stage: 'chunking',
      });

      // Chunk the content
      const chunks = chunkText(allContent, {
        targetChars: 1000,
        overlapChars: 200,
        maxChars: 2000,
      });

      const stats = getChunkStats(chunks);

      // Convert chunks to segments format for chat-copilot
      const segments = chunks.map((chunk, index) => ({
        text: chunk.text,
        startTime: index,
        endTime: index + 1,
      }));

      // Update status - embedding
      await this.updateStatus({
        urlSourceId,
        status: 'processing',
        progress: 80,
        stage: 'embedding',
      });

      // Import to chat-copilot for embedding
      await this.importToChatCopilot({
        userId,
        channelId: contextId,
        videoId: urlSourceId,
        videoTitle: mainTitle,
        videoUrl: `url://${urlSourceId}/${encodeURIComponent(url)}`,
        segments: segments.map((s) => ({
          text: s.text,
          startTime: s.startTime,
          endTime: s.endTime,
        })),
      });

      // Update URL source with metadata
      await urlSourceService.updateCrawlMetadata(urlSourceId, {
        title: mainTitle,
        description: crawlResults[0].metadata?.description,
        contentHash,
        pageCount: crawlResults.length,
        chunkCount: stats.totalChunks,
        characterCount: stats.totalCharacters,
      });

      // Update status to completed
      await urlSourceService.updateStatus({
        urlSourceId,
        status: 'completed',
        progress: 100,
        stage: 'completed',
      });

      // Publish completion message
      await this.publishCompletionMessage({
        message_id: `url-${urlSourceId}-${Date.now()}`,
        type: 'url',
        url_source_id: urlSourceId,
        widget_id: widgetId,
        user_id: userId,
        context_id: contextId,
        status: 'completed',
        segments: segments.map((s) => ({
          text: s.text,
          start_time: s.startTime,
          end_time: s.endTime,
        })),
        metadata: {
          url,
          title: mainTitle,
          pageCount: crawlResults.length,
          chunkCount: stats.totalChunks,
          totalCharacters: stats.totalCharacters,
          contentHash,
        },
        timestamp: new Date().toISOString(),
      });

    } catch (error: any) {
      logger.error(`URL processing error for ${urlSourceId}:`, error);

      // Update status to failed
      await urlSourceService.updateStatus({
        urlSourceId,
        status: 'failed',
        error: error.message || 'Unknown error',
      });

      // Publish failure message
      await this.publishCompletionMessage({
        message_id: `url-${urlSourceId}-${Date.now()}`,
        type: 'url',
        url_source_id: urlSourceId,
        widget_id: widgetId,
        user_id: userId,
        context_id: contextId,
        status: 'failed',
        segments: [],
        metadata: {
          url,
          title: '',
          pageCount: 0,
          chunkCount: 0,
          totalCharacters: 0,
          contentHash: '',
        },
        error: error.message || 'Unknown error',
        timestamp: new Date().toISOString(),
      });

      throw error;
    }
  }

  /**
   * Update processing status and broadcast via WebSocket
   */
  private async updateStatus(update: UrlProcessingStatusUpdate): Promise<void> {
    try {
      // Update database
      await urlSourceService.updateStatus(update);

      // Publish progress update
      const topic = this.pubSubClient.topic(this.progressTopic);
      await topic.publishMessage({
        json: {
          type: 'url',
          urlSourceId: update.urlSourceId,
          status: update.status,
          progress: update.progress,
          stage: update.stage,
          timestamp: new Date().toISOString(),
        },
      });
    } catch (error) {
      logger.error('Failed to update URL processing status:', error);
    }
  }

  /**
   * Import content to chat-copilot for embedding
   */
  private async importToChatCopilot(request: ChatCopilotImportRequest): Promise<void> {
    const url = `${this.chatCopilotBaseUrl}/api/memory/import-transcript`;

    logger.info(`Importing URL content to chat-copilot: ${request.videoId}`);

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        userId: request.userId,
        channelId: request.channelId,
        videoId: request.videoId,
        videoTitle: request.videoTitle,
        videoUrl: request.videoUrl,
        segments: request.segments,
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Chat-copilot import failed: ${response.status} ${errorText}`);
    }

    const result = await response.json();
    logger.info(`Chat-copilot import successful: ${result.importId || 'unknown'}`);
  }

  /**
   * Publish completion message to results topic (legacy UrlSource-based)
   */
  private async publishCompletionMessage(message: UrlCompletionMessage): Promise<void> {
    try {
      const topic = this.pubSubClient.topic(this.resultsTopic);
      await topic.publishMessage({
        json: message,
      });
      logger.debug(`Published URL completion message: ${message.url_source_id}`);
    } catch (error) {
      logger.error('Failed to publish URL completion message:', error);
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
   * This is the new path for widget-based URL crawling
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
        processingStartedAt: new Date(),
        processingLastUpdated: new Date(),
      });

      // Crawl the URL
      await contentSource.update({
        processingProgress: 10,
        processingStage: 'crawling',
        processingLastUpdated: new Date(),
      });

      let crawlResults: CrawlResult[];
      if (crawlDepth > 1) {
        crawlResults = await firecrawlClient.crawlSite(url, {
          maxDepth: crawlDepth,
          limit: 100,
        });
      } else {
        const result = await firecrawlClient.scrapeUrl(url);
        crawlResults = [result];
      }

      if (crawlResults.length === 0) {
        throw new Error('No content extracted from URL');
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
      };

      await contentSource.update({
        title: mainTitle,
        description: crawlResults[0].metadata?.description || null,
        processingStatus: 'processing',
        processingProgress: 80,
        processingStage: 'awaiting_import',
        processingLastUpdated: new Date(),
        metadata: urlMetadata,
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
          { where: { id: contentSourceId } }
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
