import { Router } from 'express';
import { validateAuth0Token, requireAuth } from '../middlewares/auth';
import {
  getWidgets,
  getWidget,
  createWidget,
  updateWidget,
  deleteWidget,
  getEmbedCode,
  // Widget-centric endpoints (Phase 4)
  createWidgetCentric,
  getWidgetsCentric,
  getWidgetCentric,
  deleteWidgetCentric,
  initializeKernel,
  getKernelStatus
} from '../controllers/widgetController';
import { getWidgetBilling, updateWidgetBilling } from '../controllers/widgetBillingController';
import {
  listContent,
  getContent,
  addYouTube,
  addUpload,
  addUrl,
  deleteContent,
  retryContent,
  quoteWidgetContent
} from '../controllers/contentController';

const router = Router();

/**
 * @route   GET /api/widgets
 * @desc    Get all widgets for the authenticated user
 * @access  Private
 */
router.get('/', validateAuth0Token, requireAuth, getWidgets);

/**
 * @route   POST /api/widgets
 * @desc    Create a new widget
 * @access  Private
 */
router.post('/', validateAuth0Token, requireAuth, createWidget);

// ============================================================================
// Widget-Centric Routes (Phase 4)
// IMPORTANT: These routes MUST be defined BEFORE the /:id routes to prevent
// "centric" from being interpreted as a widget ID parameter.
// These routes support the new widget-centric architecture where widgets
// own kernels and content sources directly, without requiring a channel.
// ============================================================================

/**
 * @route   GET /api/widgets/centric
 * @desc    Get all widgets for user (widget-centric mode, userId-based ownership)
 * @access  Private
 */
router.get('/centric', validateAuth0Token, requireAuth, getWidgetsCentric);

/**
 * @route   POST /api/widgets/centric
 * @desc    Create a widget without channel dependency (widget-centric mode)
 * @access  Private
 */
router.post('/centric', validateAuth0Token, requireAuth, createWidgetCentric);

/**
 * @route   GET /api/widgets/centric/:id
 * @desc    Get a single widget with content (widget-centric mode)
 * @access  Private
 */
router.get('/centric/:id', validateAuth0Token, requireAuth, getWidgetCentric);

/**
 * @route   DELETE /api/widgets/centric/:id
 * @desc    Delete a widget with full cleanup (widget-centric mode)
 * @access  Private
 */
router.delete('/centric/:id', validateAuth0Token, requireAuth, deleteWidgetCentric);

// ============================================================================
// Legacy Widget Routes (channel-based)
// These routes use :id parameter and must come AFTER literal path routes
// ============================================================================

/**
 * @route   GET /api/widgets/:id
 * @desc    Get a widget by ID
 * @access  Private
 */
router.get('/:id', validateAuth0Token, requireAuth, getWidget);

/**
 * @route   GET /api/widgets/:id/embed-code
 * @desc    Get embed code for a widget
 * @access  Private
 */
router.get('/:id/embed-code', validateAuth0Token, requireAuth, getEmbedCode);

/**
 * @route   PUT /api/widgets/:id
 * @desc    Update a widget
 * @access  Private
 */
router.put('/:id', validateAuth0Token, requireAuth, updateWidget);

/**
 * @route   GET /api/widgets/:id/billing
 * @desc    The widget's daily cap, today's spend and whether it is paused (Issue #34 D6)
 * @access  Private
 */
router.get('/:id/billing', validateAuth0Token, requireAuth, getWidgetBilling);

/**
 * @route   PUT /api/widgets/:id/billing
 * @desc    Set the widget's daily cap in dollars ({dailyCapUsd}, null = the $1.00 default)
 * @access  Private
 */
router.put('/:id/billing', validateAuth0Token, requireAuth, updateWidgetBilling);

/**
 * @route   DELETE /api/widgets/:id
 * @desc    Delete a widget
 * @access  Private
 */
router.delete('/:id', validateAuth0Token, requireAuth, deleteWidget);

/**
 * @route   POST /api/widgets/:widgetId/kernel
 * @desc    Initialize kernel for a widget
 * @access  Private
 */
router.post('/:id/kernel', validateAuth0Token, requireAuth, initializeKernel);

/**
 * @route   GET /api/widgets/:widgetId/kernel/status
 * @desc    Get kernel status for a widget
 * @access  Private
 */
router.get('/:id/kernel/status', validateAuth0Token, requireAuth, getKernelStatus);

// ============================================================================
// Content Management Routes (nested under widget)
// ============================================================================

/**
 * @route   GET /api/widgets/:widgetId/content
 * @desc    List all content sources for a widget
 * @access  Private
 */
router.get('/:widgetId/content', validateAuth0Token, requireAuth, listContent);

/**
 * @route   GET /api/widgets/:widgetId/content/:contentId
 * @desc    Get a single content source
 * @access  Private
 */
router.get('/:widgetId/content/:contentId', validateAuth0Token, requireAuth, getContent);

/**
 * @route   POST /api/widgets/:widgetId/content/quote
 * @desc    Price adding or retrying content (Issue #34: YouTube and media are charged; nothing charged here)
 * @access  Private
 */
router.post('/:widgetId/content/quote', validateAuth0Token, requireAuth, quoteWidgetContent);

/**
 * @route   POST /api/widgets/:widgetId/content/youtube
 * @desc    Add a YouTube video (Issue #34: charged; body carries the quote_id)
 * @access  Private
 */
router.post('/:widgetId/content/youtube', validateAuth0Token, requireAuth, addYouTube);

/**
 * @route   POST /api/widgets/:widgetId/content/upload
 * @desc    Add an uploaded file to a widget
 * @access  Private
 */
router.post('/:widgetId/content/upload', validateAuth0Token, requireAuth, addUpload);

/**
 * @route   POST /api/widgets/:widgetId/content/url
 * @desc    Add a URL to crawl to a widget
 * @access  Private
 */
router.post('/:widgetId/content/url', validateAuth0Token, requireAuth, addUrl);

/**
 * @route   DELETE /api/widgets/:widgetId/content/:contentId
 * @desc    Delete a content source
 * @access  Private
 */
router.delete('/:widgetId/content/:contentId', validateAuth0Token, requireAuth, deleteContent);

/**
 * @route   POST /api/widgets/:widgetId/content/:contentId/retry
 * @desc    Retry processing a failed content source
 * @access  Private
 */
router.post('/:widgetId/content/:contentId/retry', validateAuth0Token, requireAuth, retryContent);

export default router;
