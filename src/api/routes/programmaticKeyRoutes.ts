import { Router } from 'express';
import { validateAuth0Token, requireAuth } from '../middlewares/auth';
import { resolveUserFromAuth0 } from '../middlewares/userResolver';
import { createKey, listKeys, revokeKey } from '../controllers/programmaticKeyController';

/**
 * Dashboard CRUD for programmatic /v1 API keys.
 * Uses the existing Auth0-JWT user auth — key HOLDERS authenticate against
 * /v1 with X-API-Key instead (see v1Routes).
 */
const router = Router();

router.use(validateAuth0Token, requireAuth, resolveUserFromAuth0);

/**
 * @route   POST /api/keys
 * @desc    Create a programmatic API key (full key shown once)
 * @access  Private
 */
router.post('/', createKey);

/**
 * @route   GET /api/keys
 * @desc    List the authenticated user's programmatic keys (masked)
 * @access  Private
 */
router.get('/', listKeys);

/**
 * @route   DELETE /api/keys/:id
 * @desc    Revoke a programmatic API key
 * @access  Private
 */
router.delete('/:id', revokeKey);

export default router;
