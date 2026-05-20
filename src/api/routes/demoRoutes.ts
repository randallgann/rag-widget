/**
 * demoRoutes.ts
 *
 * Public demo routes — no API key authentication required.
 * Per-IP rate limited to 10 requests per minute to mitigate DoS (T-17-DoS).
 *
 * Mount point: /api/v1/demo  (see src/app.ts)
 */

import { Router } from 'express';
import { createCustomRateLimiter } from '../middlewares/widgetRateLimiter';
import { pasteUrl } from '../controllers/demoController';

const router = Router();

// Per-IP rate limiter: 10 requests per minute (T-17-DoS mitigation)
const demoRateLimiter = createCustomRateLimiter(10, 60000);
router.use(demoRateLimiter);

/**
 * @route   POST /api/v1/demo/paste-url
 * @desc    Extract captions from a YouTube URL and create a demo widget
 * @access  Public (no API key required; per-IP rate limited)
 */
router.post('/paste-url', pasteUrl);

export default router;
