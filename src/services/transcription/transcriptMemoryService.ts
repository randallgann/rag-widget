import { PubSub, Subscription, Message } from '@google-cloud/pubsub';
import { Op } from 'sequelize';
import { Storage } from '@google-cloud/storage';
import { EventEmitter } from 'events';
import { logger } from '../../config/logger';
import Video from '../../db/models/Video';
import Channel from '../../db/models/Channel';
import Upload from '../../db/models/Upload';
import Folder from '../../db/models/Folder';
import Widget from '../../db/models/Widget';
import ContentSource from '../../db/models/ContentSource';
import sequelize from '../../config/db';
import { config } from '../../config/environment';

/**
 * Interface for video processing completion messages
 */
interface VideoCompletionMessage {
  message_id: string;
  type?: 'video';  // Optional, defaults to video for backward compatibility
  video_id: string; // DB UUID (primary, post-Option-A) or YouTube video ID (legacy fallback)
  video_url: string;
  status: 'completed' | 'failed';
  transcript_location?: string; // GCS path to transcript JSON
  channel_id?: string; // Database channel ID
  user_id?: string; // Database user ID
  video_title?: string;
  error?: string;
  timestamp: string;
}

/**
 * Interface for document processing completion messages
 */
interface DocumentCompletionMessage {
  message_id: string;
  type: 'document';
  upload_id: string;
  video_id: string;  // Same as upload_id for compatibility
  user_id: string;
  channel_id: string;  // folderId
  status: 'completed' | 'failed';
  segments: Array<{
    text: string;
    start_time: number;
    end_time: number;
  }>;
  metadata: {
    documentType: 'pdf' | 'docx' | 'txt';
    filename: string;
    title: string;
    pageCount?: number;
    chunkCount: number;
    totalCharacters: number;
    estimatedTokens: number;
  };
  error?: string;
  timestamp: string;
}

/**
 * Interface for widget-centric content completion messages
 * Used by the new widget-based content processing pipeline
 */
interface WidgetContentCompletionMessage {
  message_id: string;
  type: 'widget_content';
  content_source_id: string;
  widget_id: string;
  user_id: string;
  source_type: 'youtube' | 'upload' | 'url';
  status: 'completed' | 'failed';
  segments: Array<{
    text: string;
    start_time: number;
    end_time: number;
  }>;
  metadata: {
    title: string;
    description?: string;
    chunkCount: number;
    totalCharacters: number;
    [key: string]: any;  // Type-specific metadata
  };
  error?: string;
  timestamp: string;
}

/**
 * Union type for completion messages
 */
type _CompletionMessage = VideoCompletionMessage | DocumentCompletionMessage | WidgetContentCompletionMessage;

/**
 * Interface for transcript JSON structure from GCS
 */
interface TranscriptData {
  video_id: string;
  video_title: string;
  video_url: string;
  segments: Array<{
    text: string;
    start_time: number;
    end_time: number;
  }>;
  processing_info?: {
    total_duration?: number;
    total_segments?: number;
    model_used?: string;
    processed_at?: string;
  };
}

/**
 * Interface for chat-copilot content import request
 */
interface ChatCopilotImportRequest {
  userId: string;
  channelId: string;
  contentId: string;
  contentTitle: string;
  contentUrl: string;
  sourceType: string;
  channelName?: string;  // META-02: human-readable channel/source name (Channel.name, widget.name, or 'Uploads')
  uploadDate?: string;   // META-02: ISO 8601 publication/library-add date (Video.publishedAt ?? Video.createdAt ?? Upload.createdAt)
  segments: Array<{
    text: string;
    startTime: number;
    endTime: number;
  }>;
}

/**
 * Interface for chat-copilot import response
 */
interface ChatCopilotImportResponse {
  importId: string;
  status: string;
  collectionName: string;
  segmentsImported: number;
  error?: string;
}

/**
 * Service for processing completed video transcriptions and importing them into memory
 */
export class TranscriptMemoryService extends EventEmitter {
  private pubSubClient: PubSub;
  private storageClient: Storage;
  private resultsTopic: string;
  private subscription: Subscription;
  private isRunning: boolean = false;
  private chatCopilotBaseUrl: string;

  constructor() {
    super();
    
    // Initialize GCP clients
    this.pubSubClient = new PubSub({
      projectId: config.gcp.projectId,
    });
    
    this.storageClient = new Storage({
      projectId: config.gcp.projectId,
    });
    
    this.resultsTopic = config.gcp.pubsub.videoProcessingResultsTopic;
    this.chatCopilotBaseUrl = config.kernelApi?.baseUrl || 'http://chat-copilot-webapi:3080';
    
    // Use the pre-configured subscription name from environment
    // The transcriptor service publishes to 'video-processing-results-sub'
    const subscriptionName = config.gcp.pubsub.videoProcessingResultsSubscription || 
      process.env.TRANSCRIPTION_RESULTS_SUBSCRIPTION || 
      'video-processing-results-sub';
    
    this.subscription = this.pubSubClient.subscription(subscriptionName);
  }

  /**
   * Start listening for video completion messages
   */
  async start() {
    if (this.isRunning) return;
    
    try {
      logger.info('Starting transcript memory service');
      
      // Ensure subscription exists (it should be created by transcriptor service)
      const [exists] = await this.subscription.exists();
      if (!exists) {
        logger.error(`Subscription ${this.subscription.name} does not exist. It should be created by the transcriptor service.`);
        throw new Error(`Missing subscription: ${this.subscription.name}`);
      }
      
      logger.info(`Using existing subscription: ${this.subscription.name}`);
      
      // Set up message handler
      this.subscription.on('message', this.handleCompletionMessage.bind(this));
      this.subscription.on('error', (error) => {
        logger.error('Transcript memory subscription error:', error);
      });
      
      this.isRunning = true;
      logger.info('Transcript memory service started successfully');
    } catch (error) {
      logger.error('Failed to start transcript memory service:', error);
      throw error;
    }
  }
  
  /**
   * Stop listening for completion messages
   */
  async stop() {
    if (!this.isRunning) return;
    
    try {
      logger.info('Stopping transcript memory service');
      await this.subscription.close();
      this.isRunning = false;
      logger.info('Transcript memory service stopped successfully');
    } catch (error) {
      logger.error('Error stopping transcript memory service:', error);
      throw error;
    }
  }
  
  /**
   * Handle incoming completion messages (video or document)
   */
  private async handleCompletionMessage(message: Message) {
    try {
      const messageStr = Buffer.from(message.data).toString();
      logger.debug(`Raw completion message: ${messageStr}`);

      const data = JSON.parse(messageStr);

      // Route based on message type
      if (data.type === 'widget_content') {
        await this.handleWidgetContentCompletion(data as WidgetContentCompletionMessage, message);
      } else if (data.type === 'document') {
        await this.handleDocumentCompletion(data as DocumentCompletionMessage, message);
      } else {
        // Default to video for backward compatibility
        await this.handleVideoCompletion(data as VideoCompletionMessage, message);
      }
    } catch (error: any) {
      logger.error(`Error processing completion message: ${error.message}`);
      logger.error(`Message data: ${Buffer.from(message.data).toString()}`);
      message.ack(); // Acknowledge to prevent infinite redelivery
    }
  }

  /**
   * Handle video completion messages
   */
  private async handleVideoCompletion(data: VideoCompletionMessage, message: Message) {
    logger.info(`Received video completion message for ${data.video_id}:`, {
      messageId: data.message_id,
      status: data.status,
      transcriptLocation: data.transcript_location
    });

    // Only process successful completions with transcript location
    if (data.status !== 'completed' || !data.transcript_location) {
      logger.info(`Skipping video ${data.video_id} - status: ${data.status}, location: ${data.transcript_location}`);
      message.ack();
      return;
    }

    // Process the transcript
    await this.processTranscript(data);

    message.ack();
  }

  /**
   * Handle document completion messages
   */
  private async handleDocumentCompletion(data: DocumentCompletionMessage, message: Message) {
    logger.info(`Received document completion message for upload ${data.upload_id}:`, {
      messageId: data.message_id,
      status: data.status,
      documentType: data.metadata?.documentType,
      chunkCount: data.metadata?.chunkCount
    });

    // Handle failed documents
    if (data.status !== 'completed') {
      logger.error(`Document processing failed for upload ${data.upload_id}: ${data.error}`);
      message.ack();
      return;
    }

    // Validate required fields
    if (!data.segments || data.segments.length === 0) {
      logger.error(`No segments found in document completion for upload ${data.upload_id}`);
      message.ack();
      return;
    }

    await this.processDocument(data);
    message.ack();
  }

  /**
   * Handle widget content completion messages (new widget-centric pipeline)
   * This is the new unified content processing path for widget-based content
   */
  private async handleWidgetContentCompletion(data: WidgetContentCompletionMessage, message: Message) {
    logger.info(`Received widget content completion for ${data.content_source_id}:`, {
      messageId: data.message_id,
      widgetId: data.widget_id,
      sourceType: data.source_type,
      status: data.status,
      chunkCount: data.metadata?.chunkCount
    });

    // Handle failed content
    if (data.status !== 'completed') {
      logger.error(`Widget content processing failed for ${data.content_source_id}: ${data.error}`);
      await this.updateContentSourceStatus(
        data.content_source_id,
        'failed',
        0,
        'failed',
        data.error
      );
      message.ack();
      return;
    }

    // Validate required fields
    if (!data.segments || data.segments.length === 0) {
      logger.error(`No segments found in widget content completion for ${data.content_source_id}`);
      await this.updateContentSourceStatus(
        data.content_source_id,
        'failed',
        0,
        'failed',
        'No content segments found'
      );
      message.ack();
      return;
    }

    await this.processWidgetContent(data);
    message.ack();
  }

  /**
   * Process widget content by importing to chat-copilot
   *
   * For channel-based widgets (widget.channelId is set):
   *   - Uses the channel's folder slug as the contextId for Qdrant collection naming
   *   - Uses the channel's userId for the Qdrant collection
   *   - This ensures the content is stored in the same collection the channel chat uses
   *
   * For standalone widgets (widget.userId is set directly):
   *   - Uses the widget's slug or id as the contextId
   *   - Uses the message's user_id for the Qdrant collection
   */
  private async processWidgetContent(completionData: WidgetContentCompletionMessage) {
    const { content_source_id, widget_id, user_id, segments, metadata, message_id, source_type } = completionData;

    try {
      logger.info(`Processing widget content for ${content_source_id} (${source_type})`);

      // Get the widget for context
      const widget = await Widget.findByPk(widget_id);
      if (!widget) {
        logger.error(`Widget not found for content ${content_source_id}`);
        await this.updateContentSourceStatus(content_source_id, 'failed', 0, 'failed', 'Widget not found');
        return;
      }

      // Update content source status to indicate memory import is starting
      await this.updateContentSourceStatus(content_source_id, 'processing', 90, 'memory_import');

      // Determine the collection identifier and effective user ID based on widget ownership model
      // For channel-based widgets, we need to use the channel's folder slug and userId
      // to ensure content is stored in the same Qdrant collection the channel chat uses
      let collectionIdentifier: string;
      let effectiveUserId: string = user_id;
      let channel: Channel | null = null;  // META-02: hoisted for channelName enrichment

      if (widget.channelId) {
        // Channel-based widget: look up channel and folder
        channel = await Channel.findByPk(widget.channelId);
        if (!channel) {
          throw new Error(`Channel not found for widget ${widget_id}: ${widget.channelId}`);
        }

        // Use channel's userId for Qdrant collection naming
        effectiveUserId = channel.userId;

        // Use folder slug if available, otherwise fall back to channel ID
        if (channel.folderId) {
          const folder = await Folder.findByPk(channel.folderId);
          if (folder && folder.slug) {
            collectionIdentifier = folder.slug;
            logger.info(`[COLLECTION_DEBUG] Using folder slug "${folder.slug}" as contextId for channel-based widget ${widget_id}`);
          } else {
            collectionIdentifier = channel.id;
            logger.info(`[COLLECTION_DEBUG] No folder slug, using channel ID "${channel.id}" as contextId for widget ${widget_id}`);
          }
        } else {
          collectionIdentifier = channel.id;
          logger.info(`[COLLECTION_DEBUG] No folder, using channel ID "${channel.id}" as contextId for widget ${widget_id}`);
        }
      } else {
        // Standalone widget: use widget's slug or id
        collectionIdentifier = widget.slug || widget.id;
        logger.info(`[COLLECTION_DEBUG] Using widget context "${collectionIdentifier}" for standalone widget ${widget_id}`);
      }

      logger.info(`[COLLECTION_DEBUG] Final context: userId=${effectiveUserId}, contextId=${collectionIdentifier} (collection: cc-${effectiveUserId}-${collectionIdentifier}-default)`);

      // META-02: fetch ContentSource for uploadDate fallback (D-09)
      const contentSourceRecord = await ContentSource.findByPk(content_source_id);

      // Prepare import request for chat-copilot
      const importRequest: ChatCopilotImportRequest = {
        userId: effectiveUserId,
        channelId: collectionIdentifier,  // contextId for chat-copilot collection naming
        contentId: content_source_id,
        contentTitle: metadata.title,
        contentUrl: `content://${source_type}/${content_source_id}`,
        sourceType: source_type,
        // META-02 enrichment (D-06/D-09): channel name fallback chain, upload date fallback chain
        channelName: channel?.name ?? widget.name,
        uploadDate: (contentSourceRecord?.createdAt ?? new Date()).toISOString(),
        segments: segments.map(segment => ({
          text: segment.text,
          startTime: segment.start_time,
          endTime: segment.end_time
        }))
      };

      logger.info(`Importing ${importRequest.segments.length} segments to chat-copilot for content ${content_source_id}`);

      // Update progress
      await this.updateContentSourceStatus(content_source_id, 'processing', 95, 'generating_embeddings');

      // Import to chat-copilot
      const importResponse = await this.importToChatCopilot(importRequest);

      if (importResponse.status === 'success') {
        // Update content source status to completed
        await this.updateContentSourceStatus(content_source_id, 'completed', 100, 'completed');

        // Update vector count
        await ContentSource.update(
          {
            vectorCount: importResponse.segmentsImported,
            lastProcessedAt: new Date()
          },
          { where: { id: content_source_id } }
        );

        logger.info(`Successfully imported content for ${content_source_id} - ${importResponse.segmentsImported} segments imported to collection ${importResponse.collectionName}`);

        // Update widget Qdrant collection status
        await this.updateWidgetQdrantStatus(widget_id, importResponse.collectionName);

        // Emit success event
        this.emit('widgetContentImported', {
          contentSourceId: content_source_id,
          widgetId: widget_id,
          messageId: message_id,
          sourceType: source_type,
          collectionName: importResponse.collectionName,
          segmentsImported: importResponse.segmentsImported
        });
      } else {
        throw new Error(importResponse.error || 'Unknown import error');
      }

    } catch (error: any) {
      logger.error(`Error processing widget content for ${content_source_id}:`, error);

      // Update status to failed
      await this.updateContentSourceStatus(content_source_id, 'failed', 90, 'memory_import', error.message);

      // Emit error event
      this.emit('widgetContentImportError', {
        contentSourceId: content_source_id,
        widgetId: widget_id,
        sourceType: source_type,
        messageId: message_id,
        error: error.message
      });
    }
  }

  /**
   * Update content source status in database (for widget-centric pipeline)
   */
  private async updateContentSourceStatus(
    contentSourceId: string,
    status: 'processing' | 'completed' | 'failed',
    progress: number,
    stage?: string,
    error?: string
  ) {
    try {
      const updateData: Record<string, any> = {
        processingStatus: status,
        processingProgress: progress,
        processingLastUpdated: new Date()
      };

      if (stage !== undefined) {
        updateData.processingStage = stage;
      }
      if (error !== undefined) {
        updateData.processingError = error;
      }
      if (status === 'processing' && stage === 'memory_import') {
        // First time entering processing stage
        const contentSource = await ContentSource.findByPk(contentSourceId);
        if (contentSource && !contentSource.processingStartedAt) {
          updateData.processingStartedAt = new Date();
        }
      }
      if (status === 'completed') {
        updateData.processingCompletedAt = new Date();
      }

      await ContentSource.update(updateData, {
        where: { id: contentSourceId }
      });

      logger.debug(`Updated content source ${contentSourceId} status: ${status} (${progress}%) - ${stage}`);

      // Get content source to emit proper event with widgetId
      const contentSource = await ContentSource.findByPk(contentSourceId);

      // Emit status update event for WebSocket broadcasting
      this.emit('contentSourceStatusUpdate', {
        contentSourceId: contentSourceId,
        widgetId: contentSource?.widgetId,
        processingStatus: status,
        processingProgress: progress,
        processingStage: stage || null,
        processingError: error || null,
        processingLastUpdated: new Date()
      });

    } catch (updateError: any) {
      logger.error(`Error updating content source status: ${updateError.message}`);
    }
  }

  /**
   * Process a completed transcript by downloading from GCS and importing to chat-copilot
   */
  private async processTranscript(completionData: VideoCompletionMessage) {
    try {
      const { video_id, transcript_location, message_id } = completionData;
      
      logger.info(`Processing transcript for video ${video_id} from ${transcript_location}`);
      
      // UUID-first routing (Option A, D-07/D-08): when video_id is a DB UUID, look up
      // the exact owning row via findByPk before falling back to the legacy YouTube-ID
      // path. This prevents cross-tenant mis-attribution where findVideoByYouTubeId
      // could return an arbitrary tenant's row for a shared YouTube video ID.
      const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(video_id);

      let video: Video | null = null;

      if (isUUID) {
        video = await Video.findByPk(video_id);
        if (video) {
          logger.info(`Found video by database ID: ${video_id}`);
        }
      }

      // Legacy fallback: pre-deploy queued messages still carry YouTube ID
      if (!video) {
        video = await this.findVideoByYouTubeId(video_id);
      }

      if (!video) {
        // GAP-01 fallback: no `videos` row exists for this video_id. This is the
        // shape produced by channel-less is_demo widgets (DEMO-01 seeded sample
        // channels and DEMO-03 paste-URL adopted widgets), which back their content
        // with a `content_sources` row carrying metadata.youtubeVideoId rather than a
        // `videos` row. Route those transcripts into the existing widget-content import
        // path instead of silently dropping them.
        logger.info(`No videos row for ${video_id}; attempting content_source widget-content fallback`);
        await this.tryImportAsWidgetContent(completionData);
        return;
      }
      
      // Update video status to indicate memory import is starting
      await this.updateVideoStatus(video.id, 'processing', 90, 'memory_import');
      
      // Download transcript from GCS
      const transcriptData = await this.downloadTranscriptFromGCS(transcript_location!);
      if (!transcriptData) {
        await this.updateVideoStatus(video.id, 'failed', 90, 'memory_import', 'Failed to download transcript from GCS');
        return;
      }
      
      // Get channel information
      const channel = await Channel.findByPk(video.channelId);
      if (!channel) {
        logger.error(`Channel not found for video ${video_id}`);
        await this.updateVideoStatus(video.id, 'failed', 90, 'memory_import', 'Channel not found');
        return;
      }

      // Determine the collection identifier for Qdrant naming
      // Use folder slug if available, otherwise fallback to channel ID
      let collectionIdentifier = video.channelId;
      logger.info(`[COLLECTION_DEBUG] Channel ${channel.id} has folderId: ${channel.folderId || 'NULL'}`);
      if (channel.folderId) {
        const folder = await Folder.findByPk(channel.folderId);
        logger.info(`[COLLECTION_DEBUG] Folder lookup result: ${folder ? `found (slug: ${folder.slug || 'NULL'})` : 'NOT FOUND'}`);
        if (folder && folder.slug) {
          collectionIdentifier = folder.slug;
          logger.info(`[COLLECTION_DEBUG] Using folder slug "${folder.slug}" for video ${video_id}`);
        } else {
          logger.info(`[COLLECTION_DEBUG] No folder slug available, using channel ID: ${video.channelId}`);
        }
      } else {
        logger.info(`[COLLECTION_DEBUG] No folderId on channel, using channel ID: ${video.channelId}`);
      }
      logger.info(`[COLLECTION_DEBUG] Final collectionIdentifier: ${collectionIdentifier}`);

      // Prepare import request for chat-copilot
      // Note: channelId is used by chat-copilot to construct the Qdrant collection name
      // We pass the folder slug (if available) instead of the channel ID for user-friendly naming
      const importRequest: ChatCopilotImportRequest = {
        userId: channel.userId,
        channelId: collectionIdentifier,
        contentId: video_id,
        contentTitle: transcriptData.video_title || video.title,
        contentUrl: transcriptData.video_url || completionData.video_url,
        sourceType: 'youtube',
        // META-02 enrichment (D-06/D-09): channel name is human-readable, never the UUID contextId
        channelName: channel.name,
        uploadDate: (video.publishedAt ?? video.createdAt).toISOString(),
        segments: transcriptData.segments.map(segment => ({
          text: segment.text,
          startTime: segment.start_time,
          endTime: segment.end_time
        }))
      };

      logger.info(`Importing ${importRequest.segments.length} transcript segments to chat-copilot for video ${video_id}`);
      
      // Update progress
      await this.updateVideoStatus(video.id, 'processing', 95, 'generating_embeddings');
      
      // Import to chat-copilot
      const importResponse = await this.importToChatCopilot(importRequest);
      
      if (importResponse.status === 'success') {
        // Update video status to completed
        await this.updateVideoStatus(video.id, 'completed', 100, 'completed');
        
        logger.info(`Successfully imported transcript for video ${video_id} - ${importResponse.segmentsImported} segments imported to collection ${importResponse.collectionName}`);

        // Update widget Qdrant collection status via channel
        if (channel) {
          const videoWidget = await Widget.findOne({ where: { channelId: channel.id } });
          if (videoWidget) {
            await this.updateWidgetQdrantStatus(videoWidget.id, importResponse.collectionName);
          }
        }

        // Emit success event
        this.emit('transcriptImported', {
          videoId: video_id,
          databaseId: video.id,
          messageId: message_id,
          collectionName: importResponse.collectionName,
          segmentsImported: importResponse.segmentsImported
        });
      } else {
        throw new Error(importResponse.error || 'Unknown import error');
      }
      
    } catch (error: any) {
      logger.error(`Error processing transcript for video ${completionData.video_id}:`, error);
      
      // Try to find video to update status
      try {
        const video = await this.findVideoByYouTubeId(completionData.video_id);
        if (video) {
          await this.updateVideoStatus(video.id, 'failed', 90, 'memory_import', error.message);
        }
      } catch (updateError) {
        logger.error('Failed to update video status after error:', updateError);
      }
      
      // Emit error event
      this.emit('transcriptImportError', {
        videoId: completionData.video_id,
        messageId: completionData.message_id,
        error: error.message
      });
    }
  }

  /**
   * GAP-01 fallback: route a completed transcript for a channel-less,
   * content_source-backed (is_demo / standalone) widget into the existing
   * widget-content import path.
   *
   * Fires only when `findVideoByYouTubeId` returns null (no `videos` row). It looks
   * up the owning `content_sources` row by `metadata.youtubeVideoId`, confirms the
   * owning widget is channel-less (channelId == null), downloads the transcript, and
   * builds a WidgetContentCompletionMessage that is delegated to `processWidgetContent`.
   * `processWidgetContent` already creates the per-widget Qdrant collection, sets
   * ContentSource.vectorCount, and calls updateWidgetQdrantStatus.
   *
   * Backward compatible: the videos-table path runs first and is unchanged, so real
   * video+channel widgets never reach this fallback. The channelId null-guard prevents
   * double-importing into a real channel widget's collection.
   */
  private async tryImportAsWidgetContent(completionData: VideoCompletionMessage) {
    const { video_id, transcript_location, message_id, timestamp } = completionData;

    try {
      // CR-01 guard: reject an empty/falsy video_id. Demo content_sources persist
      // `metadata.youtubeVideoId` as `extractYouTubeVideoId(...) || ''`, so an empty
      // video_id would JSONB-match every extraction-failed demo row and bind this
      // transcript to the wrong widget (importing wrong content into its collection).
      if (!video_id) {
        logger.warn('content_source widget-content fallback skipped: empty video_id');
        return;
      }

      // 1. Find the owning content_source by metadata.youtubeVideoId (the key demo
      //    rows actually carry). Restrict to youtube sourceType and take the latest.
      const contentSource = await ContentSource.findOne({
        where: {
          sourceType: 'youtube',
          [Op.and]: [
            // JSONB path match on metadata.youtubeVideoId. sequelize.json() emits the
            // postgres #>> text-extraction operator, so this is a plain string equality.
            sequelize.where(
              sequelize.json("metadata.youtubeVideoId") as any,
              video_id
            ),
          ],
        } as any,
        order: [['createdAt', 'DESC']],
      });

      if (!contentSource) {
        // Genuinely-unknown video (no videos row AND no matching content_source).
        logger.info(`No content_source found for YouTube ID ${video_id}; nothing to import`);
        return;
      }

      // 2. Load the owning widget. Only the channel-less (demo/standalone) shape
      //    should take this fallback — a channel-backed widget should have matched
      //    the videos-table path and must not be double-imported.
      const widget = await Widget.findByPk(contentSource.widgetId);
      if (!widget) {
        logger.warn(`content_source ${contentSource.id} references missing widget ${contentSource.widgetId}; skipping fallback import`);
        await this.updateContentSourceStatus(contentSource.id, 'failed', 90, 'memory_import', 'Owning widget not found');
        return;
      }

      if (widget.channelId != null) {
        logger.warn(`content_source ${contentSource.id} belongs to channel-backed widget ${widget.id}; skipping content_source fallback to avoid double-import`);
        return;
      }

      // 3. Download the transcript from GCS.
      if (!transcript_location) {
        logger.warn(`No transcript_location for ${video_id}; cannot import content_source fallback`);
        await this.updateContentSourceStatus(contentSource.id, 'failed', 90, 'memory_import', 'Missing transcript location');
        return;
      }

      const transcriptData = await this.downloadTranscriptFromGCS(transcript_location);
      if (!transcriptData || !transcriptData.segments || transcriptData.segments.length === 0) {
        logger.warn(`Empty/failed transcript download for ${video_id}; marking content_source ${contentSource.id} failed`);
        await this.updateContentSourceStatus(contentSource.id, 'failed', 90, 'memory_import', 'Failed to download transcript or no segments');
        return;
      }

      // 4. Build a WidgetContentCompletionMessage from the transcript segments and
      //    delegate to the EXISTING widget-content import path.
      const segments = transcriptData.segments;
      const totalCharacters = segments.reduce((sum, seg) => sum + (seg.text?.length || 0), 0);

      const widgetContentMessage: WidgetContentCompletionMessage = {
        message_id,
        type: 'widget_content',
        content_source_id: contentSource.id,
        widget_id: widget.id,
        user_id: contentSource.userId,
        source_type: 'youtube',
        status: 'completed',
        segments,
        metadata: {
          title: transcriptData.video_title || contentSource.title,
          chunkCount: segments.length,
          totalCharacters,
        },
        timestamp,
      };

      await this.processWidgetContent(widgetContentMessage);

      // 5. Re-read the content source to report the true outcome. processWidgetContent
      //    swallows its own errors, so a non-positive vectorCount means the import did
      //    NOT succeed — log that as a warning rather than a success-shaped info line.
      const refreshed = await ContentSource.findByPk(contentSource.id);
      const importedVectors = refreshed?.vectorCount ?? 0;
      if (importedVectors > 0) {
        logger.info(`Imported demo transcript via content_source fallback: widget=${widget.id} vectors=${importedVectors}`);
      } else {
        logger.warn(`content_source widget-content fallback completed with no vectors imported: widget=${widget.id} contentSource=${contentSource.id} (processWidgetContent likely failed)`);
      }
    } catch (error: any) {
      logger.error(`Error in content_source widget-content fallback for ${video_id}: ${error.message}`);
    }
  }

  /**
   * Process a completed document by importing segments to chat-copilot
   */
  private async processDocument(completionData: DocumentCompletionMessage) {
    const { upload_id, user_id, channel_id, segments, metadata, message_id } = completionData;

    try {
      logger.info(`Processing document for upload ${upload_id} (${metadata.documentType})`);

      // Find the upload in database
      const upload = await Upload.findByPk(upload_id);
      if (!upload) {
        logger.error(`Upload not found in database for ID: ${upload_id}`);
        return;
      }

      // Update upload status to indicate memory import is starting
      await this.updateUploadStatus(upload_id, 'processing', 90, 'memory_import');

      // Determine the collection identifier for Qdrant naming
      // channel_id in document messages is actually the folderId
      // Use folder slug if available, otherwise fallback to 'default'
      let collectionIdentifier = 'default';
      logger.info(`[COLLECTION_DEBUG] Document ${upload_id} has channel_id (folderId): ${channel_id || 'NULL'}`);

      // Only look up folder if channel_id is a valid UUID (not null, not 'default')
      const isValidUuid = channel_id && channel_id !== 'default' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(channel_id);

      if (isValidUuid) {
        const folder = await Folder.findByPk(channel_id);
        logger.info(`[COLLECTION_DEBUG] Folder lookup result: ${folder ? `found (slug: ${folder.slug || 'NULL'})` : 'NOT FOUND'}`);
        if (folder && folder.slug) {
          collectionIdentifier = folder.slug;
          logger.info(`[COLLECTION_DEBUG] Using folder slug "${folder.slug}" for document ${upload_id}`);
        } else {
          logger.info(`[COLLECTION_DEBUG] No folder slug available, using 'default'`);
        }
      } else {
        logger.info(`[COLLECTION_DEBUG] No valid folderId, using 'default'`);
      }
      logger.info(`[COLLECTION_DEBUG] Final collectionIdentifier: ${collectionIdentifier}`);

      // Prepare import request for chat-copilot
      // Note: channelId is used by chat-copilot to construct the Qdrant collection name
      // We pass the folder slug (if available) for user-friendly naming
      const importRequest: ChatCopilotImportRequest = {
        userId: user_id,
        channelId: collectionIdentifier,
        contentId: upload_id,
        contentTitle: metadata.title || upload.title,
        contentUrl: `document://${upload_id}/${metadata.filename}`,
        sourceType: 'upload',
        // META-02 enrichment (D-09): documents have no publishedAt — use fixed fallback name and createdAt
        channelName: 'Uploads',
        uploadDate: upload.createdAt.toISOString(),
        segments: segments.map(segment => ({
          text: segment.text,
          startTime: segment.start_time,
          endTime: segment.end_time
        }))
      };

      logger.info(`Importing ${importRequest.segments.length} document segments to chat-copilot for upload ${upload_id}`);

      // Update progress
      await this.updateUploadStatus(upload_id, 'processing', 95, 'generating_embeddings');

      // Import to chat-copilot
      const importResponse = await this.importToChatCopilot(importRequest);

      if (importResponse.status === 'success') {
        // Update upload status to completed
        await this.updateUploadStatus(upload_id, 'completed', 100, 'completed');

        logger.info(`Successfully imported document for upload ${upload_id} - ${importResponse.segmentsImported} segments imported to collection ${importResponse.collectionName}`);

        // Update widget Qdrant collection status via folder → channel → widget
        if (isValidUuid) {
          const channels = await Channel.findAll({ where: { folderId: channel_id } });
          for (const ch of channels) {
            const docWidget = await Widget.findOne({ where: { channelId: ch.id } });
            if (docWidget) {
              await this.updateWidgetQdrantStatus(docWidget.id, importResponse.collectionName);
            }
          }
        }

        // Emit success event
        this.emit('documentImported', {
          uploadId: upload_id,
          messageId: message_id,
          documentType: metadata.documentType,
          collectionName: importResponse.collectionName,
          segmentsImported: importResponse.segmentsImported
        });
      } else {
        throw new Error(importResponse.error || 'Unknown import error');
      }

    } catch (error: any) {
      logger.error(`Error processing document for upload ${upload_id}:`, error);

      // Update status to failed
      try {
        await this.updateUploadStatus(upload_id, 'failed', 90, 'memory_import', error.message);
      } catch (updateError) {
        logger.error('Failed to update upload status after error:', updateError);
      }

      // Emit error event
      this.emit('documentImportError', {
        uploadId: upload_id,
        messageId: message_id,
        error: error.message
      });
    }
  }

  /**
   * Update upload status in database
   */
  private async updateUploadStatus(
    uploadId: string,
    status: 'processing' | 'completed' | 'failed',
    progress: number,
    stage?: string,
    error?: string
  ) {
    try {
      const updateData: Record<string, any> = {
        processingStatus: status,
        processingProgress: progress,
        processingLastUpdated: new Date()
      };

      if (stage !== undefined) {
        updateData.processingStage = stage;
      }
      if (error !== undefined) {
        updateData.processingError = error;
      }
      if (status === 'completed') {
        updateData.processingCompletedAt = new Date();
      }

      await Upload.update(updateData, {
        where: { id: uploadId }
      });

      logger.debug(`Updated upload ${uploadId} status: ${status} (${progress}%) - ${stage}`);

      // Emit status update event for WebSocket broadcasting
      this.emit('uploadStatusUpdate', {
        uploadId: uploadId,
        processingStatus: status,
        processingProgress: progress,
        processingStage: stage || null,
        processingError: error || null,
        processingLastUpdated: new Date()
      });

    } catch (updateError: any) {
      logger.error(`Error updating upload status: ${updateError.message}`);
    }
  }

  /**
   * Download transcript JSON from GCS
   */
  private async downloadTranscriptFromGCS(gcsPath: string): Promise<TranscriptData | null> {
    try {
      // Parse GCS path: gs://bucket/path/to/file.json
      const pathMatch = gcsPath.match(/^gs:\/\/([^/]+)\/(.+)$/);
      if (!pathMatch) {
        throw new Error(`Invalid GCS path format: ${gcsPath}`);
      }
      
      const [, bucketName, filePath] = pathMatch;
      
      logger.debug(`Downloading transcript from bucket: ${bucketName}, path: ${filePath}`);
      
      const bucket = this.storageClient.bucket(bucketName);
      const file = bucket.file(filePath);
      
      // Check if file exists
      const [exists] = await file.exists();
      if (!exists) {
        throw new Error(`Transcript file not found: ${gcsPath}`);
      }
      
      // Download file content
      const [content] = await file.download();
      const rawData = JSON.parse(content.toString());
      
      // Handle different transcript formats
      let transcriptData: TranscriptData;
      
      if (Array.isArray(rawData)) {
        // Handle array format from transcription service
        // Convert to expected format
        const videoMetadata = rawData[0]?.metadata || {};
        transcriptData = {
          video_id: videoMetadata.video_id || '',
          video_title: videoMetadata.title || '',
          video_url: videoMetadata.video_url || '',
          segments: rawData.map((item, index) => ({
            text: item.text || '',
            start_time: item.metadata?.timestamp_start || (index * 30),
            end_time: item.metadata?.timestamp_end || ((index + 1) * 30)
          }))
        };
      } else if (rawData.segments) {
        // Already in expected format
        transcriptData = rawData as TranscriptData;
      } else {
        // Unknown format
        throw new Error('Unknown transcript format');
      }
      
      logger.debug(`Downloaded transcript with ${transcriptData.segments?.length || 0} segments`);
      
      return transcriptData;
    } catch (error: any) {
      logger.error(`Error downloading transcript from GCS: ${error.message}`);
      return null;
    }
  }
  
  /**
   * Update widget's Qdrant collection status after successful import.
   * Best-effort: logs errors but does not throw (import already succeeded).
   */
  private async updateWidgetQdrantStatus(widgetId: string, collectionName: string) {
    try {
      const widget = await Widget.findByPk(widgetId);
      if (!widget) {
        logger.warn(`Cannot update Qdrant status: widget ${widgetId} not found`);
        return;
      }

      const updateData: Record<string, any> = {
        qdrantCollectionStatus: 'created',
        qdrantCollectionName: collectionName,
        qdrantCollectionLastUpdated: new Date(),
        qdrantCollectionError: null,
      };

      // Only set createdAt on first creation
      if (!widget.qdrantCollectionCreatedAt) {
        updateData.qdrantCollectionCreatedAt = new Date();
      }

      // Kernel readiness (GAP-01): once content has been imported into the collection,
      // a still-`pending` widget (e.g. a channel-less demo widget) is now chat-ready.
      // Promote it to 'created' so the chat path treats it as usable.
      if (widget.kernelStatus === 'pending') {
        updateData.kernelStatus = 'created';
        if (!widget.kernelCreatedAt) {
          updateData.kernelCreatedAt = new Date();
        }
        updateData.kernelLastUpdated = new Date();
      }

      await widget.update(updateData);
      logger.info(`Updated widget ${widgetId} Qdrant status to 'created' (collection: ${collectionName})`);
    } catch (error: any) {
      logger.error(`Error updating Qdrant status for widget ${widgetId}:`, error);
    }
  }

  /**
   * Import content to chat-copilot memory
   */
  private async importToChatCopilot(request: ChatCopilotImportRequest): Promise<ChatCopilotImportResponse> {
    try {
      const url = `${this.chatCopilotBaseUrl}/api/memory/import-content`;
      
      logger.debug(`Calling chat-copilot import API: ${url}`);
      
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(request),
      });
      
      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Chat-copilot API error: ${response.status} ${response.statusText} - ${errorText}`);
      }
      
      const result: ChatCopilotImportResponse = await response.json();
      
      logger.debug(`Chat-copilot import response:`, result);
      
      return result;
    } catch (error: any) {
      logger.error(`Error calling chat-copilot import API: ${error.message}`);
      throw error;
    }
  }
  
  /**
   * Find video by YouTube ID
   */
  private async findVideoByYouTubeId(youtubeId: string): Promise<Video | null> {
    try {
      return await Video.findOne({ 
        where: { youtubeId },
        include: [{ model: Channel, as: 'channel' }]
      });
    } catch (error: any) {
      logger.error(`Error finding video by YouTube ID ${youtubeId}: ${error.message}`);
      return null;
    }
  }
  
  /**
   * Update video status in database
   */
  private async updateVideoStatus(
    databaseId: string,
    status: 'processing' | 'completed' | 'failed',
    progress: number,
    stage?: string,
    error?: string
  ) {
    try {
      await Video.update({
        processingStatus: status,
        processingProgress: progress,
        processingStage: stage || null,
        processingError: error || null,
        processingLastUpdated: new Date()
      }, {
        where: { id: databaseId }
      });

      logger.debug(`Updated video ${databaseId} status: ${status} (${progress}%) - ${stage}`);

      // Fetch the video to get the youtubeId for the WebSocket event
      // This ensures the frontend can match the update to tracked videos
      let youtubeId: string | undefined;
      try {
        const video = await Video.findByPk(databaseId);
        if (video) {
          youtubeId = video.youtubeId;
        }
      } catch (fetchError: any) {
        logger.warn(`Could not fetch video ${databaseId} for youtubeId: ${fetchError.message}`);
      }

      // Emit status update event for WebSocket broadcasting
      // Use youtubeId as videoId to match how videos are registered in the frontend
      // This matches the format used by videoProcStatusSubscriber
      this.emit('statusUpdate', {
        videoId: youtubeId,      // YouTube ID as primary lookup key
        databaseId: databaseId,  // Database UUID
        youtubeId: youtubeId,    // YouTube ID (redundant but explicit)
        processingStatus: status,
        processingProgress: progress,
        processingStage: stage || null,
        processingError: error || null,
        processingLastUpdated: new Date()
      });

    } catch (updateError: any) {
      logger.error(`Error updating video status: ${updateError.message}`);
    }
  }
}

// Export singleton instance
export const transcriptMemoryService = new TranscriptMemoryService();