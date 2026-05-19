import { Router } from 'express';
import { requestStudioAccess } from '../controllers/studioAccessRequestController';
import { validateAuth0Token, requireAuth } from '../middlewares/auth';

const router = Router();

/**
 * @route   POST /api/studio-access-request
 * @desc    Log a Creator-surface user's interest in upgrading to Studio features
 * @access  Private
 */
router.post('/', validateAuth0Token, requireAuth, requestStudioAccess);

export default router;
