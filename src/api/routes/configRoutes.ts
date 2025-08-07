import { Router } from 'express';
import { getConfig } from '../controllers/configController';

const router = Router();

/**
 * @route GET /api/config
 * @desc Get application configuration
 * @access Public (no auth required for basic config)
 */
router.get('/', getConfig);

export default router;