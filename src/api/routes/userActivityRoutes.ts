import { Router } from 'express';
import { getLoginHistory, getAllActivity } from '../controllers/userActivityController';
import { validateAuth0Token, requireAuth } from '../middlewares/auth';

const router = Router();

/**
 * @route   GET /api/user/login-history
 * @desc    Get login history for the authenticated user
 * @access  Private
 */
router.get('/login-history', validateAuth0Token, requireAuth, getLoginHistory);

/**
 * @route   GET /api/user/activity
 * @desc    Get all activity for the authenticated user
 * @access  Private
 */
router.get('/activity', validateAuth0Token, requireAuth, getAllActivity);

export default router;
