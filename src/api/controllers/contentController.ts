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
import { insufficientBalanceBody } from '../../services/billing/walletDisplay';
import {
  ContentAlreadyProcessing,
  ContentInsufficientBalance,
  ContentNotPriceable,
  ContentQuoteConflict,
  ContentTarget,
  contentTarget,
  quoteContent,
} from '../../services/content/contentBilling';
import ContentSource from '../../db/models/ContentSource';
import Upload from '../../db/models/Upload';
import { isDocumentFormat as isDocumentUploadFormat, MEDIA_UPLOAD_UNAVAILABLE_MESSAGE } from '../../services/uploads/uploadLimits';

/**
 * Issue #43: the upload a widget's content refers to is always one of the CALLER's own uploads,
 * found by its id (or its stored path) among the caller's rows. Its path, type and format come from
 * that row, never from the request, so no one can point a widget at another account's file.
 * Returns null when the caller has no such upload (the answer is a 404 either way: no existence leak).
 */
async function findCallersUpload(userId: string, body: { uploadId?: unknown; gcsPath?: unknown }): Promise<Upload | null> {
  if (typeof body.uploadId === 'string' && body.uploadId) {
    return Upload.findOne({ where: { id: body.uploadId, userId } });
  }
  if (typeof body.gcsPath === 'string' && body.gcsPath) {
    return Upload.findOne({ where: { filePath: body.gcsPath, userId } });
  }
  return null;
}

/**
 * Issue #34 P3-R13: the money answers of the widget content endpoints. Nothing was charged in any
 * of them: 4xx/503 can't be priced, 409 a fresh price to confirm (or already being processed),
 * 402 a short balance.
 * Returns false for any other error.
 */
function sendContentBillingError(res: Response, error: unknown): boolean {
  // Issue #43: audio and video aren't offered yet (documentOnly); nothing was created or charged.
  if ((error as { statusCode?: number })?.statusCode === 415) {
    res.status(415).json({ status: 'error', code: 'MEDIA_UNAVAILABLE', message: (error as Error).message });
    return true;
  }
  if (error instanceof ContentNotPriceable) {
    res.status(error.status).json({ status: 'error', code: 'NOT_PRICEABLE', message: error.message });
    return true;
  }
  if (error instanceof ContentQuoteConflict) {
    res.status(409).json({ status: 'error', code: 'QUOTE_CHANGED', message: error.message, data: { quote: error.quote } });
    return true;
  }
  if (error instanceof ContentAlreadyProcessing) {
    res.status(409).json({ status: 'error', code: 'ALREADY_PROCESSING', message: error.message });
    return true;
  }
  if (error instanceof ContentInsufficientBalance) {
    const body = insufficientBalanceBody(error.requiredUsdMicros, error.balanceUsdMicros, error.paymentRequired);
    res.status(402).json({ ...body, data: { ...body.data, quote: error.quote } });
    return true;
  }
  return false;
}

/**
 * Price adding (or retrying) widget content (Issue #34 P3-R13). Nothing is charged here.
 * @route POST /api/widgets/:widgetId/content/quote
 *   body { type: 'youtube', youtubeVideoId } | { type: 'upload', uploadId } | { contentId } (a retry)
 */
export const quoteWidgetContent = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId } = req.params;
    if (!req.user || !req.user.userId) {
      res.status(401).json({ status: 'error', message: 'Unauthorized' });
      return;
    }
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ status: 'error', message: 'User not found' });
      return;
    }
    const body = (req.body || {}) as { type?: string; youtubeVideoId?: string; uploadId?: string; gcsPath?: string; format?: string; contentId?: string };

    let target: ContentTarget | null;
    if (body.contentId) {
      const source = await ContentSource.findByPk(body.contentId);
      if (!source || source.userId !== user.id || source.widgetId !== widgetId) {
        res.status(404).json({ status: 'error', message: 'Content source not found or access denied' });
        return;
      }
      target = contentTarget(source);
      // Issue #43: a media upload source isn't processed yet, so it gets no retry price either.
      if (target?.kind === 'upload') {
        res.status(415).json({ status: 'error', code: 'MEDIA_UNAVAILABLE', message: MEDIA_UPLOAD_UNAVAILABLE_MESSAGE });
        return;
      }
    } else if (body.type === 'youtube' && typeof body.youtubeVideoId === 'string' && /^[A-Za-z0-9_-]{11}$/.test(body.youtubeVideoId)) {
      target = { kind: 'youtube', youtubeVideoId: body.youtubeVideoId };
    } else if (body.type === 'upload' && (body.uploadId || body.gcsPath)) {
      // Issue #43: the caller's own upload only; documents are free and media is not offered yet.
      const owned = await findCallersUpload(user.id, body);
      if (!owned) {
        res.status(404).json({ status: 'error', message: 'Upload not found' });
        return;
      }
      if (!isDocumentUploadFormat(owned.format)) {
        res.status(415).json({ status: 'error', code: 'MEDIA_UNAVAILABLE', message: MEDIA_UPLOAD_UNAVAILABLE_MESSAGE });
        return;
      }
      target = null;
    } else if (body.type === 'url') {
      target = null;
    } else {
      res.status(400).json({ status: 'error', message: 'Say what to price: {type: "youtube", youtubeVideoId}, {type: "upload", uploadId} or {contentId}.' });
      return;
    }

    // The caller must own the widget (the same check adding content runs).
    await contentSourceService.findAllByWidget(widgetId, user.id, {});
    const quote = await quoteContent(user.id, widgetId, target);
    res.status(200).json({ status: 'success', data: quote });
  } catch (error: any) {
    if (sendContentBillingError(res, error)) return;
    logger.error('Error pricing widget content:', error);
    if (error.message?.includes('not found') || error.message?.includes('access denied')) {
      res.status(404).json({ status: 'error', message: 'Widget not found or access denied' });
      return;
    }
    next(error);
  }
};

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

    const contentSource = await contentSourceService.createYouTubeContent(widgetId, user.id, dto, req.body.quote_id);

    res.status(201).json({
      status: 'success',
      data: { contentSource },
      message: 'YouTube video added successfully. Processing will begin shortly.'
    });
  } catch (error: any) {
    if (sendContentBillingError(res, error)) return;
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
    const { title, description } = req.body || {};

    if (!req.user || !req.user.userId) {
      res.status(401).json({ status: 'error', message: 'Unauthorized' });
      return;
    }

    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ status: 'error', message: 'User not found' });
      return;
    }

    // Issue #43: the file is one of the caller's own uploads (by uploadId, or its stored path),
    // and everything about it comes from that row. Client-sent path, type and format are ignored.
    if (!req.body?.uploadId && !req.body?.gcsPath) {
      res.status(400).json({ status: 'error', message: 'Missing required field: uploadId' });
      return;
    }
    const owned = await findCallersUpload(user.id, req.body);
    if (!owned) {
      res.status(404).json({ status: 'error', message: 'Upload not found' });
      return;
    }
    if (!isDocumentUploadFormat(owned.format)) {
      res.status(415).json({ status: 'error', code: 'MEDIA_UNAVAILABLE', message: MEDIA_UPLOAD_UNAVAILABLE_MESSAGE });
      return;
    }

    const dto: CreateUploadContentDto = {
      title: (typeof title === 'string' && title.trim()) || owned.title || owned.originalFilename,
      description,
      originalFilename: owned.originalFilename,
      fileSize: owned.fileSize,
      mimeType: owned.mimeType,
      format: owned.format,
      gcsPath: owned.filePath
    };

    const contentSource = await contentSourceService.createUploadContent(widgetId, user.id, dto, req.body.quote_id);

    res.status(201).json({
      status: 'success',
      data: { contentSource },
      message: 'File uploaded successfully. Processing will begin shortly.'
    });
  } catch (error: any) {
    if (sendContentBillingError(res, error)) return;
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

    const contentSource = await contentSourceService.retry(contentId, user.id, req.body?.quote_id);

    res.status(200).json({
      status: 'success',
      data: { contentSource },
      message: 'Processing retry initiated'
    });
  } catch (error: any) {
    if (sendContentBillingError(res, error)) return;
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
