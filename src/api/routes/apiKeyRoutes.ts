import { Router } from 'express';
import { validateAuth0Token, requireAuth } from '../middlewares/auth';
import {
  getAllApiKeys,
  getWidgetApiKeys,
  createApiKey,
  updateApiKey,
  revokeApiKey,
  regenerateApiKey,
  deleteApiKey
} from '../controllers/apiKeyController';

const router = Router();

/**
 * @route   GET /api/api-keys
 * @desc    Get all API keys for the authenticated user
 * @access  Private
 */
router.get('/', validateAuth0Token, requireAuth, getAllApiKeys);

/**
 * @route   PUT /api/api-keys/:id
 * @desc    Update an API key (name, domains, limits, etc.)
 * @access  Private
 */
router.put('/:id', validateAuth0Token, requireAuth, updateApiKey);

/**
 * @route   POST /api/api-keys/:id/revoke
 * @desc    Revoke (deactivate) an API key
 * @access  Private
 */
router.post('/:id/revoke', validateAuth0Token, requireAuth, revokeApiKey);

/**
 * @route   POST /api/api-keys/:id/regenerate
 * @desc    Regenerate an API key (new key, same settings)
 * @access  Private
 */
router.post('/:id/regenerate', validateAuth0Token, requireAuth, regenerateApiKey);

/**
 * @route   DELETE /api/api-keys/:id
 * @desc    Delete an API key permanently
 * @access  Private
 */
router.delete('/:id', validateAuth0Token, requireAuth, deleteApiKey);

export default router;

// Widget-specific API key routes (to be mounted under /api/widgets)
export const widgetApiKeyRoutes = Router({ mergeParams: true });

/**
 * @route   GET /api/widgets/:widgetId/api-keys
 * @desc    Get all API keys for a specific widget
 * @access  Private
 */
widgetApiKeyRoutes.get('/', validateAuth0Token, requireAuth, getWidgetApiKeys);

/**
 * @route   POST /api/widgets/:widgetId/api-keys
 * @desc    Create a new API key for a widget
 * @access  Private
 */
widgetApiKeyRoutes.post('/', validateAuth0Token, requireAuth, createApiKey);

/**
 * @route   DELETE /api/widgets/:widgetId/api-keys/:id
 * @desc    Delete an API key for a specific widget
 * @access  Private
 */
widgetApiKeyRoutes.delete('/:id', validateAuth0Token, requireAuth, deleteApiKey);
