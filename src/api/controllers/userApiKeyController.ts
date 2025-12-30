import { Request, Response, NextFunction } from 'express';
import { AppError } from '../middlewares/errorHandler';
import { logger } from '../../config/logger';
import { userService } from '../../services/userService';
import { userApiKeyService } from '../../services/userApiKeyService';
import { AIProvider } from '../../db/models/UserApiKey';

const VALID_PROVIDERS: AIProvider[] = ['openai', 'google', 'anthropic', 'xai'];

/**
 * Create a new API key for a provider
 * @route POST /api/user-keys
 */
export const createUserApiKey = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { provider, apiKey, keyName } = req.body;

    if (!provider || !apiKey) {
      throw new AppError('Provider and API key are required', 400);
    }

    if (!VALID_PROVIDERS.includes(provider)) {
      throw new AppError(`Invalid provider. Must be one of: ${VALID_PROVIDERS.join(', ')}`, 400);
    }

    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    const key = await userApiKeyService.createKey({
      userId: user.id,
      provider,
      apiKey,
      keyName,
    });

    logger.info('User API key created', {
      keyId: key.id,
      provider,
      userId: user.id,
      validationStatus: key.validationStatus,
    });

    return res.status(201).json({
      success: true,
      data: {
        id: key.id,
        provider: key.provider,
        keyName: key.keyName,
        validationStatus: key.validationStatus,
        createdAt: key.createdAt,
      },
    });
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    logger.error('Create user API key error:', error);
    if (error instanceof AppError) {
      next(error);
    } else {
      next(new AppError(errorMessage, 400));
    }
  }
};

/**
 * List all API keys for the authenticated user
 * @route GET /api/user-keys
 */
export const listUserApiKeys = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    const keys = await userApiKeyService.listUserKeys(user.id);

    return res.status(200).json({
      success: true,
      data: keys,
    });
  } catch (error) {
    logger.error('List user API keys error:', error);
    next(error);
  }
};

/**
 * Get key status for a specific provider
 * @route GET /api/user-keys/:provider
 */
export const getUserApiKeyStatus = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { provider } = req.params;

    if (!VALID_PROVIDERS.includes(provider as AIProvider)) {
      throw new AppError(`Invalid provider. Must be one of: ${VALID_PROVIDERS.join(', ')}`, 400);
    }

    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    const hasKey = await userApiKeyService.hasKeyForProvider(user.id, provider as AIProvider);

    return res.status(200).json({
      success: true,
      data: { hasKey },
    });
  } catch (error) {
    logger.error('Get user API key status error:', error);
    next(error);
  }
};

/**
 * Get all provider statuses for the user
 * @route GET /api/user-keys/providers/status
 */
export const getProviderStatuses = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    const statuses = await userApiKeyService.getProviderStatuses(user.id);

    return res.status(200).json({
      success: true,
      data: statuses,
    });
  } catch (error) {
    logger.error('Get provider statuses error:', error);
    next(error);
  }
};

/**
 * Delete an API key
 * @route DELETE /api/user-keys/:keyId
 */
export const deleteUserApiKey = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { keyId } = req.params;

    if (!keyId) {
      throw new AppError('Key ID is required', 400);
    }

    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    await userApiKeyService.deleteKey(user.id, keyId);

    logger.info('User API key deleted', {
      keyId,
      userId: user.id,
    });

    return res.status(200).json({
      success: true,
      message: 'API key deleted successfully',
    });
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    logger.error('Delete user API key error:', error);
    if (error instanceof AppError) {
      next(error);
    } else {
      next(new AppError(errorMessage, 400));
    }
  }
};

/**
 * Re-validate an API key
 * @route POST /api/user-keys/:keyId/validate
 */
export const revalidateUserApiKey = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { keyId } = req.params;

    if (!keyId) {
      throw new AppError('Key ID is required', 400);
    }

    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    const result = await userApiKeyService.revalidateKey(user.id, keyId);

    logger.info('User API key revalidated', {
      keyId,
      userId: user.id,
      isValid: result.isValid,
    });

    return res.status(200).json({
      success: true,
      data: {
        isValid: result.isValid,
        error: result.error,
      },
    });
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    logger.error('Revalidate user API key error:', error);
    if (error instanceof AppError) {
      next(error);
    } else {
      next(new AppError(errorMessage, 400));
    }
  }
};

/**
 * Get decrypted API key for internal service use
 * This endpoint is protected and only accessible by internal services
 * @route GET /api/user-keys/:provider/decrypted
 */
export const getDecryptedUserApiKey = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Check for internal service header
    const internalService = req.headers['x-internal-service'];
    if (!internalService || internalService !== 'chat-copilot') {
      throw new AppError('Unauthorized - internal service access only', 403);
    }

    const { provider } = req.params;
    const { userId } = req.query;

    if (!userId || typeof userId !== 'string') {
      throw new AppError('User ID is required', 400);
    }

    if (!VALID_PROVIDERS.includes(provider as AIProvider)) {
      throw new AppError(`Invalid provider. Must be one of: ${VALID_PROVIDERS.join(', ')}`, 400);
    }

    const apiKey = await userApiKeyService.getDecryptedKey(userId, provider as AIProvider);

    if (!apiKey) {
      return res.status(404).json({
        success: false,
        error: 'No API key found for this provider',
      });
    }

    return res.status(200).json({
      success: true,
      data: { apiKey },
    });
  } catch (error) {
    logger.error('Get decrypted user API key error:', error);
    next(error);
  }
};
