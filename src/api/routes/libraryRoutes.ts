import { Router } from 'express';
import { validateAuth0Token, requireAuth } from '../middlewares/auth';
import {
  getContentLibrary,
  getContentStats,
  searchContent,
} from '../controllers/libraryController';

const router = Router();

/**
 * @route   GET /api/library
 * @desc    Get unified content library (YouTube videos + uploads)
 * @access  Private
 * @query   sourceType, folderId, status, search, limit, offset, sortBy, sortOrder
 */
router.get('/', validateAuth0Token, requireAuth, getContentLibrary);

/**
 * @route   GET /api/library/stats
 * @desc    Get content statistics for user
 * @access  Private
 */
router.get('/stats', validateAuth0Token, requireAuth, getContentStats);

/**
 * @route   GET /api/library/search
 * @desc    Search across all content (YouTube + uploads)
 * @access  Private
 * @query   q (search query), sourceType
 */
router.get('/search', validateAuth0Token, requireAuth, searchContent);

export default router;