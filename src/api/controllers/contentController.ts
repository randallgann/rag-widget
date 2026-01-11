import { Request, Response, NextFunction } from 'express';
import { logger } from '../../config/logger';
import { userService } from '../../services/userService';
import {
  contentSourceService,
  CreateYouTubeContentDto,
  CreateUploadContentDto,
  CreateUrlContentDto
} from '../../services/content';
import { ContentSourceType, ContentProcessingStatus } from '../../types/contentSource';

/**
 * Get all content sources for a widget
 */
export const listContent = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId } = req.params;
    const { sourceType, processingStatus } = req.query;

    if (!req.user || !req.user.userId) {
      res.status(401).json({ status: 'error', message: 'Unauthorized' });
      return;
    }

    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ status: 'error', message: 'User not found' });
      return;
    }

    const filters: { sourceType?: ContentSourceType; processingStatus?: ContentProcessingStatus } = {};
    if (sourceType && ['youtube', 'upload', 'url'].includes(sourceType as string)) {
      filters.sourceType = sourceType as ContentSourceType;
    }
    if (processingStatus && ['pending', 'processing', 'completed', 'failed'].includes(processingStatus as string)) {
      filters.processingStatus = processingStatus as ContentProcessingStatus;
    }

    const contentSources = await contentSourceService.findAllByWidget(widgetId, user.id, filters);

    res.status(200).json({
      status: 'success',
      data: { contentSources }
    });
  } catch (error: any) {
    logger.error('Error listing content sources:', error);
    if (error.message.includes('not found') || error.message.includes('access denied')) {
      res.status(404).json({ status: 'error', message: 'Widget not found or access denied' });
      return;
    }
    next(error);
  }
};

/**
 * Get a single content source
 */
export const getContent = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { contentId } = req.params;

    if (!req.user || !req.user.userId) {
      res.status(401).json({ status: 'error', message: 'Unauthorized' });
      return;
    }

    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ status: 'error', message: 'User not found' });
      return;
    }

    const contentSource = await contentSourceService.findById(contentId, user.id);

    if (!contentSource) {
      res.status(404).json({ status: 'error', message: 'Content source not found' });
      return;
    }

    res.status(200).json({
      status: 'success',
      data: { contentSource }
    });
  } catch (error: any) {
    logger.error('Error getting content source:', error);
    next(error);
  }
};

/**
 * Add a YouTube video to a widget
 */
export const addYouTube = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId } = req.params;
    const {
      youtubeVideoId,
      title,
      description,
      thumbnailUrl,
      channelTitle,
      duration,
      durationSeconds
    } = req.body;

    if (!req.user || !req.user.userId) {
      res.status(401).json({ status: 'error', message: 'Unauthorized' });
      return;
    }

    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ status: 'error', message: 'User not found' });
      return;
    }

    if (!youtubeVideoId) {
      res.status(400).json({ status: 'error', message: 'youtubeVideoId is required' });
      return;
    }

    if (!title) {
      res.status(400).json({ status: 'error', message: 'title is required' });
      return;
    }

    const dto: CreateYouTubeContentDto = {
      youtubeVideoId,
      title,
      description,
      thumbnailUrl,
      channelTitle,
      duration,
      durationSeconds
    };

    const contentSource = await contentSourceService.createYouTubeContent(widgetId, user.id, dto);

    res.status(201).json({
      status: 'success',
      data: { contentSource },
      message: 'YouTube video added successfully. Processing will begin shortly.'
    });
  } catch (error: any) {
    logger.error('Error adding YouTube content:', error);
    if (error.message.includes('not found') || error.message.includes('access denied')) {
      res.status(404).json({ status: 'error', message: 'Widget not found or access denied' });
      return;
    }
    next(error);
  }
};

/**
 * Add an uploaded file to a widget
 * Note: File should already be uploaded to GCS via uploadService
 */
export const addUpload = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId } = req.params;
    const {
      title,
      description,
      originalFilename,
      fileSize,
      mimeType,
      format,
      gcsPath
    } = req.body;

    if (!req.user || !req.user.userId) {
      res.status(401).json({ status: 'error', message: 'Unauthorized' });
      return;
    }

    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ status: 'error', message: 'User not found' });
      return;
    }

    // Validate required fields
    if (!title || !originalFilename || !fileSize || !mimeType || !format || !gcsPath) {
      res.status(400).json({
        status: 'error',
        message: 'Missing required fields: title, originalFilename, fileSize, mimeType, format, gcsPath'
      });
      return;
    }

    const dto: CreateUploadContentDto = {
      title,
      description,
      originalFilename,
      fileSize,
      mimeType,
      format,
      gcsPath
    };

    const contentSource = await contentSourceService.createUploadContent(widgetId, user.id, dto);

    res.status(201).json({
      status: 'success',
      data: { contentSource },
      message: 'File uploaded successfully. Processing will begin shortly.'
    });
  } catch (error: any) {
    logger.error('Error adding upload content:', error);
    if (error.message.includes('not found') || error.message.includes('access denied')) {
      res.status(404).json({ status: 'error', message: 'Widget not found or access denied' });
      return;
    }
    next(error);
  }
};

/**
 * Add a URL to crawl to a widget
 */
export const addUrl = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId } = req.params;
    const { url, title, description, crawlDepth } = req.body;

    if (!req.user || !req.user.userId) {
      res.status(401).json({ status: 'error', message: 'Unauthorized' });
      return;
    }

    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ status: 'error', message: 'User not found' });
      return;
    }

    if (!url) {
      res.status(400).json({ status: 'error', message: 'url is required' });
      return;
    }

    // Validate URL format
    try {
      new URL(url);
    } catch {
      res.status(400).json({ status: 'error', message: 'Invalid URL format' });
      return;
    }

    const dto: CreateUrlContentDto = {
      url,
      title,
      description,
      crawlDepth: crawlDepth || 0
    };

    const contentSource = await contentSourceService.createUrlContent(widgetId, user.id, dto);

    res.status(201).json({
      status: 'success',
      data: { contentSource },
      message: 'URL added successfully. Crawling will begin shortly.'
    });
  } catch (error: any) {
    logger.error('Error adding URL content:', error);
    if (error.message.includes('not found') || error.message.includes('access denied')) {
      res.status(404).json({ status: 'error', message: 'Widget not found or access denied' });
      return;
    }
    next(error);
  }
};

/**
 * Delete a content source
 */
export const deleteContent = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { contentId } = req.params;

    if (!req.user || !req.user.userId) {
      res.status(401).json({ status: 'error', message: 'Unauthorized' });
      return;
    }

    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ status: 'error', message: 'User not found' });
      return;
    }

    await contentSourceService.delete(contentId, user.id);

    res.status(200).json({
      status: 'success',
      message: 'Content source deleted successfully'
    });
  } catch (error: any) {
    logger.error('Error deleting content source:', error);
    if (error.message.includes('not found') || error.message.includes('access denied')) {
      res.status(404).json({ status: 'error', message: 'Content source not found or access denied' });
      return;
    }
    next(error);
  }
};

/**
 * Retry processing a failed content source
 */
export const retryContent = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { contentId } = req.params;

    if (!req.user || !req.user.userId) {
      res.status(401).json({ status: 'error', message: 'Unauthorized' });
      return;
    }

    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ status: 'error', message: 'User not found' });
      return;
    }

    const contentSource = await contentSourceService.retry(contentId, user.id);

    res.status(200).json({
      status: 'success',
      data: { contentSource },
      message: 'Processing retry initiated'
    });
  } catch (error: any) {
    logger.error('Error retrying content source:', error);
    if (error.message.includes('not found') || error.message.includes('access denied')) {
      res.status(404).json({ status: 'error', message: 'Content source not found or access denied' });
      return;
    }
    if (error.message.includes('only retry failed')) {
      res.status(400).json({ status: 'error', message: 'Can only retry failed content sources' });
      return;
    }
    next(error);
  }
};
