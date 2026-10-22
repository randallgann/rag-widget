import { Router } from 'express';
import { validateAuth0Token, requireAuth } from '../middlewares/auth';
import { uploadSingleFile, handleUploadError } from '../middlewares/upload';
import {
  uploadFile,
  getUserUploads,
  getUploadById,
  deleteUpload,
  startProcessing,
  quoteProcessing,
  getProcessingStatus,
  searchUploads,
  getUploadStats,
} from '../controllers/uploadController';

const router = Router();

/**
 * @route   POST /api/uploads
 * @desc    Upload a new file
 * @access  Private
 */
router.post('/', 
  validateAuth0Token, 
  requireAuth, 
  uploadSingleFile, 
  handleUploadError, 
  uploadFile
);

/**
 * @route   GET /api/uploads
 * @desc    Get user's uploads
 * @access  Private
 * @query   folderId, status, limit, offset
 */
router.get('/', validateAuth0Token, requireAuth, getUserUploads);

/**
 * @route   GET /api/uploads/search
 * @desc    Search user's uploads
 * @access  Private
 * @query   q (search query)
 */
router.get('/search', validateAuth0Token, requireAuth, searchUploads);

/**
 * @route   GET /api/uploads/stats
 * @desc    Get upload statistics for user
 * @access  Private
 */
router.get('/stats', validateAuth0Token, requireAuth, getUploadStats);

/**
 * @route   GET /api/uploads/:id
 * @desc    Get upload by ID
 * @access  Private
 */
router.get('/:id', validateAuth0Token, requireAuth, getUploadById);

/**
 * @route   DELETE /api/uploads/:id
 * @desc    Delete an upload
 * @access  Private
 */
router.delete('/:id', validateAuth0Token, requireAuth, deleteUpload);

/**
 * @route   POST /api/uploads/:id/quote
 * @desc    Price processing an upload (Issue #34: media is charged by length; documents are free)
 * @access  Private
 * @body    modelType
 */
router.post('/:id/quote', validateAuth0Token, requireAuth, quoteProcessing);

/**
 * @route   POST /api/uploads/:id/process
 * @desc    Start processing an upload; media is debited the quoted price first
 * @access  Private
 * @body    modelType, speakerDiarization, customVocabulary, quote_id (media)
 */
router.post('/:id/process', validateAuth0Token, requireAuth, startProcessing);

/**
 * @route   GET /api/uploads/:id/status
 * @desc    Get processing status for an upload
 * @access  Private
 */
router.get('/:id/status', validateAuth0Token, requireAuth, getProcessingStatus);

export default router;