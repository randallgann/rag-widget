import { PubSub, Subscription, Message } from '@google-cloud/pubsub';
import { EventEmitter } from 'events';
import { Op } from 'sequelize';
import { logger } from '../../config/logger';
import Video from '../../db/models/Video';
import Upload from '../../db/models/Upload';
import ContentSource from '../../db/models/ContentSource';
import Channel from '../../db/models/Channel';
import { config } from '../../config/environment';
import { attemptWhere, COMPLETABLE_STATUSES, IN_FLIGHT_STATUSES, isFromEarlierAttempt, messageTime } from '../billing/attemptGuard';

/**
 * OBSERVABILITY R5: one structured warn line per final failure, in the refund_unattributed shape, so
 * `kubectl logs | grep video_failed` finds it and the usage watch's api-service line counts it. The error is
 * the worker's summary, first line only, capped.
 */
export function failureSummary(error: unknown): string | null {
  if (error === undefined || error === null || error === '') return null;
  const text = typeof error === 'string' ? error : error instanceof Error ? error.message : JSON.stringify(error);
  const firstLine = text.split('\n').map((line) => line.trim()).find((line) => line.length > 0) ?? '';
  return firstLine.length > 300 ? `${firstLine.slice(0, 300)}…` : firstLine || null;
}

export function logFailure(event: 'video_failed' | 'upload_failed' | 'content_failed', fields: Record<string, unknown>): void {
  logger.warn(event, { event, ...fields });
}

/**
 * Interface for status messages received from the processing cluster
 */
interface StatusMessage {
  videoId: string;
  jobId: string;
  status: 'started' | 'processing' | 'completed' | 'failed';
  progress: number;
  stage?: string;
  error?: string;
  /** Issue #34 R22: the worker's own time, kept as sent (absent = the failure can't be attributed). */
  timestamp?: string;
  /**
   * Issues #17/#19: false only on a retryable failure the worker nacked for redelivery.
   * An absent field is true: a worker without the field treats every failure as final.
   */
  final: boolean;
}

/**
 * Interface for widget-centric content source status messages
 * Used for the unified widget content processing pipeline
 */
interface WidgetContentStatusMessage {
  type: 'widget_content';
  content_source_id: string;
  widget_id: string;
  user_id: string;
  source_type: 'youtube' | 'upload' | 'url';
  status: 'started' | 'processing' | 'completed' | 'failed';
  progress: number;
  stage?: string;
  details?: string;
  error?: string;
  timestamp: string;
  /** false = a retryable failure (the worker tries again); absent = final, as for videos. */
  final?: boolean;
}

/**
 * Resolve the user who owns a video (video.channelId -> Channel.userId), so its WebSocket
 * events reach only that user's connections. Returns null, with a warning, when the owner
 * cannot be resolved; the controller then drops the event (fail closed, issue #6).
 */
export async function resolveVideoOwnerUserId(video: { id: string; channelId?: string | null }): Promise<string | null> {
  if (!video.channelId) {
    logger.warn(`Video ${video.id} has no channelId; ownerUserId will be null`);
    return null;
  }
  try {
    const channel = await Channel.findByPk(video.channelId, { attributes: ['userId'] });
    const ownerUserId = channel?.userId ?? null;
    if (!ownerUserId) {
      logger.warn(`Could not resolve ownerUserId for video ${video.id}: channel ${video.channelId} has no userId`);
    }
    return ownerUserId;
  } catch (channelErr: any) {
    logger.warn(`Error resolving ownerUserId for video ${video.id}: ${channelErr.message}`);
    return null;
  }
}

/**
 * Service for subscribing to video processing status updates
 *
 * IMPORTANT: This service uses a pre-configured subscription from environment config.
 * The subscription must exist in GCP Pub/Sub before starting this service.
 *
 * For dev environments, run: scripts/setup-gcp-dev-subscriptions.sh
 * This creates separate subscriptions to avoid conflicts with production.
 */
export class VideoProcStatusSubscriber extends EventEmitter {
  private pubSubClient: PubSub;
  private subscriptionName: string;
  private subscription: Subscription;
  private isRunning: boolean = false;

  constructor() {
    super(); // Initialize EventEmitter
    this.pubSubClient = new PubSub({
      projectId: config.gcp.projectId,
    });

    // Use subscription name from environment config
    // This allows dev and prod to use different subscriptions
    this.subscriptionName = config.gcp.pubsub.videoProcessingStatusSubscription;
    this.subscription = this.pubSubClient.subscription(this.subscriptionName);

    logger.info(`VideoProcStatusSubscriber initialized with subscription: ${this.subscriptionName}`);
  }

  /**
   * Start listening for status updates
   */
  async start() {
    if (this.isRunning) return;

    try {
      logger.info(`Starting video processing status subscriber on subscription: ${this.subscriptionName}`);

      // Verify subscription exists (but don't create it - it should be pre-configured)
      const [exists] = await this.subscription.exists();
      if (!exists) {
        logger.error(`Subscription ${this.subscriptionName} does not exist in GCP Pub/Sub`);
        logger.error('For dev environments, run: scripts/setup-gcp-dev-subscriptions.sh');
        logger.error('For production, ensure the subscription is created during infrastructure setup');
        throw new Error(`Subscription ${this.subscriptionName} not found`);
      }

      // Set up message handler
      this.subscription.on('message', this.handleMessage.bind(this));
      this.subscription.on('error', (error) => {
        logger.error('Subscription error:', error);
      });

      this.isRunning = true;
      logger.info(`Video processing status subscriber started successfully on ${this.subscriptionName}`);
    } catch (error) {
      logger.error('Failed to start status subscriber:', error);
      throw error;
    }
  }
  
  /**
   * Stop listening for status updates
   */
  async stop() {
    if (!this.isRunning) return;
    
    try {
      logger.info('Stopping video processing status subscriber');
      await this.subscription.close();
      this.isRunning = false;
      logger.info('Video processing status subscriber stopped successfully');
    } catch (error) {
      logger.error('Error stopping status subscriber:', error);
      throw error;
    }
  }
  
  /**
   * Handle incoming status messages
   */
  private async handleMessage(message: Message) {
    try {
      // Parse the message data
      const messageStr = Buffer.from(message.data).toString();
      logger.debug(`Raw message data: ${messageStr}`);

      const data = JSON.parse(messageStr);

      // Log the exact structure of the incoming message for debugging
      logger.debug('Parsed message data structure:', JSON.stringify(data, null, 2));

      // Check if this is a widget-centric content source message
      if (data.type === 'widget_content' && data.content_source_id) {
        await this.handleWidgetContentStatus(data as WidgetContentStatusMessage);
        message.ack();
        return;
      }

      // Check if this is a document progress message
      if (data.type === 'document' && data.upload_id) {
        await this.handleUploadStatus(data);
        message.ack();
        return;
      }

      // Map the incoming message format to the expected StatusMessage format (for videos)
      const statusUpdate: StatusMessage = {
        // Map fields from the received message format to our expected format
        videoId: data.video_id || data.videoId,
        jobId: data.message_id || data.jobId || `job-${Date.now()}`,
        status: data.status || 'processing',
        progress: data.progress_percent || data.progress || 0,
        stage: data.current_stage || data.stage,
        error: data.error,
        timestamp: data.timestamp,
        final: data.final === undefined ? true : Boolean(data.final)
      };

      logger.info(`Received status update for video ${statusUpdate.videoId}:`, {
        jobId: statusUpdate.jobId,
        status: statusUpdate.status,
        progress: statusUpdate.progress,
        stage: statusUpdate.stage,
        final: statusUpdate.final
      });

      if (!statusUpdate.videoId) {
        logger.error('Received message with missing videoId:', data);
        // Acknowledge this message to prevent redelivery of invalid messages
        message.ack();
        return;
      }

      // Update video in database
      await this.updateVideoStatus(statusUpdate);

      // Acknowledge the message
      message.ack();
    } catch (error: any) {
      logger.error(`Error processing status message: ${error.message}`);
      logger.error(`Message data: ${Buffer.from(message.data).toString()}`);
      // Acknowledge the message to prevent infinite redelivery of problematic messages
      message.ack();
    }
  }

  /**
   * Handle upload/document status messages
   */
  private async handleUploadStatus(data: any) {
    const uploadId = data.upload_id;
    const stage = data.stage;
    const progress = data.progress || 0;
    const details = data.details;

    logger.info(`Received document status update for upload ${uploadId}:`, {
      stage,
      progress,
      details
    });

    try {
      // Find the upload
      const upload = await Upload.findByPk(uploadId);
      if (!upload) {
        logger.warn(`Upload not found for status update: ${uploadId}`);
        return;
      }

      // Map stage to status. Issue #34 R22: a retryable failure (final: false) is still processing.
      const interimFailure = stage === 'failed' && data.final === false;
      let processingStatus: 'pending' | 'processing' | 'completed' | 'failed' = 'processing';
      if (stage === 'failed' && !interimFailure) {
        processingStatus = 'failed';
      } else if (stage === 'completed') {
        processingStatus = 'completed';
      }

      // Update upload in database
      const updateData: any = {
        processingStatus,
        processingProgress: progress,
        processingStage: interimFailure ? 'retrying' : stage,
        processingLastUpdated: new Date()
      };

      if (details) {
        updateData.processingError = processingStatus === 'failed' ? details : null;
      }

      // Issue #34 R22: every write is pinned to the attempt read here. A report older than that
      // attempt changes nothing; a progress or retry report never reopens a finished row; a final
      // failure ends only this attempt while it is in flight, and refunds exactly this attempt.
      const attemptStartedAt = upload.processingStartedAt;
      if (isFromEarlierAttempt(data.timestamp, attemptStartedAt)) {
        logger.info(`Ignoring '${stage}' for upload ${uploadId}: it predates the attempt in flight`);
        return;
      }
      const statuses = processingStatus === 'completed' ? COMPLETABLE_STATUSES : IN_FLIGHT_STATUSES;
      const [affected] = await Upload.update(updateData, { where: attemptWhere(uploadId, attemptStartedAt, statuses) });
      if (affected === 0) {
        logger.info(`Ignoring '${stage}' for upload ${uploadId}: not the attempt in flight`);
        return;
      }
      if (processingStatus === 'failed') {
        logFailure('upload_failed', { uploadId, error: failureSummary(details) });
        if (!messageTime(data.timestamp)) {
          logger.warn('refund_unattributed', { event: 'refund_unattributed', kind: 'upload', resourceId: uploadId, rowStartedAt: attemptStartedAt ?? null });
        } else {
          const { refundUploadAttempt } = await import('../uploads/uploadBilling');
          await refundUploadAttempt(uploadId, typeof details === 'string' ? details : 'processing failed', null, attemptStartedAt);
        }
      }

      // Emit status update event for WebSocket broadcasting
      this.emit('uploadStatusUpdate', {
        uploadId,
        ownerUserId: upload.userId,
        processingStatus,
        processingProgress: progress,
        processingStage: stage,
        processingError: stage === 'failed' ? details : null,
        processingLastUpdated: new Date()
      });

      logger.info(`Updated status for upload ${uploadId} to ${processingStatus} (${progress}%) - ${stage}`);
    } catch (error: any) {
      logger.error(`Error updating upload status: ${error.message}`);
    }
  }

  /**
   * Handle widget-centric content source status messages
   * Updates the ContentSource model directly using widget context
   */
  private async handleWidgetContentStatus(data: WidgetContentStatusMessage): Promise<void> {
    const contentSourceId = data.content_source_id;
    const widgetId = data.widget_id;
    const status = data.status;
    const progress = data.progress || 0;
    const stage = data.stage;
    const details = data.details;
    const error = data.error;

    logger.info(`Received widget content status update for ContentSource ${contentSourceId}:`, {
      widgetId,
      sourceType: data.source_type,
      status,
      progress,
      stage
    });

    try {
      // Find the content source
      const contentSource = await ContentSource.findByPk(contentSourceId);
      if (!contentSource) {
        logger.warn(`ContentSource not found for status update: ${contentSourceId}`);
        return;
      }

      // Verify widget ID matches
      if (contentSource.widgetId !== widgetId) {
        logger.warn(`Widget ID mismatch for ContentSource ${contentSourceId}: expected ${contentSource.widgetId}, got ${widgetId}`);
        return;
      }

      // Map status to database enum
      let processingStatus: 'pending' | 'processing' | 'completed' | 'failed';
      switch (status) {
        case 'started':
          processingStatus = 'processing';
          break;
        case 'processing':
          processingStatus = 'processing';
          break;
        case 'completed':
          processingStatus = 'completed';
          break;
        case 'failed':
          processingStatus = 'failed';
          break;
        default:
          processingStatus = 'processing';
      }

      // Issue #34 R22: a retryable failure (final: false) is not an outcome: still processing.
      const interimFailure = processingStatus === 'failed' && data.final === false;
      if (interimFailure) {
        processingStatus = 'processing';
      }

      // Build update data
      const updateData: any = {
        processingStatus,
        processingProgress: progress,
        processingStage: interimFailure ? 'retrying' : stage || null,
        processingLastUpdated: new Date()
      };

      // Handle error/details
      if (processingStatus === 'failed') {
        updateData.processingError = error || details || 'Unknown error';
      } else {
        updateData.processingError = null;
      }

      // Set timestamps based on status
      const attemptStartedAt = contentSource.processingStartedAt;
      if (processingStatus === 'processing' && !attemptStartedAt) {
        updateData.processingStartedAt = new Date();
      }
      if (processingStatus === 'completed') {
        updateData.processingCompletedAt = new Date();
        updateData.lastProcessedAt = new Date();
      }

      // Issue #34 R22: every write is pinned to the attempt read here (see handleUploadStatus): a
      // report older than it changes nothing, a progress or retry report never reopens a finished
      // row, and a final failure ends and refunds exactly this attempt (by the key read with it).
      if (isFromEarlierAttempt(data.timestamp, attemptStartedAt)) {
        logger.info(`Ignoring '${status}' for ContentSource ${contentSourceId}: it predates the attempt in flight`);
        return;
      }
      const attemptKey = contentSource.metadata?.currentAttemptKey;
      const statuses = processingStatus === 'completed' ? COMPLETABLE_STATUSES : IN_FLIGHT_STATUSES;
      const [affected] = await ContentSource.update(updateData, { where: attemptWhere(contentSourceId, attemptStartedAt, statuses) });
      if (affected === 0) {
        logger.info(`Ignoring '${status}' for ContentSource ${contentSourceId}: not the attempt in flight`);
        return;
      }
      if (processingStatus === 'failed') {
        logFailure('content_failed', { contentSourceId, widgetId, error: failureSummary(updateData.processingError) });
        if (!messageTime(data.timestamp)) {
          logger.warn('refund_unattributed', { event: 'refund_unattributed', kind: 'content_source', resourceId: contentSourceId, rowStartedAt: attemptStartedAt ?? null });
        } else {
          const { refundContentAttempt } = await import('../content/contentBilling');
          await refundContentAttempt(contentSourceId, String(updateData.processingError), attemptKey);
        }
      }

      // Emit status update event for WebSocket broadcasting
      this.emit('contentSourceStatusUpdate', {
        contentSourceId,
        widgetId,
        ownerUserId: contentSource.userId, // the stored owner, never the message's user_id
        sourceType: data.source_type,
        processingStatus,
        processingProgress: progress,
        processingStage: stage || null,
        processingError: updateData.processingError,
        processingLastUpdated: new Date()
      });

      logger.info(`Updated status for ContentSource ${contentSourceId} (Widget: ${widgetId}) to ${processingStatus} (${progress}%) - ${stage || 'N/A'}`);
    } catch (error: any) {
      logger.error(`Error updating ContentSource status: ${error.message}`);
    }
  }

  /**
   * Update video status in database and emit event
   */
  private async updateVideoStatus(statusUpdate: StatusMessage) {
    try {
      const { videoId, status, progress, error, final } = statusUpdate;

      // Issues #17/#19: an interim failure (final: false) is a retry, not an outcome. The worker
      // nacked the message and Pub/Sub redelivers it, so the video stays 'processing' at stage
      // 'retrying', and neither terminal hook runs: no failure count, no refund. Only a final
      // failure is terminal.
      const interimFailure = status === 'failed' && !final;
      const stage = interimFailure ? 'retrying' : statusUpdate.stage;
      
      let video;
      let failureAttempt: 'current' | 'stale' | 'unattributed' = 'current';
      let failureJobId: string | null = null;
      
      // Check if videoId is a valid UUID (database ID)
      const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(videoId);
      
      if (isUUID) {
        // If it's a valid UUID, try to find by database ID
        try {
          video = await Video.findByPk(videoId);
          if (video) {
            logger.info(`Found video by database ID: ${videoId}`);
          }
        } catch (err: any) {
          logger.error(`Error looking up video by database ID: ${err.message}`);
        }
      }
      
      // If videoId is not a UUID (youtube-id-only message), skip the videos table entirely.
      // Post-18-08: progress and completion messages carry the DB UUID, so a youtube-id-only
      // message is either a legacy/demo/manual request with no videos row, or an errant message.
      // We must NOT call Video.findOne({where:{youtubeId}}) here — that would pick an arbitrary
      // first-matching row across all users, causing cross-user progress mis-routing (T-18-23).
      // Instead, fall through to the ContentSource (demo/widget GAP-01) lookup below.
      if (!video) {
        if (!isUUID) {
          // youtube-id-only path: only the ContentSource demo fallback is eligible
          logger.info(`[18-08] Non-UUID videoId "${videoId}" — skipping Video table lookup to prevent cross-user mis-routing; checking ContentSource only`);
        }

        // Fallback: Check if this is a widget-centric ContentSource (demo/widget GAP-01 path).
        // ContentSource stores youtubeVideoId in metadata.youtubeVideoId.
        logger.debug(`Video not found, checking ContentSource for YouTube ID: ${videoId}`);

        // Search through all YouTube content sources to find matching video ID
        const allYouTubeContent = await ContentSource.findAll({
          where: { sourceType: 'youtube' }
        });

        const matchingContent = allYouTubeContent.find(cs => {
          const metadata = cs.metadata as any;
          return metadata?.youtubeVideoId === videoId;
        });

        if (matchingContent) {
          logger.info(`Found ContentSource by YouTube ID: ${videoId}, ContentSource ID: ${matchingContent.id}`);
          // Route to widget content status handler
          await this.updateContentSourceStatusFromVideo(matchingContent, statusUpdate);
          return;
        }

        logger.warn(`Video not found for status update. videoId: ${videoId} (isUUID=${isUUID})`);
        return;
      }
      
      // Map status to database enum
      let processingStatus: 'pending' | 'processing' | 'completed' | 'failed';
      switch (status) {
        case 'started':
          processingStatus = 'processing';
          break;
        case 'processing':
          processingStatus = 'processing';
          break;
        case 'completed':
          processingStatus = 'completed';
          break;
        case 'failed':
          processingStatus = interimFailure ? 'processing' : 'failed';
          break;
        default:
          processingStatus = 'processing';
      }

      // R1 (issues #17/#19): a transcriptor success after a FINAL failure (a worker restart
      // reset its attempt counter, or a manual republish). The success still goes through
      // and the refund stays; the warning is there for the owner to reconcile by hand.
      if (video.ingestJobId && status === 'completed' && video.processingStatus === 'failed') {
        logger.warn(`Late success after a final failure: video ${video.id}, ingest job ${video.ingestJobId}. The video was already refunded and the refund stays.`);
      }
      
      // Update video
      const updateData: any = {
        processingStatus,
        processingProgress: progress,
        processingError: error || null
      };
      
      // Add any new fields (will be null until database schema is updated)
      if (stage) {
        updateData.processingStage = stage;
      }
      
      updateData.processingLastUpdated = new Date();

      // Transcription API (T1): for an ingest video the transcriptor's 'completed' is NOT
      // terminal (the memory import still has to load it into Qdrant), so it is stored as
      // 'processing'. Only transcriptMemoryService ever stores 'completed' for these rows,
      // which makes that status the durable "imported" marker the job recount relies on.
      //
      // Once imported, a late, duplicate or IN-FLIGHT transcriptor message must not
      // overwrite it. The memory import runs independently and can commit between our
      // read above and this write, so the guard is the write's own predicate
      // (status <> 'completed'), evaluated by Postgres atomically. If no row matched,
      // the message is stale: no failure accounting, no broadcast.
      // A final outcome of a video outside an ingest job keeps its existing behaviour (instance update).
      //
      // Issues #17/#19 (R1, R2): a non-terminal message (progress, or an interim failure) can be
      // from an attempt that is already over, and Pub/Sub does not keep order, so it can arrive
      // after the video's FINAL outcome. It never overwrites a terminal row ('completed' or
      // 'failed'), for any video, and the predicate is again the write's own, so a final outcome
      // committing after our read still wins. A re-processed video is reset to 'processing' by
      // videoProcessor when it is queued again. A transcriptor 'completed' (still 'completed'
      // here) keeps the paths below (R1: a late success after a final failure still lands).
      if (processingStatus === 'processing') {
        const [affected] = await Video.update(updateData, {
          where: { id: video.id, processingStatus: { [Op.notIn]: ['completed', 'failed'] } }
        });
        if (affected === 0) {
          logger.info(`Ignoring transcriptor status '${status}' for video ${video.id}: it already has a final outcome`);
          return;
        }
      } else if (video.ingestJobId) {
        // Issue #34 R22: a final failure from an earlier attempt (older than this video's ingest
        // job) changes nothing, and one that ends only an in-flight row; an unstamped one is not refunded.
        if (processingStatus === 'failed') {
          const { ingestJobService } = await import('../ingest/ingestJobService');
          ({ attempt: failureAttempt, ingestJobId: failureJobId } = await ingestJobService.videoFailureAttempt(video.id, statusUpdate.timestamp));
          if (failureAttempt === 'stale') {
            logger.info(`Ignoring a failure for video ${video.id}: it predates ingest job ${failureJobId}`);
            return;
          }
        }
        if (processingStatus === 'completed') {
          processingStatus = 'processing';
          updateData.processingStatus = 'processing';
          updateData.processingStage = stage || 'transcription_completed';
        }
        const [affected] = await Video.update(updateData, {
          // A failure is pinned to the ingest job (the attempt) it was checked against.
          where: processingStatus === 'failed'
            ? { id: video.id, processingStatus: { [Op.in]: [...IN_FLIGHT_STATUSES] }, ingestJobId: failureJobId }
            : { id: video.id, processingStatus: { [Op.ne]: 'completed' } }
        });
        if (affected === 0) {
          logger.info(`Ignoring transcriptor status '${status}' for imported ingest video ${video.id}`);
          return;
        }
      } else {
        await video.update(updateData);
      }

      // Transcription API job accounting (T1). Only FAILURE is terminal from here: a
      // transcriptor 'completed' still has the memory import ahead of it, and only
      // transcriptMemoryService reports a video completed. Never let this block the
      // pipeline or the WebSocket broadcast below.
      if (processingStatus === 'failed') {
        logFailure('video_failed', {
          videoId: video.id, youtubeId: video.youtubeId, jobId: failureJobId ?? video.ingestJobId ?? null, error: failureSummary(error),
        });
        try {
          // Imported lazily so the pipeline module does not load the billing/ingest graph.
          const { ingestJobService } = await import('../ingest/ingestJobService');
          if (failureAttempt === 'unattributed') {
            logger.warn('refund_unattributed', { event: 'refund_unattributed', kind: 'video', resourceId: video.id, rowStartedAt: null });
          }
          await ingestJobService.onVideoTerminal(video.id, processingStatus, error, {
            refund: failureAttempt !== 'unattributed',
            ...(failureJobId ? { ingestJobId: failureJobId } : {}),
          });
        } catch (ingestError: unknown) {
          logger.error(`Ingest job accounting failed for video ${video.id}: ${ingestError instanceof Error ? ingestError.message : ingestError}`);
        }
        // Transcript cache (T2-P3): a failing creator releases (fails + refunds) its waiters.
        try {
          const { transcriptCacheService } = await import('../transcription/transcriptCacheService');
          await transcriptCacheService.onVideoTerminal(video.id, processingStatus, error);
        } catch (cacheError: unknown) {
          logger.error(`Transcript cache terminal hook failed for video ${video.id}: ${cacheError instanceof Error ? cacheError.message : cacheError}`);
        }
      }

      // Resolve owning userId from video.channelId -> Channel.userId for per-user WS delivery
      const ownerUserId = await resolveVideoOwnerUserId(video);

      // Calculate estimated time remaining (simplified version - could be more complex in production)
      // For now, let's just use a simple linear projection
      let estimatedTimeRemaining: number | undefined = undefined;
      if (processingStatus === 'processing' && progress > 0 && progress < 100) {
        // If we have a last updated timestamp, calculate time remaining
        if (video.processingLastUpdated) {
          const elapsedTime = (new Date().getTime() - video.processingLastUpdated.getTime()) / 1000;
          const progressDelta = progress - (video.processingProgress || 0);
          
          // Only calculate if we've made progress and have elapsed time
          if (progressDelta > 0 && elapsedTime > 0) {
            // Time per percentage point
            const timePerPercent = elapsedTime / progressDelta;
            // Remaining percentage points
            const remainingPercent = 100 - progress;
            // Estimated time remaining in seconds
            estimatedTimeRemaining = Math.round(timePerPercent * remainingPercent);
          }
        }
      }
      
      // Emit event for WebSocket to broadcast - include both database ID and YouTube ID
      this.emit('statusUpdate', {
        videoId,  // Keep this for backward compatibility - this could be either a UUID or YouTube ID
        youtubeId: video.youtubeId, // Always the YouTube ID
        databaseId: video.id,       // Always the database UUID
        ownerUserId,                // Owner's userId (Channel.userId); null if unresolvable
        processingStatus,
        processingProgress: progress,
        processingStage: stage || null,
        processingError: error || null,
        processingLastUpdated: new Date(),
        estimatedTimeRemaining
      });
      
      logger.info(`Updated status for video ${videoId} (DB ID: ${video.id}, YouTube ID: ${video.youtubeId}) to ${processingStatus} (${progress}%)`);
    } catch (error) {
      logger.error(`Error updating video status in database:`, error);
      throw error;
    }
  }

  /**
   * Update ContentSource status from video processing status message
   * Used when video processing updates are for widget-centric ContentSource entries
   */
  private async updateContentSourceStatusFromVideo(
    contentSource: ContentSource,
    statusUpdate: StatusMessage
  ): Promise<void> {
    try {
      const { status, progress, error, final } = statusUpdate;
      // Issue #34 R22: a retryable failure (final: false) is not an outcome: still processing.
      const interimFailure = status === 'failed' && !final;
      const stage = interimFailure ? 'retrying' : statusUpdate.stage;

      // Map status to ContentSource processing status
      let processingStatus: 'pending' | 'processing' | 'completed' | 'failed';
      switch (status) {
        case 'started':
          processingStatus = 'processing';
          break;
        case 'processing':
          processingStatus = 'processing';
          break;
        case 'completed':
          processingStatus = 'completed';
          break;
        case 'failed':
          processingStatus = interimFailure ? 'processing' : 'failed';
          break;
        default:
          processingStatus = 'processing';
      }

      // Update content source
      const updateData: any = {
        processingStatus,
        processingProgress: progress,
        processingError: error || null,
        processingLastUpdated: new Date()
      };

      if (stage) {
        updateData.processingStage = stage;
      }

      const attemptStartedAt = contentSource.processingStartedAt;
      if (processingStatus === 'processing' && !attemptStartedAt) {
        updateData.processingStartedAt = new Date();
      }

      if (processingStatus === 'completed') {
        updateData.processingCompletedAt = new Date();
      }

      // Issue #34 R22 (paid YouTube widget content): the same rules as handleWidgetContentStatus. A
      // report older than the attempt read here changes nothing; the write is pinned to that attempt
      // and never reopens a finished row; a final failure refunds exactly that attempt, by its key.
      if (isFromEarlierAttempt(statusUpdate.timestamp, attemptStartedAt)) {
        logger.info(`Ignoring '${status}' for ContentSource ${contentSource.id}: it predates the attempt in flight`);
        return;
      }
      const attemptKey = contentSource.metadata?.currentAttemptKey;
      const statuses = processingStatus === 'completed' ? COMPLETABLE_STATUSES : IN_FLIGHT_STATUSES;
      const [affected] = await ContentSource.update(updateData, { where: attemptWhere(contentSource.id, attemptStartedAt, statuses) });
      if (affected === 0) {
        logger.info(`Ignoring '${status}' for ContentSource ${contentSource.id}: not the attempt in flight`);
        return;
      }
      if (processingStatus === 'failed') {
        logFailure('content_failed', {
          contentSourceId: contentSource.id, widgetId: contentSource.widgetId ?? null, videoId: statusUpdate.videoId,
          error: failureSummary(error),
        });
        if (!messageTime(statusUpdate.timestamp)) {
          logger.warn('refund_unattributed', { event: 'refund_unattributed', kind: 'content_source', resourceId: contentSource.id, rowStartedAt: attemptStartedAt ?? null });
        } else {
          const { refundContentAttempt } = await import('../content/contentBilling');
          await refundContentAttempt(contentSource.id, error || 'transcription failed', attemptKey);
        }
      }

      // Emit event for WebSocket to broadcast
      this.emit('contentSourceStatusUpdate', {
        contentSourceId: contentSource.id,
        widgetId: contentSource.widgetId,
        ownerUserId: contentSource.userId,
        processingStatus,
        processingProgress: progress,
        processingStage: stage || null,
        processingError: error || null,
        processingLastUpdated: new Date()
      });

      logger.info(`Updated ContentSource ${contentSource.id} status from video processing: ${processingStatus} (${progress}%)`);
    } catch (error: any) {
      logger.error(`Error updating ContentSource status from video processing: ${error.message}`);
      throw error;
    }
  }
}

// Export singleton instance
export const videoProcStatusSubscriber = new VideoProcStatusSubscriber();