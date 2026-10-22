import crypto from 'crypto';
import path from 'path';
import multer from 'multer';
import { AppError } from './errorHandler';
import {
  DOCUMENT_EXTENSIONS,
  DOCUMENT_MIME_TYPES,
  formatBytes,
  isMediaExtension,
  maxDocumentBytes,
  MEDIA_UPLOAD_UNAVAILABLE_MESSAGE,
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

// Issue #43: documents only (the one list in uploadLimits). Audio and video have no processor yet
// (#44), so they are refused here, before a byte is written, with a "coming soon" 415.
const fileFilter = (_req: unknown, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  const fileExt = path.extname(file.originalname).toLowerCase();

  if (isMediaExtension(fileExt) || /^(audio|video)\//.test(file.mimetype)) {
    return cb(new AppError(MEDIA_UPLOAD_UNAVAILABLE_MESSAGE, 415));
  }
  if (!DOCUMENT_EXTENSIONS.includes(fileExt)) {
    return cb(new AppError(`Unsupported file format. Supported formats: ${DOCUMENT_EXTENSIONS.join(', ')}`, 400));
  }
  if (!DOCUMENT_MIME_TYPES.includes(file.mimetype)) {
    return cb(new AppError('Invalid file type detected', 400));
  }

  cb(null, true);
};

// Configure multer
const upload = multer({
  storage,
  fileFilter,
  limits: {
    // Documents only (Issue #43): the document cap.
    fileSize: maxDocumentBytes(),
    files: 1, // Single file upload
  },
});

// Single file upload middleware
export const uploadSingleFile = upload.single('file');

// Error handling middleware for multer errors
export const handleUploadError = (error: any, req: any, res: any, next: any) => {
  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return next(new AppError(`File too large. Maximum size is ${formatBytes(maxDocumentBytes())}`, 400));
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