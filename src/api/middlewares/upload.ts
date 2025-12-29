import multer from 'multer';
import { AppError } from './errorHandler';

// Configure multer for file uploads
const storage = multer.memoryStorage(); // Store files in memory for GCS upload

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

// Size limits by content type
const MAX_MEDIA_SIZE = 2 * 1024 * 1024 * 1024; // 2GB for audio/video
const MAX_DOCUMENT_SIZE = 100 * 1024 * 1024; // 100MB for documents

/**
 * Determine if a file extension is a document type
 */
function isDocumentExtension(ext: string): boolean {
  return supportedDocumentFormats.includes(ext.toLowerCase());
}

/**
 * Get the maximum file size based on file type (reserved for future dynamic size limits)
 */
function _getMaxFileSize(ext: string): number {
  return isDocumentExtension(ext) ? MAX_DOCUMENT_SIZE : MAX_MEDIA_SIZE;
}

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
    fileSize: 2 * 1024 * 1024 * 1024, // 2GB limit
    files: 1, // Single file upload
  },
});

// Single file upload middleware
export const uploadSingleFile = upload.single('file');

// Error handling middleware for multer errors
export const handleUploadError = (error: any, req: any, res: any, next: any) => {
  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return next(new AppError('File too large. Maximum size is 2GB', 400));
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