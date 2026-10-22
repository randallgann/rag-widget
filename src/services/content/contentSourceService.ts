import { logger } from '../../config/logger';
import Widget from '../../db/models/Widget';
import Channel from '../../db/models/Channel';
import ContentSource from '../../db/models/ContentSource';
import { kernelService } from '../kernel/kernelService';
import { widgetService } from '../widget/widgetService';
import { collectionNameForWidget } from '../context/knowledgeContextResolver';
import { assertDocumentFormat, mediaUploadUnavailable } from '../uploads/documentOnly';
import {
  ContentSourceType,
  ContentProcessingStatus,
  YouTubeMetadata,
  UploadMetadata,
  UrlMetadata,
  ContentMetadata
} from '../../types/contentSource';
import { PubSub } from '@google-cloud/pubsub';
import { config } from '../../config/environment';
import { Storage } from '@google-cloud/storage';

/**
 * DTO for creating a YouTube content source
 */
export interface CreateYouTubeContentDto {
  youtubeVideoId: string;
  title: string;
  description?: string;
  thumbnailUrl?: string;
  channelTitle?: string;
  duration?: string;           // ISO 8601 duration format (e.g., "PT5M30S")
  durationSeconds?: number;    // Duration in seconds for convenience
}

/**
 * DTO for creating an upload content source
 */
export interface CreateUploadContentDto {
  title: string;
  description?: string;
  originalFilename: string;
  fileSize: number;
  mimeType: string;
  format: string;
  gcsPath: string;
}

/**
 * DTO for creating a URL content source
 */
export interface CreateUrlContentDto {
  url: string;
  title?: string;
  description?: string;
  crawlDepth?: number;
}

/**
 * Filters for querying content sources
 */
export interface ContentSourceFilters {
  sourceType?: ContentSourceType;
  processingStatus?: ContentProcessingStatus;
}

/**
 * Service for managing unified content sources for widgets
 * Handles CRUD operations, processing job publishing, and vector cleanup
 */
class ContentSourceService {
  private pubSubClient: PubSub;
  private storage: Storage;

  constructor() {
    this.pubSubClient = new PubSub({
      projectId: config.gcp.projectId
    });
    this.storage = new Storage({
      projectId: config.gcp.projectId
    });
  }

  /**
   * Create a YouTube content source for a widget
   */
  async createYouTubeContent(
    widgetId: string,
    userId: string,
    dto: CreateYouTubeContentDto,
    quoteId?: string
  ): Promise<ContentSource> {
    const widget = await this.validateWidgetAccess(widgetId, userId);

    // Ensure kernel is initialized (lazy initialization)
    await this.ensureKernelInitialized(widget);

    const metadata: YouTubeMetadata = {
      youtubeVideoId: dto.youtubeVideoId,
      thumbnailUrl: dto.thumbnailUrl,
      youtubeChannelName: dto.channelTitle,
      duration: dto.duration,
      durationSeconds: dto.durationSeconds
    };

    const contentSource = await ContentSource.create({
      widgetId,
      userId,
      sourceType: 'youtube',
      title: dto.title,
      description: dto.description || null,
      processingStatus: 'pending',
      processingProgress: 0,
      metadata
    });

    logger.info(`Created YouTube content source ${contentSource.id} for widget ${widgetId}`);

    // Issue #34 P3-R13: paid before it is published (nothing is created when it can't be paid)
    const paid = await this.payForNewContent(contentSource, quoteId);

    await this.publishPaidAttempt(contentSource, paid, () => this.publishProcessingJob(this.youtubeJob(contentSource, dto.youtubeVideoId)));

    return contentSource;
  }

  /**
   * Create an upload content source for a widget
   * Note: File should already be uploaded to GCS before calling this
   */
  async createUploadContent(
    widgetId: string,
    userId: string,
    dto: CreateUploadContentDto,
    quoteId?: string
  ): Promise<ContentSource> {
    // Issue #43: documents only for now (audio and video: 415, nothing created or charged).
    assertDocumentFormat(dto.format);

    const widget = await this.validateWidgetAccess(widgetId, userId);

    // Ensure kernel is initialized
    await this.ensureKernelInitialized(widget);

    const metadata: UploadMetadata = {
      originalFilename: dto.originalFilename,
      fileSize: dto.fileSize,
      mimeType: dto.mimeType,
      format: dto.format,
      gcsPath: dto.gcsPath
    };

    const contentSource = await ContentSource.create({
      widgetId,
      userId,
      sourceType: 'upload',
      title: dto.title,
      description: dto.description || null,
      processingStatus: 'pending',
      processingProgress: 0,
      metadata
    });

    logger.info(`Created upload content source ${contentSource.id} for widget ${widgetId}`);

    // Issue #34 P3-R13: a media file is paid before it is published; a document is free
    const paid = await this.payForNewContent(contentSource, quoteId);

    // Publish processing job
    await this.publishPaidAttempt(contentSource, paid, () => this.publishProcessingJob({
      contentSourceId: contentSource.id,
      widgetId,
      userId,
      sourceType: 'upload',
      filePath: dto.gcsPath,
      format: dto.format,
      title: dto.title,
      originalFilename: dto.originalFilename,
      fileSize: dto.fileSize,
      mimeType: dto.mimeType
    }));

    return contentSource;
  }

  /**
   * Create a URL content source for a widget
   */
  async createUrlContent(
    widgetId: string,
    userId: string,
    dto: CreateUrlContentDto
  ): Promise<ContentSource> {
    const widget = await this.validateWidgetAccess(widgetId, userId);

    // Ensure kernel is initialized
    await this.ensureKernelInitialized(widget);

    // Normalize URL - remove trailing slashes, lowercase hostname
    const normalizedUrl = this.normalizeUrl(dto.url);

    const metadata: UrlMetadata = {
      url: dto.url,
      normalizedUrl,
      crawlDepth: dto.crawlDepth || 0
    };

    const contentSource = await ContentSource.create({
      widgetId,
      userId,
      sourceType: 'url',
      title: dto.title || dto.url,
      description: dto.description || null,
      processingStatus: 'pending',
      processingProgress: 0,
      metadata
    });

    logger.info(`Created URL content source ${contentSource.id} for widget ${widgetId}`);

    // Publish processing job
    await this.publishProcessingJob({
      contentSourceId: contentSource.id,
      widgetId,
      userId,
      sourceType: 'url',
      url: dto.url,
      crawlDepth: dto.crawlDepth || 0
    });

    return contentSource;
  }

  /**
   * Get all content sources for a widget
   */
  async findAllByWidget(
    widgetId: string,
    userId: string,
    filters?: ContentSourceFilters
  ): Promise<ContentSource[]> {
    await this.validateWidgetAccess(widgetId, userId);

    const where: any = { widgetId };
    if (filters?.sourceType) {
      where.sourceType = filters.sourceType;
    }
    if (filters?.processingStatus) {
      where.processingStatus = filters.processingStatus;
    }

    return ContentSource.findAll({
      where,
      order: [['createdAt', 'DESC']]
    });
  }

  /**
   * Get a single content source by ID
   */
  async findById(
    contentSourceId: string,
    userId: string
  ): Promise<ContentSource | null> {
    const content = await ContentSource.findByPk(contentSourceId, {
      include: [{
        model: Widget,
        as: 'widget',
        attributes: ['id', 'name', 'userId', 'qdrantCollectionName']
      }]
    });

    if (!content || content.userId !== userId) {
      return null;
    }

    return content;
  }

  /**
   * Delete a content source with full cleanup
   * Removes vectors from Qdrant and GCS files if applicable
   */
  async delete(contentSourceId: string, userId: string): Promise<void> {
    const content = await ContentSource.findByPk(contentSourceId, {
      include: [{
        model: Widget,
        as: 'widget',
        // `channelId` and `slug` are REQUIRED by the resolver: without them it reads a null
        // channelId, misclassifies a channel-bound widget as standalone, and deletes from the
        // stale widget-slug collection — i.e. F-02 all over again.
        //
        // 🔴 KC-3: `knowledgeContextId` joins them — it is the FK fast path, and `channelId` is
        // ALSO what keys collectionNameForWidget's name-authority partition (a standalone widget
        // must keep its STORED name even when its registry row's origin is 'channel').
        attributes: ['id', 'name', 'qdrantCollectionName', 'userId', 'channelId', 'slug', 'knowledgeContextId', 'isDemo']
      }]
    });

    if (!content) {
      throw new Error('Content source not found');
    }

    // Ownership check stays AHEAD of any resolution (T-22-05): the resolver only chooses
    // WHICH collection, never WHETHER the caller may delete.
    if (content.userId !== userId) {
      throw new Error('Content source not found or access denied');
    }

    const widget = (content as any).widget as Widget;

    logger.info(`Deleting content source ${contentSourceId}`);

    // 1. Delete vectors from Qdrant — the resolver's precedence contract owns the target:
    //    channel-bound widget -> the CHANNEL's collection, even when the stored column holds
    //    the stale widget-slug name F-05 wrote (F-02 fix); standalone / adopted-demo widget
    //    -> its STORED collection (D-07). Best-effort: a resolver or Qdrant failure must not
    //    block the DB delete. (collectionNameForWidget emits the context-drift warn itself.)
    try {
      const target = await collectionNameForWidget(widget, 'default');
      await kernelService.deleteVectorsByContentSourceId(target, contentSourceId);
      logger.info(`Deleted vectors for content source ${contentSourceId} from ${target}`);
    } catch (error: any) {
      logger.warn(`Failed to delete vectors for content source ${contentSourceId}:`, error.message);
      // Continue with deletion even if vector cleanup fails
    }

    // 2. Delete GCS file if upload type
    if (content.sourceType === 'upload') {
      const metadata = content.metadata as UploadMetadata;
      if (metadata.gcsPath) {
        try {
          await this.deleteGCSFile(metadata.gcsPath);
          logger.info(`Deleted GCS file for content source ${contentSourceId}`);
        } catch (error: any) {
          logger.warn(`Failed to delete GCS file for content source ${contentSourceId}:`, error.message);
          // Continue with deletion even if file cleanup fails
        }
      }
    }

    // 3. Delete database record
    await content.destroy();

    logger.info(`Content source ${contentSourceId} deleted successfully`);
  }

  /**
   * Retry processing a failed content source
   */
  async retry(contentSourceId: string, userId: string, quoteId?: string): Promise<ContentSource> {
    const content = await ContentSource.findByPk(contentSourceId);

    if (!content) {
      throw new Error('Content source not found');
    }

    if (content.userId !== userId) {
      throw new Error('Content source not found or access denied');
    }

    if (content.processingStatus !== 'failed') {
      throw new Error('Can only retry failed content sources');
    }

    // Issue #34 P3-R13: retrying a YouTube or media source is a new, paid attempt (URLs and
    // documents stay free). Charged before anything changes; a refusal leaves it as it was.
    // (Billing is imported lazily: a static import loads the models into suites that mock the db.)
    const { chargeContentAttempt, contentTarget } = await import('./contentBilling');
    const target = contentTarget(content);
    // Issue #43: a media upload source isn't processed yet: refused before any charge.
    if (target?.kind === 'upload') {
      throw mediaUploadUnavailable();
    }
    const paid = target
      ? await chargeContentAttempt(content.userId, content.widgetId, content.id, target, quoteId, 'failed')
      : null;

    // Reset processing status (a paid attempt's claim already did, inside its debit transaction)
    if (!paid) {
      await content.update({
        processingStatus: 'pending',
        processingProgress: 0,
        processingError: null,
        processingStage: null
      });
    }

    // Re-publish processing job based on source type
    const metadata = content.metadata as ContentMetadata;

    if (content.sourceType === 'youtube') {
      const ytMeta = metadata as YouTubeMetadata;
      // The same job as the first attempt: without video_url the transcriptor dropped retries.
      await this.publishPaidAttempt(content, paid, () => this.publishProcessingJob(this.youtubeJob(content, ytMeta.youtubeVideoId)));
    } else if (content.sourceType === 'upload') {
      const uploadMeta = metadata as UploadMetadata;
      await this.publishPaidAttempt(content, paid, () => this.publishProcessingJob({
        contentSourceId: content.id,
        widgetId: content.widgetId,
        userId: content.userId,
        sourceType: 'upload',
        filePath: uploadMeta.gcsPath,
        format: uploadMeta.format,
        title: content.title,
        originalFilename: uploadMeta.originalFilename,
        fileSize: uploadMeta.fileSize,
        mimeType: uploadMeta.mimeType
      }));
    } else if (content.sourceType === 'url') {
      const urlMeta = metadata as UrlMetadata;
      await this.publishProcessingJob({
        contentSourceId: content.id,
        widgetId: content.widgetId,
        userId: content.userId,
        sourceType: 'url',
        url: urlMeta.url,
        crawlDepth: urlMeta.crawlDepth || 0
      });
    }

    logger.info(`Retried processing for content source ${contentSourceId}`);

    return content;
  }

  /** The transcriptor job for a YouTube content source (first attempt and retries alike). */
  private youtubeJob(content: ContentSource, youtubeVideoId: string) {
    return {
      contentSourceId: content.id,
      widgetId: content.widgetId,
      userId: content.userId,
      sourceType: 'youtube',
      youtubeVideoId,
      // The transcriptor only reads video_url / video.url — without it the job was
      // acked and silently dropped.
      video_url: `https://www.youtube.com/watch?v=${youtubeVideoId}`,
      // Legacy fields for transcriptor compatibility
      video_id: youtubeVideoId,
      content_source_id: content.id,  // For status update routing
      // Echoed back on the completion so it routes to this content source exactly
      correlation: { content_source_id: content.id }
    };
  }

  /**
   * Charge a just-created source when it is paid content (Issue #34 P3-R13). If it can't be paid
   * (no or stale quote, short balance, unknown length) the row is removed and the error rethrown:
   * nothing was created and nothing charged.
   */
  private async payForNewContent(content: ContentSource, quoteId: string | undefined): Promise<string | null> {
    const { chargeContentAttempt, contentTarget } = await import('./contentBilling');
    const target = contentTarget(content);
    if (!target) return null;
    try {
      return await chargeContentAttempt(content.userId, content.widgetId, content.id, target, quoteId, 'pending');
    } catch (error) {
      await content.destroy().catch(() => undefined);
      throw error;
    }
  }

  /** Publish a paid attempt; if publishing fails, refund it once and mark the source failed. */
  private async publishPaidAttempt(content: ContentSource, paid: string | null, publish: () => Promise<void>): Promise<void> {
    try {
      await publish();
    } catch (error) {
      if (paid) {
        await content.update({ processingStatus: 'failed', processingError: 'Could not be queued for processing' }).catch(() => undefined);
        const { refundContentAttempt } = await import('./contentBilling');
        await refundContentAttempt(content.id, 'could not be queued for processing', paid);
      }
      throw error;
    }
  }

  /**
   * Validate that the user has access to the widget
   * Supports both widget-centric (direct userId) and channel-based (via channel.userId) ownership
   */
  private async validateWidgetAccess(widgetId: string, userId: string): Promise<Widget> {
    const widget = await Widget.findByPk(widgetId, {
      include: [{
        model: Channel,
        as: 'channel',
        attributes: ['id', 'userId']
      }]
    });

    if (!widget) {
      throw new Error('Widget not found');
    }

    // Check direct ownership (widget-centric mode)
    if (widget.userId === userId) {
      return widget;
    }

    // Check channel-based ownership (legacy mode)
    const channel = (widget as any).channel;
    if (channel && channel.userId === userId) {
      return widget;
    }

    throw new Error('Widget not found or access denied');
  }

  /**
   * Ensure the widget's kernel is initialized (lazy initialization)
   * Handles both widget-centric (direct userId) and channel-based (via channel.userId) ownership
   */
  private async ensureKernelInitialized(widget: Widget): Promise<void> {
    if (widget.kernelStatus === 'pending' || widget.kernelStatus === 'failed') {
      logger.info(`Initializing kernel for widget ${widget.id} (lazy initialization)`);

      // For channel-based widgets, userId is null - get it from the channel
      if (!widget.userId) {
        const channel = (widget as any).channel;
        if (channel && channel.userId) {
          // Temporarily set userId for kernel initialization
          widget.userId = channel.userId;
          logger.debug(`Using channel userId ${channel.userId} for widget ${widget.id} kernel initialization`);
        } else {
          throw new Error('Cannot initialize kernel: widget has no userId and no channel association');
        }
      }

      await widgetService.initializeWidgetKernel(widget);
    }
  }

  /**
   * Publish a processing job to Pub/Sub
   * Routes to the appropriate topic based on source type:
   * - YouTube videos → video-processing-requests (handled by YouTube transcriptor)
   * - URLs → url-processing-requests (handled by URL content processor)
   * - Documents → upload-processing-requests (handled by document processor)
   */
  private async publishProcessingJob(jobData: any): Promise<void> {
    try {
      // Route content to appropriate topic based on source type
      let topicName: string;
      if (jobData.sourceType === 'youtube') {
        topicName = process.env.GCP_PUBSUB_TOPIC || 'video-processing-requests';
      } else if (jobData.sourceType === 'url') {
        topicName = process.env.URL_PROCESSING_TOPIC || 'url-processing-requests';
      } else {
        topicName = process.env.UPLOAD_PROCESSING_TOPIC || 'upload-processing-requests';
      }

      const topic = this.pubSubClient.topic(topicName);

      // Set the message type based on source type
      // URL processor expects type: 'url', document processor checks for contentSourceId && widgetId
      const messageType = jobData.sourceType === 'url' ? 'url' : 'widget_content';

      const messageData = {
        type: messageType,
        ...jobData,
        timestamp: new Date().toISOString()
      };

      const messageBuffer = Buffer.from(JSON.stringify(messageData));
      await topic.publishMessage({ data: messageBuffer });

      logger.debug(`Published processing job for content source ${jobData.contentSourceId} to topic ${topicName}`);
    } catch (error: any) {
      logger.error(`Failed to publish processing job:`, error);
      throw error;
    }
  }

  /**
   * Normalize a URL for consistent storage and comparison
   */
  private normalizeUrl(url: string): string {
    try {
      const parsed = new URL(url);
      // Lowercase the hostname
      parsed.hostname = parsed.hostname.toLowerCase();
      // Remove trailing slash from pathname (except for root)
      if (parsed.pathname !== '/' && parsed.pathname.endsWith('/')) {
        parsed.pathname = parsed.pathname.slice(0, -1);
      }
      // Remove default ports
      if ((parsed.protocol === 'https:' && parsed.port === '443') ||
          (parsed.protocol === 'http:' && parsed.port === '80')) {
        parsed.port = '';
      }
      return parsed.toString();
    } catch {
      // If URL parsing fails, return as-is
      return url;
    }
  }

  /**
   * Delete a file from GCS
   */
  private async deleteGCSFile(gcsPath: string): Promise<void> {
    try {
      const bucketName = process.env.GCS_UPLOAD_BUCKET || 'rag-widget-uploads';
      const bucket = this.storage.bucket(bucketName);

      // Extract file path from full GCS path if necessary
      let filePath = gcsPath;
      if (gcsPath.startsWith('gs://')) {
        const parts = gcsPath.replace('gs://', '').split('/');
        parts.shift(); // Remove bucket name
        filePath = parts.join('/');
      }

      await bucket.file(filePath).delete();
      logger.debug(`Deleted GCS file: ${filePath}`);
    } catch (error: any) {
      logger.error(`Failed to delete GCS file ${gcsPath}:`, error);
      throw error;
    }
  }
}

export const contentSourceService = new ContentSourceService();
