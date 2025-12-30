import { Router } from 'express';
import { validateAuth0Token, requireAuth } from '../middlewares/auth';
import {
  createUserApiKey,
  listUserApiKeys,
  getUserApiKeyStatus,
  getProviderStatuses,
  deleteUserApiKey,
  revalidateUserApiKey,
  getDecryptedUserApiKey,
} from '../controllers/userApiKeyController';

const router = Router();

/**
 * @route   GET /api/user-keys/providers/status
 * @desc    Get key status for all providers
 * @access  Private
 */
router.get('/providers/status', validateAuth0Token, requireAuth, getProviderStatuses);

/**
 * @route   POST /api/user-keys
 * @desc    Create a new API key for a provider
 * @access  Private
 */
router.post('/', validateAuth0Token, requireAuth, createUserApiKey);

/**
 * @route   GET /api/user-keys
 * @desc    List all API keys for the authenticated user
 * @access  Private
 */
router.get('/', validateAuth0Token, requireAuth, listUserApiKeys);

/**
 * @route   GET /api/user-keys/:provider
 * @desc    Get key status for a specific provider
 * @access  Private
 */
router.get('/:provider', validateAuth0Token, requireAuth, getUserApiKeyStatus);

/**
 * @route   GET /api/user-keys/:provider/decrypted
 * @desc    Get decrypted API key (internal service use only)
 * @access  Internal
 */
router.get('/:provider/decrypted', getDecryptedUserApiKey);

/**
 * @route   DELETE /api/user-keys/:keyId
 * @desc    Delete an API key
 * @access  Private
 */
router.delete('/:keyId', validateAuth0Token, requireAuth, deleteUserApiKey);

/**
 * @route   POST /api/user-keys/:keyId/validate
 * @desc    Re-validate an API key
 * @access  Private
 */
router.post('/:keyId/validate', validateAuth0Token, requireAuth, revalidateUserApiKey);

export default router;
