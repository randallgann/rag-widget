import { Router } from 'express';
import { getKbStats } from '../controllers/kbStatsController';

const router = Router();

/**
 * @route   GET /api/internal/kb-stats
 * @desc    Get knowledge-base statistics (count/title/recency) for internal service use.
 *          Returns scoped count, title matches, or recency data for a (userId, contextId) pair.
 * @access  Internal (X-Internal-Service: chat-copilot header required — controller enforces)
 */
router.get('/kb-stats', getKbStats);

export default router;
