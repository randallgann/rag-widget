import { PubSub, Subscription, Message } from '@google-cloud/pubsub';
import { EventEmitter } from 'events';
import { logger } from '../../config/logger';
import { config } from '../../config/environment';
import {
  processDocument,
  processWidgetDocument,
  isDocumentFormat,
  DocumentProcessingRequest,
  WidgetDocumentProcessingRequest
} from './documentProcessor';

/**
 * Service for processing document uploads via Pub/Sub
 * Subscribes to upload-processing-requests and processes document files
 */
export class DocumentProcessorService extends EventEmitter {
  private pubSubClient: PubSub;
  private subscription: Subscription;
  private isRunning: boolean = false;
  private processingCount: number = 0;
  private maxConcurrent: number = 3;

  constructor() {
    super();

    // Initialize GCP Pub/Sub client
    this.pubSubClient = new PubSub({
      projectId: config.gcp.projectId,
    });

    // Subscribe to upload processing requests
    const subscriptionName = process.env.UPLOAD_PROCESSING_SUBSCRIPTION ||
      'upload-processing-requests-sub';

    this.subscription = this.pubSubClient.subscription(subscriptionName);
  }

  /**
   * Start listening for upload processing messages
   */
  async start(): Promise<void> {
    if (this.isRunning) {
      logger.warn('Document processor service is already running');
      return;
    }

    try {
      logger.info('Starting document processor service');

      // Check if subscription exists
      const [exists] = await this.subscription.exists();
      if (!exists) {
        logger.warn(`Subscription ${this.subscription.name} does not exist. Creating it...`);

        // Try to create the subscription
        const topicName = process.env.UPLOAD_PROCESSING_TOPIC ||
          'upload-processing-requests';

        try {
          const topic = this.pubSubClient.topic(topicName);
          const [topicExists] = await topic.exists();
          if (!topicExists) {
            logger.error(`Topic ${topicName} does not exist. Cannot create subscription.`);
            throw new Error(`Missing topic: ${topicName}`);
          }

          await this.pubSubClient.createSubscription(topicName, this.subscription.name, {
            ackDeadlineSeconds: 600, // 10 minutes for processing
            messageRetentionDuration: { seconds: 604800 }, // 7 days
            expirationPolicy: {}, // Never expires
          });
          logger.info(`Created subscription: ${this.subscription.name}`);
        } catch (createError: any) {
          if (createError.code !== 6) { // 6 = ALREADY_EXISTS
            throw createError;
          }
        }
      }

      logger.info(`Using subscription: ${this.subscription.name}`);

      // Set up message handler
      this.subscription.on('message', this.handleMessage.bind(this));
      this.subscription.on('error', (error) => {
        logger.error('Document processor subscription error:', error);
        this.emit('error', error);
      });

      this.isRunning = true;
      logger.info('Document processor service started successfully');

    } catch (error: any) {
      logger.error('Failed to start document processor service:', error);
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
      logger.info('Stopping document processor service');
      await this.subscription.close();
      this.isRunning = false;
      logger.info('Document processor service stopped successfully');
    } catch (error: any) {
      logger.error('Error stopping document processor service:', error);
      throw error;
    }
  }

  /**
   * Handle incoming upload processing messages
   * Supports both legacy upload-based and new widget-centric document processing
   */
  private async handleMessage(message: Message): Promise<void> {
    try {
      const messageStr = Buffer.from(message.data).toString();
      logger.debug(`Received upload processing message: ${messageStr.substring(0, 200)}...`);

      const requestData = JSON.parse(messageStr);

      // Check if this is a widget-centric document request
      if (requestData.contentSourceId && requestData.widgetId) {
        await this.handleWidgetDocumentMessage(requestData as WidgetDocumentProcessingRequest, message);
        return;
      }

      // Handle legacy upload-based document request
      const request: DocumentProcessingRequest = requestData;

      // Validate required fields
      if (!request.uploadId || !request.userId || !request.filePath || !request.format) {
        logger.warn('Invalid message format, missing required fields');
        message.ack();
        return;
      }

      // Check if this is a document format we can process
      if (!isDocumentFormat(request.format)) {
        // Not a document - this message is for the audio/video transcriptor service
        // We should NOT ack it so the other service can process it
        logger.debug(`Skipping non-document format: ${request.format} (${request.uploadId})`);
        // Don't ack - let another subscriber handle it
        message.nack();
        return;
      }

      // Check concurrent processing limit
      if (this.processingCount >= this.maxConcurrent) {
        logger.debug('Max concurrent processing reached, nacking message for later');
        message.nack();
        return;
      }

      logger.info(`Processing document upload: ${request.uploadId} (format: ${request.format})`);

      this.processingCount++;

      try {
        await processDocument(request);
        message.ack();

        this.emit('processed', {
          uploadId: request.uploadId,
          format: request.format
        });

        logger.info(`Document processing completed: ${request.uploadId}`);

      } catch (processError: any) {
        logger.error(`Document processing failed: ${request.uploadId}`, processError);
        // Still ack the message to prevent infinite retries
        // The status has been updated to 'failed' in the database
        message.ack();

        this.emit('processingError', {
          uploadId: request.uploadId,
          error: processError.message
        });
      } finally {
        this.processingCount--;
      }

    } catch (error: any) {
      logger.error('Error handling upload message:', error);
      // Ack to prevent infinite retries on malformed messages
      message.ack();
    }
  }

  /**
   * Handle widget-centric document processing messages
   * Uses ContentSource model and widget context directly
   */
  private async handleWidgetDocumentMessage(
    request: WidgetDocumentProcessingRequest,
    message: Message
  ): Promise<void> {
    // Validate required fields for widget document processing
    if (!request.contentSourceId || !request.widgetId || !request.userId ||
        !request.filePath || !request.format) {
      logger.warn('Invalid widget document message format, missing required fields');
      message.ack();
      return;
    }

    // Check if this is a document format we can process
    if (!isDocumentFormat(request.format)) {
      logger.debug(`Skipping non-document format: ${request.format} (${request.contentSourceId})`);
      message.nack();
      return;
    }

    // Check concurrent processing limit
    if (this.processingCount >= this.maxConcurrent) {
      logger.debug('Max concurrent processing reached, nacking message for later');
      message.nack();
      return;
    }

    logger.info(`Processing widget document: ${request.contentSourceId} (format: ${request.format})`);

    this.processingCount++;

    try {
      await processWidgetDocument(request);
      message.ack();

      this.emit('widgetDocumentProcessed', {
        contentSourceId: request.contentSourceId,
        widgetId: request.widgetId,
        format: request.format
      });

      logger.info(`Widget document processing completed: ${request.contentSourceId}`);

    } catch (processError: any) {
      logger.error(`Widget document processing failed: ${request.contentSourceId}`, processError);
      // Still ack the message to prevent infinite retries
      // The status has been updated to 'failed' in the database
      message.ack();

      this.emit('widgetDocumentProcessingError', {
        contentSourceId: request.contentSourceId,
        widgetId: request.widgetId,
        error: processError.message
      });
    } finally {
      this.processingCount--;
    }
  }

  /**
   * Get current processing status
   */
  getStatus(): { isRunning: boolean; processingCount: number; maxConcurrent: number } {
    return {
      isRunning: this.isRunning,
      processingCount: this.processingCount,
      maxConcurrent: this.maxConcurrent
    };
  }
}

// Export singleton instance
export const documentProcessorService = new DocumentProcessorService();
