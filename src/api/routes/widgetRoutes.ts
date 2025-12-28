import { Router } from 'express';
import { validateAuth0Token, requireAuth } from '../middlewares/auth';
import {
  getWidgets,
  getWidget,
  createWidget,
  updateWidget,
  deleteWidget,
  getEmbedCode
} from '../controllers/widgetController';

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
 * @route   DELETE /api/widgets/:id
 * @desc    Delete a widget
 * @access  Private
 */
router.delete('/:id', validateAuth0Token, requireAuth, deleteWidget);

export default router;
