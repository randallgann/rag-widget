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
import {
  resolveForWidget,
  resolveForChannel,
  refForFolder,
  refForDocumentDefault,
  collectionNameForWidget,
} from '../context/knowledgeContextResolver';
import { parseTranscriptObject } from './transcriptFormat';
import { attemptWhere, COMPLETABLE_STATUSES, IN_FLIGHT_STATUSES, isFromEarlierAttempt, messageTime } from '../billing/attemptGuard';

/**
 * Interface for video processing completion messages
 */
/**
 * Publisher-supplied routing context, echoed back unchanged by the transcriptor.
 * When present it is authoritative: completions route by these exact ids, never by
 * a YouTube-ID lookup (the same YouTube video can exist in many tenants' channels).
 */
interface CompletionCorrelation {
  video_id?: string;
  job_id?: string;
  cache_id?: string;
  content_source_id?: string;
}

export interface VideoCompletionMessage {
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
  correlation?: CompletionCorrelation;
  // T2 (transcriptor P1): present only from a P1+ worker, each only when known.
  transcript_source?: 'captions' | 'whisper';
  language?: string;
  duration_seconds?: number;
  title?: string;
  channel_title?: string;
}

/**
 * Context for importTranscriptForVideo. `completion` is the worker's completion message
 * when the transcript came from one; `fromCache` is set by the cache-import path (T2-P3),
 * which must not re-record the cache entry it was served from.
 */
export interface TranscriptImportContext {
  completion?: VideoCompletionMessage;
  videoUrl?: string;
  messageId?: string;
  fromCache?: boolean;
}

/** Issue #34 R22: the attempt time of an import: its completion's, or now for a cache import (in-process, this job). */
function importAttemptTime(ctx: TranscriptImportContext): string | undefined {
  return ctx.completion?.timestamp ?? (ctx.fromCache ? new Date().toISOString() : undefined);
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
export interface TranscriptData {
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
 * Returns the single row when a YouTube-ID match is unambiguous: exactly one row, or
 * exactly one row in an in-flight state. Returns null (and logs) when ambiguous.
 */
function pickUnambiguous<T>(rows: T[], isInFlight: (row: T) => boolean, label: string): T | null {
  if (rows.length === 1) return rows[0];
  const inFlight = rows.filter(isInFlight);
  if (inFlight.length === 1) return inFlight[0];
  if (rows.length > 1) {
    logger.warn(`Ambiguous YouTube-ID completion for ${label}: ${rows.length} candidates (${inFlight.length} in flight); not routing`);
  }
  return null;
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
        data.error,
        data.timestamp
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
        'No content segments found',
        data.timestamp
      );
      message.ack();
      return;
    }

    await this.processWidgetContent(data);
    message.ack();
  }

  /**
   * Process widget content by importing to chat-copilot.
   *
   * Context resolution is delegated to knowledgeContextResolver (D-03) — this method
   * no longer carries its own copy of the naming rules:
   *   - channel-bound widget (widget.channelId set) -> the CHANNEL's ref (channel userId,
   *     folder slug or channel id as contextId), so content lands in the collection the
   *     channel chat reads.
   *   - standalone widget -> widget.userId + (widget.slug || widget.id).
   *
   * AMENDMENT 1 (KC1_USERID_DECISION.md, Option C / rider 1): the standalone branch is
   * keyed on `widget.userId`, NOT the Pub/Sub message's `user_id`. `validateWidgetAccess`
   * admits a content request only when `widget.userId === caller`, and the caller becomes
   * the message `user_id` — so the two are equal by construction for every API-reachable
   * ingest, and the widgets row is the authoritative one. Do NOT reintroduce a `user_id`
   * fallback or override: it would re-open the Pub/Sub namespace-injection surface (T-22-15).
   */
  private async processWidgetContent(completionData: WidgetContentCompletionMessage) {
    const { content_source_id, widget_id, segments, metadata, message_id, source_type } = completionData;
    // Issue #6: the content source's owner routes the import events; null until it is loaded.
    let contentSourceRecord: ContentSource | null = null;

    try {
      logger.info(`Processing widget content for ${content_source_id} (${source_type})`);

      // Get the widget for context
      const widget = await Widget.findByPk(widget_id);
      if (!widget) {
        logger.error(`Widget not found for content ${content_source_id}`);
        await this.updateContentSourceStatus(content_source_id, 'failed', 0, 'failed', 'Widget not found', completionData.timestamp);
        return;
      }

      // Update content source status to indicate memory import is starting
      await this.updateContentSourceStatus(content_source_id, 'processing', 90, 'memory_import');

      // META-02: the channel row is still needed for the channelName enrichment below.
      // resolveForWidget does not hand the row back, so load it here for channel-bound
      // widgets. (Yes, the resolver reads it again — Phase 23 removes that lookup via the
      // materialized column. Correctness and a stable diff beat one cached row.)
      let channel: Channel | null = null;
      if (widget.channelId) {
        channel = await Channel.findByPk(widget.channelId);
      }

      // KC-02: single source of truth for context resolution (D-03).
      // AMENDMENT 1: for a standalone widget this yields widget.userId — NOT the message's
      // user_id. That substitution is the ruled-on change (see the method doc above); it is
      // deliberate, audit-gated, and must not be "fixed" back with a user_id fallback.
      // resolveForWidget throws for a channel-bound widget whose channel row is missing —
      // the same error the old inline code raised — and for a standalone widget with a null
      // userId. Both surface through the existing outer catch as an ingest failure.
      const ref = await resolveForWidget(widget);

      logger.info(`[COLLECTION_DEBUG] Final context: userId=${ref.userId}, contextId=${ref.contextId}, source=${ref.source}`);

      // META-02: fetch ContentSource for uploadDate fallback (D-09)
      contentSourceRecord = await ContentSource.findByPk(content_source_id);

      // Prepare import request for chat-copilot
      const importRequest: ChatCopilotImportRequest = {
        userId: ref.userId,
        channelId: ref.contextId,  // RAW contextId — chat-copilot builds the collection name itself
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
          ownerUserId: contentSourceRecord?.userId ?? null,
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
      await this.updateContentSourceStatus(content_source_id, 'failed', 90, 'memory_import', error.message, completionData.timestamp);

      // Emit error event
      this.emit('widgetContentImportError', {
        contentSourceId: content_source_id,
        widgetId: widget_id,
        ownerUserId: contentSourceRecord?.userId ?? null,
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
    error?: string,
    // Issue #34 R22: the time of the completion message this failure belongs to.
    attemptTimestamp?: string
  ) {
    try {
      // Issue #34 R22: the write is pinned to the attempt read here. A failure older than it changes
      // nothing, no write reopens a finished row, and a failure ends and refunds only this attempt.
      const current = await ContentSource.findByPk(contentSourceId, { attributes: ['id', 'processingStatus', 'processingStartedAt', 'metadata'] });
      if (!current) {
        logger.warn(`Content source ${contentSourceId} not found; ${status} not written`);
        return;
      }
      if (status === 'failed' && isFromEarlierAttempt(attemptTimestamp, current.processingStartedAt)) {
        logger.info(`Ignoring a failure for content source ${contentSourceId}: it predates the attempt in flight`);
        return;
      }
      const attemptStartedAt = current.processingStartedAt;
      const attemptKey = current.metadata?.currentAttemptKey;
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
      if (status === 'processing' && stage === 'memory_import' && !attemptStartedAt) {
        // First time entering processing stage
        updateData.processingStartedAt = new Date();
      }
      if (status === 'completed') {
        updateData.processingCompletedAt = new Date();
      }

      const [affected] = await ContentSource.update(updateData, {
        where: attemptWhere(contentSourceId, attemptStartedAt, status === 'completed' ? COMPLETABLE_STATUSES : IN_FLIGHT_STATUSES)
      });
      if (affected === 0) {
        logger.info(`Content source ${contentSourceId}: ${status} not written (not the attempt in flight)`);
        return;
      }

      logger.debug(`Updated content source ${contentSourceId} status: ${status} (${progress}%) - ${stage}`);

      // Issue #34 P3-R13/R22: the failed attempt of paid widget content is refunded once.
      if (status === 'failed') {
        if (!messageTime(attemptTimestamp)) {
          logger.warn('refund_unattributed', { event: 'refund_unattributed', kind: 'content_source', resourceId: contentSourceId, rowStartedAt: attemptStartedAt ?? null });
        } else {
          const { refundContentAttempt } = await import('../content/contentBilling');
          await refundContentAttempt(contentSourceId, error || 'import failed', attemptKey);
        }
      }

      // Get content source to emit proper event with widgetId
      const contentSource = await ContentSource.findByPk(contentSourceId);

      // Emit status update event for WebSocket broadcasting
      this.emit('contentSourceStatusUpdate', {
        contentSourceId: contentSourceId,
        widgetId: contentSource?.widgetId,
        ownerUserId: contentSource?.userId ?? null,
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
    let video: Video | null = null;
    try {
      const { video_id, transcript_location } = completionData;

      logger.info(`Processing transcript for video ${video_id} from ${transcript_location}`);

      const resolved = await this.resolveVideoForCompletion(completionData);
      if (resolved === 'widget-content' || resolved === null) {
        return;
      }
      video = resolved;

      // Download transcript from GCS
      const transcriptData = await this.downloadTranscriptFromGCS(transcript_location!);
      if (!transcriptData) {
        await this.updateVideoStatus(video.id, 'failed', 90, 'memory_import', 'Failed to download transcript from GCS', completionData.timestamp);
        return;
      }

      await this.importTranscriptForVideo(video, transcriptData, {
        completion: completionData,
        videoUrl: completionData.video_url,
        messageId: completionData.message_id,
      });
    } catch (error: any) {
      logger.error(`Error processing transcript for video ${completionData.video_id}:`, error);

      // Reuse the video resolved earlier in the try block (by DB UUID or legacy YouTube-ID
      // lookup) so a failure doesn't leave the row stuck at its last in-progress status.
      // completionData.video_id is frequently a DB UUID, not a YouTube ID, so re-resolving
      // here via findVideoByYouTubeId would silently miss it.
      try {
        if (!video && completionData.correlation?.video_id) {
          video = await Video.findByPk(completionData.correlation.video_id);
        }
        if (!video) {
          video = await this.findUnambiguousVideoByYouTubeId(completionData.video_id);
        }
        if (video) {
          await this.updateVideoStatus(video.id, 'failed', 90, 'memory_import', error.message, completionData.timestamp);
        } else {
          logger.error(`Could not resolve video ${completionData.video_id} to update failed status`);
        }
      } catch (updateError) {
        logger.error('Failed to update video status after error:', updateError);
      }

      // Emit error event
      this.emit('transcriptImportError', {
        videoId: completionData.video_id,
        ownerUserId: await this.videoOwnerUserId(video),
        messageId: completionData.message_id,
        error: error.message
      });
    }
  }

  /**
   * Resolve the `videos` row a video completion belongs to.
   *
   * Returns the row, the 'widget-content' sentinel when the completion was handed to the
   * content_source widget path instead, or null when nothing matched (also handed there).
   */
  private async resolveVideoForCompletion(completionData: VideoCompletionMessage): Promise<Video | 'widget-content' | null> {
    const { video_id } = completionData;
    let video: Video | null = null;

    // UUID-first routing (Option A, D-07/D-08): when video_id is a DB UUID, look up
    // the exact owning row via findByPk before falling back to the legacy YouTube-ID
    // path. This prevents cross-tenant mis-attribution where findVideoByYouTubeId
    // could return an arbitrary tenant's row for a shared YouTube video ID.
    const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(video_id);
    const correlation = completionData.correlation;

    // Exact routing from the publisher's correlation context comes first.
    if (correlation?.video_id) {
      video = await Video.findByPk(correlation.video_id);
    }
    if (!video && correlation?.content_source_id) {
      await this.tryImportAsWidgetContent(completionData, correlation.content_source_id);
      return 'widget-content';
    }

    if (!video && isUUID) {
      video = await Video.findByPk(video_id);
      if (video) {
        logger.info(`Found video by database ID: ${video_id}`);
      }
    }

    // Legacy fallback for completions that carry only a YouTube ID — only when the
    // match is unambiguous (see findUnambiguousVideoByYouTubeId).
    if (!video && !isUUID) {
      video = await this.findUnambiguousVideoByYouTubeId(video_id);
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
      return 'widget-content';
    }

    return video;
  }

  /**
   * Import an already-downloaded transcript for a resolved video into chat-copilot and
   * drive the video to completed (or failed). Never throws on the worker-completion path.
   * With ctx.fromCache (the cache-import BullMQ job) a failure is THROWN instead, with no
   * failed status and no refund, so the job retries; only its final attempt fails and
   * refunds the video (ruling R8).
   *
   * Entry point for the worker-completion path (processTranscript) and for T2-P3's
   * cache-import worker. On success, a transcript that came from a worker completion is
   * recorded in the transcript cache; a cache failure is logged and never changes the
   * video's outcome (the job completes only after memory import, as T1 decided).
   */
  async importTranscriptForVideo(video: Video, transcriptData: TranscriptData, ctx: TranscriptImportContext = {}): Promise<void> {
    const completion = ctx.completion;
    const videoRef = completion?.video_id ?? video.id;
    const messageId = ctx.messageId ?? completion?.message_id;
    // Issue #6: the channel's owner routes the import events; null until it is loaded.
    let channel: Channel | null = null;
    try {
      // Update video status to indicate memory import is starting
      await this.updateVideoStatus(video.id, 'processing', 90, 'memory_import');

      // Get channel information
      channel = await Channel.findByPk(video.channelId);
      if (!channel) {
        logger.error(`Channel not found for video ${videoRef}`);
        if (ctx.fromCache) {
          throw new Error('Channel not found');
        }
        await this.updateVideoStatus(video.id, 'failed', 90, 'memory_import', 'Channel not found', importAttemptTime(ctx));
        return;
      }

      // KC-02: context resolution delegated to the resolver (D-03). Same rule as before —
      // folder slug when the channel has one, else the raw channel id (F-03 legacy branch).
      const ref = await resolveForChannel(channel);
      logger.info(`[COLLECTION_DEBUG] Video ${videoRef} context: ${ref.contextId} (source=${ref.source})`);

      // Prepare import request for chat-copilot
      // Note: channelId carries the RAW contextId — chat-copilot builds the Qdrant
      // collection name from the (userId, contextId) pair itself (D-01).
      const importRequest: ChatCopilotImportRequest = {
        userId: ref.userId,
        channelId: ref.contextId,
        contentId: videoRef,
        contentTitle: transcriptData.video_title || video.title,
        contentUrl: transcriptData.video_url || ctx.videoUrl || '',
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

      logger.info(`Importing ${importRequest.segments.length} transcript segments to chat-copilot for video ${videoRef}`);

      // Update progress
      await this.updateVideoStatus(video.id, 'processing', 95, 'generating_embeddings');

      // Import to chat-copilot
      const importResponse = await this.importToChatCopilot(importRequest);

      if (importResponse.status === 'success') {
        // Update video status to completed
        await this.updateVideoStatus(video.id, 'completed', 100, 'completed');

        logger.info(`Successfully imported transcript for video ${videoRef} - ${importResponse.segmentsImported} segments imported to collection ${importResponse.collectionName}`);

        // Update widget Qdrant collection status via channel
        if (channel) {
          const videoWidget = await Widget.findOne({ where: { channelId: channel.id } });
          if (videoWidget) {
            await this.updateWidgetQdrantStatus(videoWidget.id, importResponse.collectionName);
          }
        }
        await this.clearStaleKernelFailure(channel);

        // Emit success event
        this.emit('transcriptImported', {
          videoId: videoRef,
          databaseId: video.id,
          ownerUserId: channel.userId,
          messageId,
          collectionName: importResponse.collectionName,
          segmentsImported: importResponse.segmentsImported
        });
      } else {
        throw new Error(importResponse.error || 'Unknown import error');
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error(`Error processing transcript for video ${videoRef}:`, error);
      if (ctx.fromCache) {
        // The cache-import job owns retries and the terminal failure (R8).
        throw error;
      }
      try {
        await this.updateVideoStatus(video.id, 'failed', 90, 'memory_import', message, importAttemptTime(ctx));
      } catch (updateError) {
        logger.error('Failed to update video status after error:', updateError);
      }

      // Emit error event
      this.emit('transcriptImportError', {
        videoId: videoRef,
        ownerUserId: channel?.userId ?? null,
        messageId,
        error: message
      });
      return;
    }

    // Transcript cache (T2): record what a worker produced. Outside the import's try so a
    // cache failure can never mark the already-completed video failed.
    if (!ctx.fromCache && completion?.transcript_location) {
      try {
        // Imported lazily so the pipeline module does not load the cache model graph.
        const { transcriptCacheService } = await import('./transcriptCacheService');
        await transcriptCacheService.recordCompletion({
          video,
          transcriptLocation: completion.transcript_location,
          completion,
        });
      } catch (cacheError: unknown) {
        logger.error(`Transcript cache record failed for video ${video.id} (youtube ${video.youtubeId}): ${cacheError instanceof Error ? cacheError.message : cacheError}`);
      }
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
  private async tryImportAsWidgetContent(completionData: VideoCompletionMessage, contentSourceId?: string) {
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

      // 1. Find the owning content_source: exactly by id when the completion carried a
      //    correlation, otherwise by metadata.youtubeVideoId — but only when that match
      //    is unambiguous, since many tenants can hold the same YouTube video.
      const contentSource = contentSourceId
        ? await ContentSource.findByPk(contentSourceId)
        : await this.findUnambiguousContentSourceByYouTubeId(video_id);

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
        await this.updateContentSourceStatus(contentSource.id, 'failed', 90, 'memory_import', 'Owning widget not found', completionData.timestamp);
        return;
      }

      if (widget.channelId != null) {
        logger.warn(`content_source ${contentSource.id} belongs to channel-backed widget ${widget.id}; skipping content_source fallback to avoid double-import`);
        return;
      }

      // 3. Download the transcript from GCS.
      if (!transcript_location) {
        logger.warn(`No transcript_location for ${video_id}; cannot import content_source fallback`);
        await this.updateContentSourceStatus(contentSource.id, 'failed', 90, 'memory_import', 'Missing transcript location', completionData.timestamp);
        return;
      }

      const transcriptData = await this.downloadTranscriptFromGCS(transcript_location);
      if (!transcriptData || !transcriptData.segments || transcriptData.segments.length === 0) {
        logger.warn(`Empty/failed transcript download for ${video_id}; marking content_source ${contentSource.id} failed`);
        await this.updateContentSourceStatus(contentSource.id, 'failed', 90, 'memory_import', 'Failed to download transcript or no segments', completionData.timestamp);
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
    // Issue #6: the upload's owner routes the import events; null until it is loaded.
    let upload: Upload | null = null;

    try {
      logger.info(`Processing document for upload ${upload_id} (${metadata.documentType})`);

      // Find the upload in database
      upload = await Upload.findByPk(upload_id);
      if (!upload) {
        logger.error(`Upload not found in database for ID: ${upload_id}`);
        return;
      }

      // Update upload status to indicate memory import is starting
      await this.updateUploadStatus(upload_id, 'processing', 90, 'memory_import');

      // KC-02: context resolution delegated to the resolver (D-03).
      // channel_id in document messages is actually the folderId. The UUID guard stays —
      // it prevents a Folder lookup on the literal 'default'.
      //
      // The document path keeps using the message's user_id: there is no widget row to be
      // authoritative here, so AMENDMENT 1 (which scopes only the widget branch) does not apply.
      logger.info(`[COLLECTION_DEBUG] Document ${upload_id} has channel_id (folderId): ${channel_id || 'NULL'}`);

      const isValidUuid = channel_id && channel_id !== 'default' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(channel_id);

      // D-04 fallback: no valid folder -> the literal 'default' contextId.
      let ref = refForDocumentDefault(user_id);
      if (isValidUuid) {
        const folder = await Folder.findByPk(channel_id);
        logger.info(`[COLLECTION_DEBUG] Folder lookup result: ${folder ? `found (slug: ${folder.slug || 'NULL'})` : 'NOT FOUND'}`);
        if (folder && folder.slug) {
          ref = refForFolder(user_id, folder.slug);
        }
      }
      logger.info(`[COLLECTION_DEBUG] Document ${upload_id} context: ${ref.contextId} (source=${ref.source})`);

      // Prepare import request for chat-copilot
      // Note: channelId carries the RAW contextId — chat-copilot builds the Qdrant
      // collection name from the (userId, contextId) pair itself (D-01).
      const importRequest: ChatCopilotImportRequest = {
        userId: ref.userId,
        channelId: ref.contextId,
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
          ownerUserId: upload.userId,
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
        await this.updateUploadStatus(upload_id, 'failed', 90, 'memory_import', error.message, completionData.timestamp);
      } catch (updateError) {
        logger.error('Failed to update upload status after error:', updateError);
      }

      // Emit error event
      this.emit('documentImportError', {
        uploadId: upload_id,
        ownerUserId: upload?.userId ?? null,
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
    error?: string,
    // Issue #34 R22: the time of the completion message this failure belongs to.
    attemptTimestamp?: string
  ) {
    try {
      // Issue #34 R22: the write is pinned to the attempt read here (see updateContentSourceStatus).
      const current = await Upload.findByPk(uploadId, { attributes: ['id', 'processingStatus', 'processingStartedAt'] });
      if (!current) {
        logger.warn(`Upload ${uploadId} not found; ${status} not written`);
        return;
      }
      if (status === 'failed' && isFromEarlierAttempt(attemptTimestamp, current.processingStartedAt)) {
        logger.info(`Ignoring a failure for upload ${uploadId}: it predates the attempt in flight`);
        return;
      }
      const attemptStartedAt = current.processingStartedAt;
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

      const [affected] = await Upload.update(updateData, {
        where: attemptWhere(uploadId, attemptStartedAt, status === 'completed' ? COMPLETABLE_STATUSES : IN_FLIGHT_STATUSES)
      });
      if (affected === 0) {
        logger.info(`Upload ${uploadId}: ${status} not written (not the attempt in flight)`);
        return;
      }

      logger.debug(`Updated upload ${uploadId} status: ${status} (${progress}%) - ${stage}`);

      // Issue #34 P3-R6/R22: the failed attempt of a paid media upload is refunded once.
      if (status === 'failed') {
        if (!messageTime(attemptTimestamp)) {
          logger.warn('refund_unattributed', { event: 'refund_unattributed', kind: 'upload', resourceId: uploadId, rowStartedAt: attemptStartedAt ?? null });
        } else {
          const { refundUploadAttempt } = await import('../uploads/uploadBilling');
          await refundUploadAttempt(uploadId, error || 'import failed', null, attemptStartedAt);
        }
      }

      // Issue #6: the upload's owner routes the event; null (dropped) if it cannot be read.
      let ownerUserId: string | null = null;
      try {
        const owner = await Upload.findByPk(uploadId, { attributes: ['userId'] });
        ownerUserId = owner?.userId ?? null;
      } catch (ownerError: unknown) {
        logger.warn(`Could not resolve the owner of upload ${uploadId}: ${ownerError instanceof Error ? ownerError.message : ownerError}`);
      }

      // Emit status update event for WebSocket broadcasting
      this.emit('uploadStatusUpdate', {
        uploadId: uploadId,
        ownerUserId,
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

      // Handle different transcript formats (shared with the transcript cache read)
      const transcriptData = parseTranscriptObject(rawData);
      
      logger.debug(`Downloaded transcript with ${transcriptData.segments?.length || 0} segments`);
      
      return transcriptData;
    } catch (error: any) {
      logger.error(`Error downloading transcript from GCS: ${error.message}`);
      return null;
    }
  }
  
  /**
   * A completed import into the channel's collection proves the channel works (issue #26): a stored
   * kernel warm-up failure is cleared, guarded on it still being failed. Never fails the import.
   */
  private async clearStaleKernelFailure(channel: Channel): Promise<void> {
    if (channel.kernelStatus !== 'failed') return;
    try {
      await Channel.update({ kernelStatus: 'created', kernelError: null }, { where: { id: channel.id, kernelStatus: 'failed' } });
      logger.info(`Import completed on channel ${channel.id}: cleared its stale kernel failure`);
    } catch (error: unknown) {
      logger.warn(`Could not clear the kernel failure on channel ${channel.id}: ${error instanceof Error ? error.message : error}`);
    }
  }

  /**
   * Update widget's Qdrant collection status after successful import.
   * Best-effort: logs errors but does not throw (import already succeeded).
   *
   * KC-11 — `collectionName` here is `importResponse.collectionName`: the collection
   * chat-copilot ACTUALLY WROTE THE VECTORS INTO. It is resolver-derived by construction —
   * chat-copilot builds it from the (userId, channelId) pair this service sends, and that
   * pair comes from `resolveForWidget` on the import path. So we RECORD it verbatim.
   *
   * 🔴 DO NOT "fix" this into `qdrantCollectionName: await collectionNameForWidget(...)`.
   * `collectionNameForWidget` is stored-first (the adopted-demo shield) while `resolveForWidget`
   * — which chose the import target — is not, so for an ADOPTED DEMO WIDGET the two answers
   * differ BY CONSTRUCTION. Overriding would make this column name a collection the import never
   * wrote to: a column that lies about where the vectors are, which is strictly worse than the
   * divergence itself. We therefore record the actual target and LOG the disagreement instead.
   * (The ingest-vs-read divergence is a deliberate KC-3 / Phase 24 carry-forward — fixing it
   * means moving data, which is a human decision under D-07.)
   */
  private async updateWidgetQdrantStatus(widgetId: string, collectionName: string) {
    try {
      const widget = await Widget.findByPk(widgetId);
      if (!widget) {
        logger.warn(`Cannot update Qdrant status: widget ${widgetId} not found`);
        return;
      }

      // Surface (never "correct") a disagreement between where the import wrote and where the
      // read/delete paths will look. A resolver throw must not block the status update.
      try {
        const expected = await collectionNameForWidget(widget, 'default');
        if (expected !== collectionName) {
          logger.warn('context-drift', {
            widgetId,
            stored: collectionName, // the ACTUAL import target — this is what we persist
            computed: expected, // where collectionNameForWidget would send a read
            resolution: 'import-target-wins',
          });
        }
      } catch (driftError: any) {
        logger.warn('[knowledge-context] could not verify widget collection target', {
          widgetId,
          error: driftError?.message,
        });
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
  /**
   * Legacy routing for a completion that carries only a YouTube ID (no correlation, no DB
   * UUID). The same YouTube video can belong to many tenants' channels, so an arbitrary
   * match could import one tenant's transcript into another tenant's collection. Route only
   * when the match is unambiguous: exactly one row overall, or exactly one row currently
   * processing. Otherwise log and drop rather than guess.
   */
  private async findUnambiguousVideoByYouTubeId(youtubeId: string): Promise<Video | null> {
    if (!youtubeId) return null;
    try {
      const rows = await Video.findAll({ where: { youtubeId }, limit: 50 });
      return pickUnambiguous(rows, (v) => v.processingStatus === 'processing', `video ${youtubeId}`);
    } catch (error: any) {
      logger.error(`Error finding video by YouTube ID ${youtubeId}: ${error.message}`);
      return null;
    }
  }

  /** Same unambiguous-match rule as findUnambiguousVideoByYouTubeId, for content sources. */
  private async findUnambiguousContentSourceByYouTubeId(youtubeId: string): Promise<ContentSource | null> {
    const rows = await ContentSource.findAll({
      where: {
        sourceType: 'youtube',
        [Op.and]: [
          // JSONB path match on metadata.youtubeVideoId. sequelize.json() emits the
          // postgres #>> text-extraction operator, so this is a plain string equality.
          sequelize.where(
            sequelize.json("metadata.youtubeVideoId") as any,
            youtubeId
          ),
        ],
      } as any,
      limit: 50,
    });
    return pickUnambiguous(
      rows,
      (c) => c.processingStatus === 'pending' || c.processingStatus === 'processing',
      `content_source ${youtubeId}`
    );
  }
  
  /**
   * The user who owns a video, for owner-only WebSocket delivery (issue #6). Null when the
   * video or its owner is unknown; the controller then drops the event (fail closed).
   */
  private async videoOwnerUserId(video: Video | null): Promise<string | null> {
    if (!video) {
      return null;
    }
    try {
      // Imported lazily so the pipeline module does not construct the status subscriber.
      const { resolveVideoOwnerUserId } = await import('../processing/videoProcStatusSubscriber');
      return await resolveVideoOwnerUserId(video);
    } catch (ownerError: unknown) {
      logger.warn(`Could not resolve the owner of video ${video.id}: ${ownerError instanceof Error ? ownerError.message : ownerError}`);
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
    error?: string,
    // Issue #34 R22: the time of the completion this failure belongs to.
    attemptTimestamp?: string
  ) {
    try {
      // Issue #34 R22: a failure from an earlier attempt (older than the video's ingest job)
      // changes nothing; one without a timestamp still fails the row but is not refunded.
      let failureAttempt: 'current' | 'stale' | 'unattributed' = 'current';
      let failureJobId: string | null = null;
      if (status === 'failed') {
        const { ingestJobService } = await import('../ingest/ingestJobService');
        ({ attempt: failureAttempt, ingestJobId: failureJobId } = await ingestJobService.videoFailureAttempt(databaseId, attemptTimestamp));
        if (failureAttempt === 'stale') {
          logger.info(`Ignoring a failure for video ${databaseId}: it predates its ingest job`);
          return;
        }
      }
      // Issue #8 D3: never write over a final outcome (the #19 R2 rule). A progress write
      // leaves completed and failed rows alone; completed and failed writes leave completed
      // rows alone. A completion over a failure (a late import after the stale sweep) goes
      // through under the #19 R1 rule: keep completed, keep the refund, warn.
      if (status === 'completed') {
        const current = await Video.findByPk(databaseId, { attributes: ['id', 'processingStatus', 'ingestJobId'] });
        if (current?.processingStatus === 'failed') {
          logger.warn(`Late import after a final failure: video ${databaseId}, ingest job ${current.ingestJobId ?? 'none'}. The video was already refunded and the refund stays.`);
        }
      }
      const finalGuard = status === 'processing'
        ? { [Op.notIn]: ['completed', 'failed'] }
        : status === 'failed'
          ? { [Op.in]: [...IN_FLIGHT_STATUSES] }
          : { [Op.ne]: 'completed' };
      const [affected] = await Video.update({
        processingStatus: status,
        processingProgress: progress,
        processingStage: stage || null,
        processingError: error || null,
        processingLastUpdated: new Date()
      }, {
        // A failure of an ingest video is pinned to the job (the attempt) it was checked against.
        where: { id: databaseId, processingStatus: finalGuard, ...(failureJobId ? { ingestJobId: failureJobId } : {}) }
      });
      if (affected === 0) {
        logger.info(`Video ${databaseId} already has a final outcome; ${status} (${stage}) not written, no hooks or broadcast`);
        return;
      }

      logger.debug(`Updated video ${databaseId} status: ${status} (${progress}%) - ${stage}`);

      // Transcription API job accounting (T1). Never let it block the pipeline or the
      // WebSocket broadcast below.
      if (status === 'completed' || status === 'failed') {
        try {
          // Imported lazily so the pipeline module does not load the billing/ingest graph.
          const { ingestJobService } = await import('../ingest/ingestJobService');
          if (failureAttempt === 'unattributed') {
            logger.warn('refund_unattributed', { event: 'refund_unattributed', kind: 'video', resourceId: databaseId, rowStartedAt: null });
          }
          if (status === 'failed') {
            await ingestJobService.onVideoTerminal(databaseId, status, error, {
              refund: failureAttempt !== 'unattributed',
              ...(failureJobId ? { ingestJobId: failureJobId } : {}),
            });
          } else {
            await ingestJobService.onVideoTerminal(databaseId, status, error);
          }
        } catch (ingestError: unknown) {
          logger.error(`Ingest job accounting failed for video ${databaseId}: ${ingestError instanceof Error ? ingestError.message : ingestError}`);
        }
      }

      // Transcript cache (T2-P3): a failing creator releases (fails + refunds) its waiters.
      if (status === 'failed') {
        try {
          const { transcriptCacheService } = await import('./transcriptCacheService');
          await transcriptCacheService.onVideoTerminal(databaseId, status, error);
        } catch (cacheError: unknown) {
          logger.error(`Transcript cache terminal hook failed for video ${databaseId}: ${cacheError instanceof Error ? cacheError.message : cacheError}`);
        }
      }

      // Fetch the video to get the youtubeId for the WebSocket event
      // This ensures the frontend can match the update to tracked videos
      let youtubeId: string | undefined;
      let video: Video | null = null;
      try {
        video = await Video.findByPk(databaseId);
        if (video) {
          youtubeId = video.youtubeId;
        }
      } catch (fetchError: any) {
        logger.warn(`Could not fetch video ${databaseId} for youtubeId: ${fetchError.message}`);
      }
      const ownerUserId = await this.videoOwnerUserId(video);

      // Emit status update event for WebSocket broadcasting
      // Use youtubeId as videoId to match how videos are registered in the frontend
      // This matches the format used by videoProcStatusSubscriber
      this.emit('statusUpdate', {
        videoId: youtubeId,      // YouTube ID as primary lookup key
        databaseId: databaseId,  // Database UUID
        youtubeId: youtubeId,    // YouTube ID (redundant but explicit)
        ownerUserId,             // Routing only (issue #6): the controller does not send it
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