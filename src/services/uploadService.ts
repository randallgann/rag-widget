import { Storage } from '@google-cloud/storage';
import { PubSub } from '@google-cloud/pubsub';
import Upload from '../db/models/Upload';
import Folder from '../db/models/Folder';
import { logger } from '../config/logger';
import { AppError } from '../api/middlewares/errorHandler';
import { Op } from 'sequelize';
import sequelize from '../config/db';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { pipeline } from 'stream/promises';
import { probeMediaDuration } from './uploads/mediaDurationProbe';
import { formatBytes, maxDocumentBytes, maxMediaBytes } from './uploads/uploadLimits';
import { assertDocumentFilename, assertDocumentFormat } from './uploads/documentOnly';
import { chargeUploadAttempt, isDocumentUpload, refundUploadAttempt } from './uploads/uploadBilling';

// GCS Configuration
const storage = new Storage();
const pubsub = new PubSub();

const UPLOAD_BUCKET = process.env.GCS_UPLOAD_BUCKET || 'rag-widget-uploads';
const _AUDIO_CHUNKS_BUCKET = process.env.GCS_AUDIO_CHUNKS_BUCKET || 'rag-widget-audio-chunks';
const UPLOAD_PROCESSING_TOPIC = process.env.UPLOAD_PROCESSING_TOPIC || 'upload-processing-requests';

// Supported file formats
const SUPPORTED_AUDIO_FORMATS = ['.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a', '.wma'];
const SUPPORTED_VIDEO_FORMATS = ['.mp4', '.avi', '.mov', '.mkv', '.wmv', '.webm', '.flv', '.m4v'];
const SUPPORTED_DOCUMENT_FORMATS = ['.pdf', '.docx', '.txt'];
const SUPPORTED_FORMATS = [...SUPPORTED_AUDIO_FORMATS, ...SUPPORTED_VIDEO_FORMATS, ...SUPPORTED_DOCUMENT_FORMATS];

// File size limits come from uploads/uploadLimits (Issue #38: the cap shown = the cap enforced).
const _MAX_DURATION_SECONDS = 4 * 60 * 60; // 4 hours

/**
 * Check if a file extension is a document type
 */
function isDocumentFormat(ext: string): boolean {
  return SUPPORTED_DOCUMENT_FORMATS.includes(ext.toLowerCase());
}

/**
 * Get maximum file size based on file type
 */
function getMaxFileSize(ext: string): number {
  return isDocumentFormat(ext) ? maxDocumentBytes() : maxMediaBytes();
}

export interface UploadFileOptions {
  userId: string;
  file: Express.Multer.File;
  title?: string;
  description?: string;
  language?: string;
  folderId?: string;
  tags?: string[];
}

export interface ProcessUploadOptions {
  uploadId: string;
  /** The caller (Issue #43, defence in depth): when given, another account's upload is a 404. */
  userId?: string;
  /** The binding quote for a media upload (Issue #34 P3-R6); documents need none. */
  quoteId?: string;
  modelType?: 'fast' | 'accurate';
  speakerDiarization?: boolean;
  customVocabulary?: string[];
}

class UploadService {
  /**
   * Validate uploaded file
   */
  validateFile(file: Express.Multer.File): void {
    if (!file) {
      throw new AppError('No file provided', 400);
    }

    // Check file format first (needed to determine size limit)
    const ext = path.extname(file.originalname).toLowerCase();
    if (!SUPPORTED_FORMATS.includes(ext)) {
      throw new AppError(`Unsupported file format. Supported formats: ${SUPPORTED_FORMATS.join(', ')}`, 400);
    }

    // Issue #43: documents only for now (audio and video: 415 "coming soon", see documentOnly).
    assertDocumentFilename(file.originalname);

    // Check file size based on type
    const maxSize = getMaxFileSize(ext);
    if (file.size > maxSize) {
      throw new AppError(`File size exceeds maximum limit of ${formatBytes(maxSize)} for ${isDocumentFormat(ext) ? 'documents' : 'media files'}`, 400);
    }
  }

  /**
   * Generate unique file path for GCS
   */
  generateFilePath(userId: string, filename: string): string {
    const timestamp = Date.now();
    const hash = crypto.randomBytes(8).toString('hex');
    const ext = path.extname(filename);
    const basename = path.basename(filename, ext);
    const sanitizedBasename = basename.replace(/[^a-zA-Z0-9-_]/g, '_');
    
    return `uploads/${userId}/${timestamp}-${hash}-${sanitizedBasename}${ext}`;
  }

  /**
   * Upload file to GCS, streamed from multer's temp file (Issue #38: never buffered in the heap).
   */
  async uploadToGCS(file: Express.Multer.File, filepath: string): Promise<string> {
    try {
      const bucket = storage.bucket(UPLOAD_BUCKET);
      const blob = bucket.file(filepath);

      await pipeline(
        fs.createReadStream(file.path),
        blob.createWriteStream({
          metadata: {
            contentType: file.mimetype,
            originalName: file.originalname,
          },
        })
      );

      return `gs://${UPLOAD_BUCKET}/${filepath}`;
    } catch (error) {
      logger.error('GCS upload error:', error);
      throw new AppError('Failed to upload file to storage', 500);
    }
  }

  /**
   * Create upload record in database
   */
  async createUpload(options: UploadFileOptions, filePath: string): Promise<Upload> {
    const { userId, file, title, description, language, folderId, tags } = options;
    
    const ext = path.extname(file.originalname).toLowerCase();
    const format = ext.substring(1); // Remove the dot
    
    // Validate folder if provided
    if (folderId) {
      const folder = await Folder.findOne({
        where: {
          id: folderId,
          userId: userId,
        },
      });
      
      if (!folder) {
        throw new AppError('Folder not found or access denied', 404);
      }
    }

    const upload = await Upload.create({
      userId,
      originalFilename: file.originalname,
      fileSize: file.size,
      mimeType: file.mimetype,
      format,
      title: title || file.originalname,
      description,
      language,
      filePath,
      folderId,
      tags,
      processingStatus: 'pending',
    });

    return upload;
  }

  /**
   * Handle file upload
   */
  async handleFileUpload(options: UploadFileOptions): Promise<Upload> {
    const { file } = options;
    
    // Validate file
    this.validateFile(file);
    
    // Generate file path
    const filePath = this.generateFilePath(options.userId, file.originalname);
    
    // Upload to GCS
    const gcsPath = await this.uploadToGCS(file, filePath);
    
    // Create database record
    const upload = await this.createUpload(options, gcsPath);

    // Issue #34 P3-R6: a media upload is priced by its length, read now from the temp file.
    // Unreadable keeps duration_seconds NULL (processing is refused) and is logged for tracking.
    if (!isDocumentUpload(upload)) {
      await this.recordMediaDuration(upload, file);
    }

    logger.info(`File uploaded successfully: ${upload.id}`);
    return upload;
  }

  /**
   * Probe a media upload's length and store it (whole seconds, rounded up). On failure the
   * upload_duration_unreadable event carries the upload id, mime type, byte size and reason; never
   * the file name or any content. Never throws: the upload itself succeeded.
   */
  async recordMediaDuration(upload: Upload, file: Express.Multer.File): Promise<void> {
    try {
      const result = await probeMediaDuration(file.path);
      if (result.ok) {
        await upload.update({ durationSeconds: Math.ceil(result.durationSeconds) });
        return;
      }
      logger.warn('upload_duration_unreadable', {
        event: 'upload_duration_unreadable',
        uploadId: upload.id,
        mimeType: file.mimetype,
        byteSize: file.size,
        reason: result.reason,
      });
    } catch (error: unknown) {
      logger.warn('upload_duration_unreadable', {
        event: 'upload_duration_unreadable',
        uploadId: upload.id,
        mimeType: file.mimetype,
        byteSize: file.size,
        reason: 'worker_crash',
      });
      logger.error(`media probe failed for upload ${upload.id}: ${error instanceof Error ? error.message : error}`);
    }
  }

  /**
   * Get user uploads
   */
  async getUserUploads(userId: string, options?: {
    folderId?: string;
    status?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ uploads: Upload[]; total: number }> {
    const where: any = { userId };
    
    if (options?.folderId) {
      where.folderId = options.folderId;
    }
    
    if (options?.status) {
      where.processingStatus = options.status;
    }
    
    const { count, rows } = await Upload.findAndCountAll({
      where,
      limit: options?.limit || 50,
      offset: options?.offset || 0,
      order: [['createdAt', 'DESC']],
      include: [{
        model: Folder,
        as: 'folder',
        attributes: ['id', 'name'],
        required: false,
      }],
    });

    return {
      uploads: rows,
      total: count,
    };
  }

  /**
   * Get upload by ID
   */
  async getUploadById(uploadId: string, userId: string): Promise<Upload> {
    const upload = await Upload.findOne({
      where: {
        id: uploadId,
        userId,
      },
      include: [{
        model: Folder,
        as: 'folder',
        attributes: ['id', 'name'],
        required: false,
      }],
    });

    if (!upload) {
      throw new AppError('Upload not found', 404);
    }

    return upload;
  }

  /**
   * Delete upload
   */
  async deleteUpload(uploadId: string, userId: string): Promise<void> {
    const upload = await this.getUploadById(uploadId, userId);
    
    // Delete from GCS if file exists
    if (upload.filePath) {
      try {
        const bucketName = upload.filePath.replace('gs://', '').split('/')[0];
        const fileName = upload.filePath.replace(`gs://${bucketName}/`, '');
        const bucket = storage.bucket(bucketName);
        await bucket.file(fileName).delete();
      } catch (error) {
        logger.error('Error deleting file from GCS:', error);
        // Continue with database deletion even if GCS deletion fails
      }
    }
    
    // Delete from database
    await upload.destroy();
    
    logger.info(`Upload deleted: ${uploadId}`);
  }

  /**
   * Start processing an upload
   */
  async startProcessing(options: ProcessUploadOptions): Promise<Upload> {
    const { uploadId, userId, quoteId, modelType = 'fast', speakerDiarization = false, customVocabulary = [] } = options;
    
    // Issue #34 R20b: one transaction locks the upload, refuses it if it is already processing (or
    // another start holds it),
    // debits a media upload's quote (documents are free) and claims it (processing,
    // processingStartedAt = this attempt's start). Two requests can't both pass, and a failure
    // anywhere in here rolls the debit back with the claim: nothing charged, still eligible.
    let upload: Upload;
    let chargedAttempt: string | null = null;
    const transaction = await sequelize.transaction();
    try {
      // SKIP LOCKED: a row another start holds mid-transaction is already being processed (409 at
      // once, never a wait); a row that isn't there at all is a 404.
      const locked = await Upload.findByPk(uploadId, { transaction, lock: transaction.LOCK.UPDATE, skipLocked: true });
      if (!locked) {
        const exists = await Upload.findByPk(uploadId, { attributes: ['id', 'userId'], transaction });
        const visible = exists && (!userId || exists.userId === userId);
        throw visible ? new AppError('Upload is already being processed', 409) : new AppError('Upload not found', 404);
      }
      if (userId && locked.userId !== userId) {
        throw new AppError('Upload not found', 404);
      }
      upload = locked;
      // Issue #43: documents only for now; refused here, before the debit, and rolled back.
      assertDocumentFormat(upload.format);
      if (upload.processingStatus === 'processing') {
        throw new AppError('Upload is already being processed', 409);
      }
      // Stamped under the lock, before the debit: this attempt's debit is the only one at or after it.
      const startedAt = new Date();
      if (!isDocumentUpload(upload)) {
        chargedAttempt = await chargeUploadAttempt(upload.userId, upload, modelType, quoteId, transaction);
      }
      await upload.update({
        processingStatus: 'processing',
        processingStartedAt: startedAt,
        processingProgress: 0,
        processingStage: 'Initializing',
        processingError: null,
      }, { transaction });
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }

    // Publish to Pub/Sub for processing
    const message = {
      uploadId: upload.id,
      userId: upload.userId,
      filePath: upload.filePath,
      format: upload.format,
      sourceType: 'upload',
      processingOptions: {
        modelType,
        speakerDiarization,
        customVocabulary,
        language: upload.language,
      },
    };
    
    try {
      const topic = pubsub.topic(UPLOAD_PROCESSING_TOPIC);
      await topic.publishMessage({
        data: Buffer.from(JSON.stringify(message)),
      });
      
      logger.info(`Processing started for upload: ${uploadId}`);
    } catch (error) {
      logger.error('Error publishing to Pub/Sub:', error);
      
      // Revert status
      await upload.update({
        processingStatus: 'failed',
        processingError: 'Failed to start processing',
      });
      if (chargedAttempt) {
        await refundUploadAttempt(upload.id, 'could not be published for processing', chargedAttempt);
      }
      
      throw new AppError('Failed to start processing', 500);
    }
    
    return upload;
  }

  /**
   * Update upload processing status
   */
  async updateProcessingStatus(uploadId: string, status: {
    processingStatus?: 'pending' | 'processing' | 'completed' | 'failed';
    processingProgress?: number;
    processingStage?: string;
    processingError?: string;
    transcriptPath?: string;
  }): Promise<Upload> {
    const upload = await Upload.findByPk(uploadId);
    if (!upload) {
      throw new AppError('Upload not found', 404);
    }
    
    const updateData: any = { ...status };
    
    if (status.processingStatus === 'completed') {
      updateData.processingCompletedAt = new Date();
    }
    
    updateData.processingLastUpdated = new Date();
    
    await upload.update(updateData);
    
    return upload;
  }

  /**
   * Search uploads
   */
  async searchUploads(userId: string, query: string): Promise<Upload[]> {
    const uploads = await Upload.findAll({
      where: {
        userId,
        [Op.or]: [
          { title: { [Op.iLike]: `%${query}%` } },
          { description: { [Op.iLike]: `%${query}%` } },
          { originalFilename: { [Op.iLike]: `%${query}%` } },
        ],
      },
      limit: 20,
      order: [['createdAt', 'DESC']],
    });
    
    return uploads;
  }

  /**
   * Get processing statistics
   */
  async getProcessingStats(userId: string): Promise<{
    total: number;
    pending: number;
    processing: number;
    completed: number;
    failed: number;
    totalDuration: number;
  }> {
    const uploads = await Upload.findAll({
      where: { userId },
      attributes: ['processingStatus', 'durationSeconds'],
    });
    
    const stats = {
      total: uploads.length,
      pending: 0,
      processing: 0,
      completed: 0,
      failed: 0,
      totalDuration: 0,
    };
    
    uploads.forEach(upload => {
      stats[upload.processingStatus]++;
      if (upload.durationSeconds) {
        stats.totalDuration += upload.durationSeconds;
      }
    });
    
    return stats;
  }
}

export const uploadService = new UploadService();