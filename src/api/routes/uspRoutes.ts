import { Router } from 'express';
import { getUSP, toggleUSP, regenerateUSP, getUSPAnalytics } from '../controllers/uspController';
import { validateAuth0Token, requireAuth } from '../middlewares/auth';

const router = Router();

// All routes require authentication
router.use(validateAuth0Token);
router.use(requireAuth);

// GET /api/widgets/:widgetId/usp - Get USP settings and current USP
router.get('/:widgetId/usp', getUSP);

// PUT /api/widgets/:widgetId/usp - Toggle USP feature and update settings
router.put('/:widgetId/usp', toggleUSP);

// POST /api/widgets/:widgetId/usp/regenerate - Manually regenerate USP
router.post('/:widgetId/usp/regenerate', regenerateUSP);

// GET /api/widgets/:widgetId/usp/analytics - Get USP analytics
router.get('/:widgetId/usp/analytics', getUSPAnalytics);

export default router;
