import { Router } from 'express';
import { validateAuth0Token, requireAuth } from '../middlewares/auth';
import { getOverview } from '../controllers/overviewController';

const router = Router();

/**
 * @route   GET /api/overview
 * @desc    The unified ownership surface (KC-20): the user's knowledge contexts, each with its
 *          channel and that channel's widgets, plus standalone widgets and top-level counts.
 *          Takes NO parameters — everything is scoped to the resolved Auth0 subject.
 * @access  Private
 */
router.get('/', validateAuth0Token, requireAuth, getOverview);

export default router;
