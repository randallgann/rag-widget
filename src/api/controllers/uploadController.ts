import { Request, Response, NextFunction } from 'express';
import { AppError } from '../middlewares/errorHandler';
import { uploadService } from '../../services/uploadService';
import { userService } from '../../services/userService';
import { logger } from '../../config/logger';
import { insufficientBalanceBody } from '../../services/billing/walletDisplay';
import { removeTempUpload } from '../../services/uploads/uploadLimits';
import { assertDocumentFormat } from '../../services/uploads/documentOnly';
import {
  quoteUpload,
  UploadDurationUnreadable,
  UploadInsufficientBalance,
  UploadQuoteConflict,
} from '../../services/uploads/uploadBilling';

/**
 * Issue #34 P3-R6: the money answers of the upload processing endpoints. Nothing was charged in
 * any of them: 422 the length can't be read, 409 a fresh price to confirm, 402 a short balance.
 * Returns false for any other error (the caller passes it on).
 */
function sendUploadBillingError(res: Response, error: unknown): boolean {
  if (error instanceof UploadDurationUnreadable) {
    res.status(422).json({ success: false, code: 'DURATION_UNREADABLE', message: error.message });
    return true;
  }
  if (error instanceof UploadQuoteConflict) {
    res.status(409).json({ success: false, code: 'QUOTE_CHANGED', message: error.message, data: { quote: error.quote } });
    return true;
  }
  if (error instanceof UploadInsufficientBalance) {
    const body = insufficientBalanceBody(error.requiredUsdMicros, error.balanceUsdMicros, error.paymentRequired);
    res.status(402).json({ ...body, success: false, data: { ...body.data, quote: error.quote } });
    return true;
  }
  return false;
}

/**
 * Upload a file
 * @route POST /api/uploads
 */
export const uploadFile = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    if (!req.file) {
      throw new AppError('No file provided', 400);
    }

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Extract metadata from request body
    const { title, description, language, folderId, tags } = req.body;
    
    // Parse tags if provided as string
    const parsedTags = tags ? (typeof tags === 'string' ? tags.split(',').map((t: string) => t.trim()) : tags) : [];

    // Handle file upload
    const upload = await uploadService.handleFileUpload({
      userId: user.id,
      file: req.file,
      title,
      description,
      language,
      folderId,
      tags: parsedTags,
    });

    return res.status(201).json({
      success: true,
      data: upload,
      message: 'File uploaded successfully',
    });
  } catch (error) {
    logger.error('Upload file error:', error);
    next(error);
  } finally {
    // Issue #38: this request owns multer's temp file and deletes it on every path (success,
    // refusal, storage or DB error, a client that left). GCS holds the upload from here on.
    await removeTempUpload(req.file?.path);
  }
};

/**
 * Get user uploads
 * @route GET /api/uploads
 */
export const getUserUploads = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    const { folderId, status, limit, offset } = req.query;

    const result = await uploadService.getUserUploads(user.id, {
      folderId: folderId as string,
      status: status as string,
      limit: limit ? parseInt(limit as string) : undefined,
      offset: offset ? parseInt(offset as string) : undefined,
    });

    return res.status(200).json({
      success: true,
      data: result.uploads,
      total: result.total,
      message: 'Uploads retrieved successfully',
    });
  } catch (error) {
    logger.error('Get user uploads error:', error);
    next(error);
  }
};

/**
 * Get upload by ID
 * @route GET /api/uploads/:id
 */
export const getUploadById = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { id } = req.params;

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    const upload = await uploadService.getUploadById(id, user.id);

    return res.status(200).json({
      success: true,
      data: upload,
      message: 'Upload retrieved successfully',
    });
  } catch (error) {
    logger.error('Get upload by ID error:', error);
    next(error);
  }
};

/**
 * Delete upload
 * @route DELETE /api/uploads/:id
 */
export const deleteUpload = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { id } = req.params;

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    await uploadService.deleteUpload(id, user.id);

    return res.status(200).json({
      success: true,
      message: 'Upload deleted successfully',
    });
  } catch (error) {
    logger.error('Delete upload error:', error);
    next(error);
  }
};

/**
 * Start processing an upload
 * @route POST /api/uploads/:id/process
 */
export const startProcessing = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { id } = req.params;
    const { modelType, speakerDiarization, customVocabulary, quote_id: quoteId } = req.body;

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Verify user owns the upload
    const upload = await uploadService.getUploadById(id, user.id);
    // Issue #43: documents only for now; refused before any lock or debit (the service checks again).
    assertDocumentFormat(upload.format);

    // Start processing
    const updatedUpload = await uploadService.startProcessing({
      uploadId: upload.id,
      userId: user.id,
      quoteId,
      modelType,
      speakerDiarization,
      customVocabulary,
    });

    return res.status(200).json({
      success: true,
      data: updatedUpload,
      message: 'Processing started successfully',
    });
  } catch (error) {
    if (sendUploadBillingError(res, error)) return;
    logger.error('Start processing error:', error);
    next(error);
  }
};

/**
 * Price processing an upload with the chosen model (Issue #34 P3-R6): a binding quote for media,
 * free for documents. Nothing is charged here.
 * @route POST /api/uploads/:id/quote  body { modelType: 'fast' | 'accurate' }
 */
export const quoteProcessing = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }
    const upload = await uploadService.getUploadById(req.params.id, user.id);
    // Issue #43: documents only for now; a media upload gets no price (415).
    assertDocumentFormat(upload.format);
    const quote = await quoteUpload(user.id, upload, req.body?.modelType);
    return res.status(200).json({ success: true, data: quote });
  } catch (error) {
    if (sendUploadBillingError(res, error)) return;
    logger.error('Quote upload processing error:', error);
    next(error);
  }
};

/**
 * Get upload processing status
 * @route GET /api/uploads/:id/status
 */
export const getProcessingStatus = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { id } = req.params;

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    const upload = await uploadService.getUploadById(id, user.id);

    return res.status(200).json({
      success: true,
      data: {
        id: upload.id,
        processingStatus: upload.processingStatus,
        processingProgress: upload.processingProgress,
        processingStage: upload.processingStage,
        processingError: upload.processingError,
        processingStartedAt: upload.processingStartedAt,
        processingCompletedAt: upload.processingCompletedAt,
      },
      message: 'Processing status retrieved successfully',
    });
  } catch (error) {
    logger.error('Get processing status error:', error);
    next(error);
  }
};

/**
 * Search uploads
 * @route GET /api/uploads/search
 */
export const searchUploads = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { q } = req.query;
    if (!q) {
      throw new AppError('Search query is required', 400);
    }

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    const uploads = await uploadService.searchUploads(user.id, q as string);

    return res.status(200).json({
      success: true,
      data: uploads,
      message: 'Search completed successfully',
    });
  } catch (error) {
    logger.error('Search uploads error:', error);
    next(error);
  }
};

/**
 * Get upload statistics
 * @route GET /api/uploads/stats
 */
export const getUploadStats = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    const stats = await uploadService.getProcessingStats(user.id);

    return res.status(200).json({
      success: true,
      data: stats,
      message: 'Statistics retrieved successfully',
    });
  } catch (error) {
    logger.error('Get upload stats error:', error);
    next(error);
  }
};