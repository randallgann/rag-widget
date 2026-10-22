import crypto from 'crypto';
import path from 'path';
import multer from 'multer';
import { AppError } from './errorHandler';
import {
  formatBytes,
  maxDocumentBytes,
  maxMediaBytes,
  maxUploadBytes,
  startUploadTmpSweep,
  uploadTmpDir,
} from '../../services/uploads/uploadLimits';

// Issue #38: uploads stream to a temp file on disk, never into the heap. The request that receives
// the file deletes it when it finishes (uploadController.uploadFile); the sweep removes crash
// leftovers. Random names keep only a sanitised extension, which the duration probe's parser uses.
if (process.env.NODE_ENV !== 'test') {
  startUploadTmpSweep();
}
const storage = multer.diskStorage({
  destination: uploadTmpDir(),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 8);
    cb(null, `${crypto.randomUUID()}${ext}`);
  },
});

// Supported file extensions by category
const supportedAudioFormats = ['.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a', '.wma'];
const supportedVideoFormats = ['.mp4', '.avi', '.mov', '.mkv', '.wmv', '.webm', '.flv', '.m4v'];
const supportedDocumentFormats = ['.pdf', '.docx', '.txt'];
const supportedFormats = [...supportedAudioFormats, ...supportedVideoFormats, ...supportedDocumentFormats];

// Supported MIME types by category
const supportedAudioMimeTypes = [
  'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/flac', 'audio/aac',
  'audio/ogg', 'audio/mp4', 'audio/x-m4a',
];
const supportedVideoMimeTypes = [
  'video/mp4', 'video/avi', 'video/quicktime', 'video/x-msvideo',
  'video/x-ms-wmv', 'video/webm', 'video/x-flv', 'video/x-matroska',
];
const supportedDocumentMimeTypes = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
];
const supportedMimeTypes = [...supportedAudioMimeTypes, ...supportedVideoMimeTypes, ...supportedDocumentMimeTypes];

// File filter function
const fileFilter = (req: any, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  const fileExt = file.originalname.toLowerCase().match(/\.[^.]*$/)?.[0];

  if (!fileExt || !supportedFormats.includes(fileExt)) {
    return cb(new AppError(`Unsupported file format. Supported formats: ${supportedFormats.join(', ')}`, 400));
  }

  // Additional MIME type validation
  if (!supportedMimeTypes.includes(file.mimetype)) {
    return cb(new AppError('Invalid file type detected', 400));
  }

  cb(null, true);
};

// Configure multer
const upload = multer({
  storage,
  fileFilter,
  limits: {
    // The larger of the two caps; the per-type cap is checked by uploadService.validateFile.
    fileSize: maxUploadBytes(),
    files: 1, // Single file upload
  },
});

// Single file upload middleware
export const uploadSingleFile = upload.single('file');

// Error handling middleware for multer errors
export const handleUploadError = (error: any, req: any, res: any, next: any) => {
  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return next(new AppError(
        `File too large. Maximum size is ${formatBytes(maxMediaBytes())} for media files and ${formatBytes(maxDocumentBytes())} for documents`,
        400
      ));
    }
    if (error.code === 'LIMIT_FILE_COUNT') {
      return next(new AppError('Too many files. Only one file allowed', 400));
    }
    if (error.code === 'LIMIT_UNEXPECTED_FILE') {
      return next(new AppError('Unexpected field name. Use "file" as the field name', 400));
    }
  }
  
  next(error);
};