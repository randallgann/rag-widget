import { Request, Response, NextFunction } from 'express';
import { AppError } from '../middlewares/errorHandler';
import { userService } from '../../services/userService';
import { transcriptionTriggerService } from '../../services/transcription/transcriptionTrigger';
import { logger } from '../../config/logger';
import Video from '../../db/models/Video';
import Channel from '../../db/models/Channel';

/**
 * Trigger transcription for a YouTube video
 * @route POST /api/transcription/trigger
 */
export const triggerTranscription = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { videoUrl, modelType, useWav, videoId } = req.body;

    if (!videoUrl) {
      throw new AppError('Video URL is required', 400);
    }

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    // If videoId is provided, verify user owns the video
    if (videoId) {
      const video = await Video.findByPk(videoId, {
        include: [{
          model: Channel,
          as: 'channel',
          attributes: ['userId']
        }]
      });

      if (!video) {
        throw new AppError('Video not found', 404);
      }

      if (!video.channel || video.channel.userId !== user.id) {
        throw new AppError('You do not have permission to transcribe this video', 403);
      }
    }

    // Trigger transcription via Pub/Sub
    const result = await transcriptionTriggerService.triggerTranscription(videoUrl, {
      modelType: modelType || 'openai',
      useWav: useWav !== undefined ? useWav : true
    });

    logger.info('Transcription triggered successfully', {
      userId: user.id,
      videoUrl,
      messageId: result.message_id,
      videoId: result.video_id
    });

    res.json({
      success: true,
      message: 'Transcription request submitted successfully',
      data: {
        messageId: result.message_id,
        videoId: result.video_id,
        videoUrl: result.video_url,
        status: result.status,
        estimatedProcessingTime: '5-15 minutes depending on video length'
      }
    });

  } catch (error: any) {
    logger.error('Error triggering transcription', {
      error: error.message,
      userId: req.user?.userId,
      body: req.body
    });
    next(error);
  }
};

/**
 * Check transcription service health
 * @route GET /api/transcription/health
 */
export const checkTranscriptionHealth = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isHealthy = await transcriptionTriggerService.healthCheck();

    res.json({
      success: true,
      healthy: isHealthy,
      service: 'YouTube Video Transcription',
      timestamp: new Date().toISOString()
    });

  } catch (error: any) {
    logger.error('Error checking transcription health', {
      error: error.message
    });
    next(error);
  }
};

/**
 * Get transcription status (placeholder - would need progress subscriber)
 * @route GET /api/transcription/status/:messageId
 */
export const getTranscriptionStatus = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { messageId } = req.params;

    // For now, this is a placeholder
    // You could implement progress tracking by subscribing to your progress topic
    
    res.json({
      success: true,
      message: 'Status tracking not yet implemented',
      data: {
        messageId,
        note: 'Check GCS bucket for completed transcripts: rag-widget-transcription-outputs'
      }
    });

  } catch (error: any) {
    next(error);
  }
};