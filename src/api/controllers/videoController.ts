import { Request, Response, NextFunction } from 'express';
import { AppError } from '../middlewares/errorHandler';
import Video from '../../db/models/Video';
import Channel from '../../db/models/Channel';
import { userService } from '../../services/userService';
import { logger } from '../../config/logger';
import { insufficientBalanceBody } from '../../services/billing/walletDisplay';
import { ProblemError } from '../middlewares/problemDetails';
import { kernelService } from '../../services/kernel/kernelService';
import { resolveForChannel, collectionName } from '../../services/context/knowledgeContextResolver';

/**
 * Update video selection status
 * @route PUT /api/videos/:id/select
 */
export const updateVideoSelection = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }
    
    const { id } = req.params;
    const { selectedForProcessing } = req.body;
    
    if (selectedForProcessing === undefined) {
      throw new AppError('Selected for processing status is required', 400);
    }
    
    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    
    if (!user) {
      throw new AppError('User not found', 404);
    }
    
    // Find the video
    const video = await Video.findByPk(id, {
      include: [{
        model: Channel,
        as: 'channel',
        attributes: ['id', 'userId'],
      }]
    });
    
    if (!video) {
      throw new AppError('Video not found', 404);
    }
    
    // Check if the video belongs to a channel owned by the user
    if (!video.channel || video.channel.userId !== user.id) {
      throw new AppError('You do not have permission to update this video', 403);
    }
    
    // Update the video selection status
    await video.update({ selectedForProcessing });
    
    return res.status(200).json({
      status: 'success',
      data: {
        video: {
          id: video.id,
          selectedForProcessing: video.selectedForProcessing
        }
      },
      message: 'Video selection status updated successfully'
    });
  } catch (error) {
    logger.error('Update video selection error:', error);
    next(error);
  }
};

/**
 * Update multiple videos selection status
 * @route PUT /api/videos/select-batch
 */
export const updateBatchVideoSelection = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }
    
    const { videoIds, selectedForProcessing } = req.body;
    
    if (!videoIds || !Array.isArray(videoIds) || videoIds.length === 0) {
      throw new AppError('Video IDs are required', 400);
    }
    
    if (selectedForProcessing === undefined) {
      throw new AppError('Selected for processing status is required', 400);
    }
    
    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    
    if (!user) {
      throw new AppError('User not found', 404);
    }
    
    // Get all channels owned by the user
    const userChannels = await Channel.findAll({
      where: { userId: user.id },
      attributes: ['id']
    });
    
    const userChannelIds = userChannels.map(channel => channel.id);
    
    // Find the videos that belong to the user's channels
    const videos = await Video.findAll({
      where: {
        id: videoIds,
        channelId: userChannelIds
      }
    });
    
    if (videos.length === 0) {
      throw new AppError('No valid videos found', 404);
    }
    
    // Update the videos
    await Promise.all(videos.map(video => {
      return video.update({ selectedForProcessing });
    }));
    
    return res.status(200).json({
      status: 'success',
      data: {
        updatedCount: videos.length,
        totalRequested: videoIds.length
      },
      message: `Updated selection status for ${videos.length} videos`
    });
  } catch (error) {
    logger.error('Batch update video selection error:', error);
    next(error);
  }
};

/**
 * Get video processing status
 * @route GET /api/videos/:id/status
 */
export const getVideoProcessingStatus = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }
    
    const { id } = req.params;
    
    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    
    if (!user) {
      throw new AppError('User not found', 404);
    }
    
    // Find the video
    const video = await Video.findByPk(id, {
      include: [{
        model: Channel,
        as: 'channel',
        attributes: ['id', 'userId'],
      }]
    });
    
    if (!video) {
      throw new AppError('Video not found', 404);
    }
    
    // Check if the video belongs to a channel owned by the user
    if (!video.channel || video.channel.userId !== user.id) {
      throw new AppError('You do not have permission to access this video', 403);
    }
    
    return res.status(200).json({
      status: 'success',
      data: {
        video: {
          id: video.id,
          title: video.title,
          processingStatus: video.processingStatus,
          processingProgress: video.processingProgress,
          processingError: video.processingError,
          processingStage: video.processingStage,
          processingLastUpdated: video.processingLastUpdated
        }
      }
    });
  } catch (error) {
    logger.error('Get video processing status error:', error);
    next(error);
  }
};

/**
 * Get processing status for multiple videos
 * @route POST /api/videos/status-batch
 */
export const getBatchVideoProcessingStatus = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }
    
    const { videoIds } = req.body;
    
    if (!videoIds || !Array.isArray(videoIds) || videoIds.length === 0) {
      throw new AppError('Video IDs are required', 400);
    }
    
    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    
    if (!user) {
      throw new AppError('User not found', 404);
    }
    
    // Get all channels owned by the user
    const userChannels = await Channel.findAll({
      where: { userId: user.id },
      attributes: ['id']
    });
    
    const userChannelIds = userChannels.map(channel => channel.id);
    
    // Find the videos that belong to the user's channels
    const videos = await Video.findAll({
      where: {
        id: videoIds,
        channelId: userChannelIds
      },
      attributes: ['id', 'title', 'processingStatus', 'processingProgress', 'processingError', 'processingStage', 'processingLastUpdated']
    });
    
    return res.status(200).json({
      status: 'success',
      data: {
        videos: videos,
        totalFound: videos.length,
        totalRequested: videoIds.length
      }
    });
  } catch (error) {
    logger.error('Batch get video processing status error:', error);
    next(error);
  }
};

/**
 * Get detailed processing status for a video
 * @route GET /api/videos/:id/status-detailed
 */
export const getDetailedVideoProcessingStatus = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }
    
    const { id } = req.params;
    
    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    
    if (!user) {
      throw new AppError('User not found', 404);
    }
    
    // Find the video with additional status fields
    const video = await Video.findByPk(id, {
      include: [{
        model: Channel,
        as: 'channel',
        attributes: ['id', 'userId'],
      }],
      attributes: [
        'id', 
        'title',
        'processingStatus',
        'processingProgress',
        'processingStage',
        'processingError',
        'processingLastUpdated'
      ]
    });
    
    if (!video) {
      throw new AppError('Video not found', 404);
    }
    
    // Check if the video belongs to a channel owned by the user
    if (!video.channel || video.channel.userId !== user.id) {
      throw new AppError('You do not have permission to access this video', 403);
    }
    
    // Calculate estimated time remaining (if applicable)
    let estimatedTimeRemaining = null;
    if (video.processingStatus === 'processing' && 
        video.processingProgress > 0 && 
        video.processingProgress < 100 && 
        video.processingLastUpdated) {
      
      const elapsedTime = Date.now() - video.processingLastUpdated.getTime();
      const progressPerMs = video.processingProgress / elapsedTime;
      const remainingProgress = 100 - video.processingProgress;
      
      if (progressPerMs > 0) {
        const estimatedMs = remainingProgress / progressPerMs;
        estimatedTimeRemaining = Math.round(estimatedMs / 1000); // Convert to seconds
      }
    }
    
    return res.status(200).json({
      status: 'success',
      data: {
        video: {
          id: video.id,
          title: video.title,
          processingStatus: video.processingStatus,
          processingProgress: video.processingProgress,
          processingStage: video.processingStage,
          processingError: video.processingError,
          processingLastUpdated: video.processingLastUpdated,
          estimatedTimeRemaining
        }
      }
    });
  } catch (error) {
    logger.error('Get detailed video processing status error:', error);
    next(error);
  }
};

/** The caller's own channel, or 404 (session routes; the dashboard's processing endpoints). */
async function ownChannelOr404(req: Request): Promise<{ userId: string; channel: Channel }> {
  if (!req.user || !req.user.userId) {
    throw new AppError('Unauthorized', 401);
  }
  const user = await userService.getUserByAuth0Id(req.user.userId);
  if (!user) {
    throw new AppError('User not found', 404);
  }
  const channel = await Channel.findOne({ where: { id: req.params.id, userId: user.id } });
  if (!channel) {
    throw new AppError('Channel not found or access denied', 404);
  }
  return { userId: user.id, channel };
}

/** A service ProblemError (e.g. YouTube unavailable, 503) in the dashboard's {status, message} shape. */
function sendProblemAsDashboardError(res: Response, error: ProblemError) {
  return res.status(error.status).json({ status: 'error', message: error.detail || error.title });
}

function requestedVideoIds(body: unknown): string[] {
  const ids = (body as { videoIds?: unknown } | undefined)?.videoIds;
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every(id => typeof id === 'string' && id.length > 0)) {
    throw new AppError('Select at least one video to process', 400);
  }
  if (ids.length > 500) {
    throw new AppError('Select at most 500 videos at a time', 400);
  }
  return ids as string[];
}

/**
 * Price processing the selected videos (Issue #34 P3-R2): a binding quote, the dialog's
 * "Process N videos (M min) for $X.XX". Nothing is charged here.
 * @route POST /api/channels/:id/quote  body { videoIds }
 */
export const quoteChannelVideos = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { userId, channel } = await ownChannelOr404(req);
    const videoIds = requestedVideoIds(req.body);
    // Imported lazily: a static import pulls the ingest graph into suites that mock config/db.
    const { ingestJobService } = await import('../../services/ingest/ingestJobService');
    const quote = await ingestJobService.dashboardQuote(userId, channel, videoIds);
    return res.status(200).json({ status: 'success', data: quote });
  } catch (error) {
    if (error instanceof ProblemError) return sendProblemAsDashboardError(res, error);
    next(error);
  }
};

/**
 * Process the selected videos for exactly the quoted price (Issue #34 P3-R1/R2). The balance is
 * debited before anything is queued. A changed selection or duration, or an expired or spent
 * quote, answers 409 with a fresh quote; a short balance answers 402. Nothing is charged then.
 * @route POST /api/channels/:id/process  body { videoIds, quote_id }
 */
export const processChannelVideos = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { userId, channel } = await ownChannelOr404(req);
    const videoIds = requestedVideoIds(req.body);
    const quoteId = (req.body as { quote_id?: unknown }).quote_id;
    const { ingestJobService, DashboardQuoteConflict, DashboardInsufficientBalance } = await import('../../services/ingest/ingestJobService');

    if (typeof quoteId !== 'string' || quoteId.length === 0) {
      const quote = await ingestJobService.dashboardQuote(userId, channel, videoIds);
      return res.status(409).json({
        status: 'error',
        code: 'QUOTE_REQUIRED',
        message: 'Confirm the price before processing.',
        data: { quote }
      });
    }

    try {
      const job = await ingestJobService.acceptExisting(userId, channel, videoIds, quoteId);
      logger.info(`Dashboard ingest job ${job.id}: ${job.videosAccepted} videos for $${(Number(job.priceUsdMicros) / 1e6).toFixed(6)} on channel ${channel.id}`);
      return res.status(200).json({
        status: 'success',
        data: {
          jobId: job.id,
          processingCount: job.videosAccepted,
          billedMinutes: job.billedMinutes,
          priceUsd: (Number(job.priceUsdMicros) / 1e6).toFixed(2),
        },
        message: `Started processing ${job.videosAccepted} videos`
      });
    } catch (error: unknown) {
      if (error instanceof DashboardQuoteConflict) {
        return res.status(409).json({ status: 'error', code: 'QUOTE_CHANGED', message: error.message, data: { quote: error.quote } });
      }
      if (error instanceof DashboardInsufficientBalance) {
        const body = insufficientBalanceBody(error.requiredUsdMicros, error.balanceUsdMicros, error.paymentRequired);
        return res.status(402).json({ ...body, data: { ...body.data, quote: error.quote } });
      }
      throw error;
    }
  } catch (error) {
    if (error instanceof ProblemError) return sendProblemAsDashboardError(res, error);
    logger.error('Process channel videos error:', error);
    next(error);
  }
};

/**
 * Reset video processing status
 * @route PUT /api/videos/:id/reset-processing
 */
export const resetVideoProcessing = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }
    
    const { id } = req.params;
    
    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    
    if (!user) {
      throw new AppError('User not found', 404);
    }
    
    // Find the video with its channel info to check permissions
    const video = await Video.findByPk(id, {
      include: [{
        model: Channel,
        as: 'channel',
        attributes: ['id', 'userId'],
      }]
    });
    
    if (!video) {
      throw new AppError('Video not found', 404);
    }
    
    // Check if the video belongs to a channel owned by the user
    if (!video.channel || video.channel.userId !== user.id) {
      throw new AppError('You do not have permission to reset this video', 403);
    }
    
    // Allow resetting videos that are in completed, failed, or stale processing state
    if (video.processingStatus !== 'completed' && video.processingStatus !== 'failed' && video.processingStatus !== 'processing') {
      throw new AppError(`Cannot reset video in '${video.processingStatus}' state. Only completed, failed, or processing videos can be reset.`, 400);
    }
    
    // If video is in processing state, check if it's stale (stuck)
    if (video.processingStatus === 'processing') {
      const staleThresholdMs = 3 * 60 * 60 * 1000; // 3 hours
      const now = new Date().getTime();
      
      // If the video has a last updated timestamp and it's recent, don't allow reset
      if (video.processingLastUpdated) {
        const lastUpdated = new Date(video.processingLastUpdated).getTime();
        const isStale = (now - lastUpdated) > staleThresholdMs;
        
        if (!isStale) {
          throw new AppError('Cannot reset a video that is actively being processed. Please wait until processing completes or try again later.', 400);
        }
        
        // Log that we're allowing reset of a stale processing video
        logger.info(`Allowing reset of stale processing video ${id} (last updated ${Math.round((now - lastUpdated) / (60 * 60 * 1000))} hours ago)`);
      }
    }
    
    // Store previous status to check if it was completed
    const wasCompleted = video.processingStatus === 'completed';
    
    // Update the video to reset processing state and uncheck it
    await video.update({
      processingStatus: 'pending',
      processingProgress: 0,
      processingError: null,
      processingStage: null,
      processingLastUpdated: null,
      selectedForProcessing: false // Uncheck the video when resetting
    });
    
    // If the video was in completed state, delete its vector embeddings (best-effort)
    if (wasCompleted) {
      logger.info(`Video ${id} was in completed state - cleaning up vector embeddings`);

      try {
        // Resolve the owner's Qdrant collection from the video's channel
        const channel = await Channel.findByPk(video.channelId);
        if (channel) {
          // KC-02: resolve the channel's context through the resolver (D-03) rather than
          // going via kernelService.getCollectionNamePrefix. Same string, one owner.
          const ref = await resolveForChannel(channel);
          const targetCollection = collectionName(ref, 'default');
          await kernelService.deleteVectorsByVideoId(targetCollection, id);
          logger.info(`Deleted vectors for video ${id} from collection ${targetCollection}`);
        } else {
          logger.warn(`Channel ${video.channelId} not found — skipping vector cleanup for video ${id}`);
        }
      } catch (vectorError: any) {
        // Best-effort: a Qdrant failure must not break the reset
        logger.warn(`Vector cleanup failed for video ${id} (non-fatal): ${vectorError.message}`);
      }
    }
    
    logger.info(`Reset processing status for video ${id} to pending state`);
    
    return res.status(200).json({
      status: 'success',
      data: {
        video: {
          id: video.id,
          title: video.title,
          processingStatus: 'pending',
          selectedForProcessing: false
        }
      },
      message: wasCompleted 
        ? 'Video processing data has been removed and status reset to pending' 
        : 'Video processing status has been reset and video has been unchecked'
    });
  } catch (error: any) {
    logger.error('Reset video processing error:', error);
    next(error);
  }
};