import { Router } from 'express';
import { validateAuth0Token, requireAuth } from '../middlewares/auth';
import { getUserCollections } from '../controllers/collectionController';

const router = Router();

/**
 * @route   GET /api/collections
 * @desc    Get the API collections (kind = 'collection') for the authenticated user
 * @access  Private
 */
router.get('/', validateAuth0Token, requireAuth, getUserCollections);

export default router;
