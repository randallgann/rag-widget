/**
 * URL Source Routes
 * Routes for URL content crawling feature
 */

import { Router } from 'express';
import { validateAuth0Token, requireAuth } from '../middlewares/auth';
import {
  getUrlSources,
  addUrl,
  addBulkUrls,
  getUrlSourceById,
  deleteUrlSource,
  recrawlUrlSource,
  getUrlStats,
} from '../controllers/urlSourceController';

const router = Router({ mergeParams: true }); // mergeParams to access widgetId from parent router

/**
 * @route   GET /api/widgets/:widgetId/urls
 * @desc    Get all URL sources for a widget
 * @access  Private
 * @query   status, limit, offset
 */
router.get('/', validateAuth0Token, requireAuth, getUrlSources);

/**
 * @route   POST /api/widgets/:widgetId/urls
 * @desc    Add a URL to a widget
 * @access  Private
 * @body    url, crawlDepth (optional)
 */
router.post('/', validateAuth0Token, requireAuth, addUrl);

/**
 * @route   POST /api/widgets/:widgetId/urls/bulk
 * @desc    Add multiple URLs to a widget
 * @access  Private
 * @body    urls (array), crawlDepth (optional)
 */
router.post('/bulk', validateAuth0Token, requireAuth, addBulkUrls);

/**
 * @route   GET /api/widgets/:widgetId/urls/stats
 * @desc    Get processing stats for a widget's URLs
 * @access  Private
 */
router.get('/stats', validateAuth0Token, requireAuth, getUrlStats);

/**
 * @route   GET /api/widgets/:widgetId/urls/:urlId
 * @desc    Get a single URL source
 * @access  Private
 */
router.get('/:urlId', validateAuth0Token, requireAuth, getUrlSourceById);

/**
 * @route   DELETE /api/widgets/:widgetId/urls/:urlId
 * @desc    Delete a URL source
 * @access  Private
 */
router.delete('/:urlId', validateAuth0Token, requireAuth, deleteUrlSource);

/**
 * @route   POST /api/widgets/:widgetId/urls/:urlId/recrawl
 * @desc    Recrawl a URL source
 * @access  Private
 */
router.post('/:urlId/recrawl', validateAuth0Token, requireAuth, recrawlUrlSource);

export default router;
