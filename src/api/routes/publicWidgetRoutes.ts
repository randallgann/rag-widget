import { Router } from 'express';
import {
  queryWidget,
  getWidgetConfig,
  createWidgetSession,
  sendWidgetMessage
} from '../controllers/publicWidgetController';
import { apiKeyAuth, validateOrigin } from '../middlewares/apiKeyAuth';
import { widgetRateLimiter } from '../middlewares/widgetRateLimiter';

const router = Router();

// All public widget routes require API key authentication
router.use(apiKeyAuth);

// Optionally validate origin (domain whitelisting)
router.use(validateOrigin);

// Apply rate limiting
router.use(widgetRateLimiter);

/**
 * @route   GET /api/v1/widget/:widgetId/config
 * @desc    Get widget configuration (branding, greeting, etc.)
 * @access  Public (API Key required)
 */
router.get('/:widgetId/config', getWidgetConfig);

/**
 * @route   POST /api/v1/widget/:widgetId/query
 * @desc    One-shot query against widget's knowledge base (no session)
 * @access  Public (API Key required)
 */
router.post('/:widgetId/query', queryWidget);

/**
 * @route   POST /api/v1/widget/:widgetId/sessions
 * @desc    Create a new chat session for the widget
 * @access  Public (API Key required)
 */
router.post('/:widgetId/sessions', createWidgetSession);

/**
 * @route   POST /api/v1/widget/:widgetId/sessions/:sessionId/messages
 * @desc    Send a message in an existing session (with streaming response)
 * @access  Public (API Key required)
 */
router.post('/:widgetId/sessions/:sessionId/messages', sendWidgetMessage);

export default router;
