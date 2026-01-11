import { Request, Response, NextFunction } from 'express';
import { AppError } from '../middlewares/errorHandler';
import { logger } from '../../config/logger';
import { userService } from '../../services/userService';
import ApiKey from '../../db/models/ApiKey';
import Widget from '../../db/models/Widget';
import Channel from '../../db/models/Channel';

/**
 * Get all API keys for the authenticated user
 * @route GET /api/api-keys
 */
export const getAllApiKeys = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Get all API keys for this user with widget info
    const apiKeys = await ApiKey.findAll({
      where: { userId: user.id },
      attributes: [
        'id',
        'widgetId',
        'keyPrefix',
        'name',
        'allowedDomains',
        'rateLimitPerMinute',
        'tokenLimitDaily',
        'isActive',
        'lastUsedAt',
        'expiresAt',
        'createdAt',
        'updatedAt'
      ],
      order: [['createdAt', 'DESC']]
    });

    // Get widget names for display
    const widgetIds = [...new Set(apiKeys.map(k => k.widgetId))];
    const widgets = await Widget.findAll({
      where: { id: widgetIds },
      attributes: ['id', 'name', 'channelId']
    });

    const widgetMap = new Map(widgets.map(w => [w.id, w]));

    const formattedKeys = apiKeys.map(key => ({
      ...key.toJSON(),
      widget: widgetMap.get(key.widgetId) || null
    }));

    return res.status(200).json({
      status: 'success',
      data: {
        apiKeys: formattedKeys
      }
    });
  } catch (error) {
    logger.error('Get all API keys error:', error);
    next(error);
  }
};

/**
 * Get API keys for a specific widget
 * @route GET /api/widgets/:widgetId/api-keys
 */
export const getWidgetApiKeys = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { widgetId } = req.params;

    if (!widgetId) {
      throw new AppError('Widget ID is required', 400);
    }

    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Verify widget belongs to user via channel or directly
    const widget = await Widget.findByPk(widgetId);
    if (!widget) {
      throw new AppError('Widget not found', 404);
    }

    // Check ownership: either via userId directly or via channel
    if (widget.userId) {
      if (widget.userId !== user.id) {
        throw new AppError('Widget not found or unauthorized', 404);
      }
    } else if (widget.channelId) {
      const channel = await Channel.findByPk(widget.channelId);
      if (!channel || channel.userId !== user.id) {
        throw new AppError('Widget not found or unauthorized', 404);
      }
    } else {
      throw new AppError('Widget not found or unauthorized', 404);
    }

    // Get API keys for this widget
    const apiKeys = await ApiKey.findAll({
      where: { widgetId },
      attributes: [
        'id',
        'keyPrefix',
        'name',
        'allowedDomains',
        'rateLimitPerMinute',
        'tokenLimitDaily',
        'isActive',
        'lastUsedAt',
        'expiresAt',
        'createdAt',
        'updatedAt'
      ],
      order: [['createdAt', 'DESC']]
    });

    return res.status(200).json({
      status: 'success',
      data: {
        apiKeys: apiKeys.map(k => k.toJSON())
      }
    });
  } catch (error) {
    logger.error('Get widget API keys error:', error);
    next(error);
  }
};

/**
 * Create a new API key
 * @route POST /api/widgets/:widgetId/api-keys
 */
export const createApiKey = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { widgetId } = req.params;
    const { name, allowedDomains, rateLimitPerMinute, tokenLimitDaily, expiresAt } = req.body;

    if (!widgetId) {
      throw new AppError('Widget ID is required', 400);
    }

    if (!name || typeof name !== 'string' || name.trim().length === 0) {
      throw new AppError('API key name is required', 400);
    }

    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Verify widget belongs to user via channel or directly
    const widget = await Widget.findByPk(widgetId);
    if (!widget) {
      throw new AppError('Widget not found', 404);
    }

    // Check ownership: either via userId directly or via channel
    if (widget.userId) {
      if (widget.userId !== user.id) {
        throw new AppError('Widget not found or unauthorized', 404);
      }
    } else if (widget.channelId) {
      const channel = await Channel.findByPk(widget.channelId);
      if (!channel || channel.userId !== user.id) {
        throw new AppError('Widget not found or unauthorized', 404);
      }
    } else {
      throw new AppError('Widget not found or unauthorized', 404);
    }

    // Generate the API key
    const { key, keyHash, keyPrefix } = await ApiKey.generateKey();

    // Create the API key record
    const apiKey = await ApiKey.create({
      widgetId,
      userId: user.id,
      keyHash,
      keyPrefix,
      name: name.trim(),
      allowedDomains: allowedDomains || [],
      rateLimitPerMinute: rateLimitPerMinute || 100,
      tokenLimitDaily: tokenLimitDaily || 10000,
      expiresAt: expiresAt ? new Date(expiresAt) : null
    });

    logger.info('API key created', {
      keyId: apiKey.id,
      widgetId,
      userId: user.id
    });

    // Return the key only once - it won't be shown again
    return res.status(201).json({
      status: 'success',
      data: {
        apiKey: {
          id: apiKey.id,
          keyPrefix: apiKey.keyPrefix,
          name: apiKey.name,
          allowedDomains: apiKey.allowedDomains,
          rateLimitPerMinute: apiKey.rateLimitPerMinute,
          tokenLimitDaily: apiKey.tokenLimitDaily,
          isActive: apiKey.isActive,
          expiresAt: apiKey.expiresAt,
          createdAt: apiKey.createdAt
        },
        // IMPORTANT: The full key is only returned once
        key
      },
      message: 'API key created. Save this key securely - it will not be shown again.'
    });
  } catch (error) {
    logger.error('Create API key error:', error);
    next(error);
  }
};

/**
 * Update an API key
 * @route PUT /api/api-keys/:id
 */
export const updateApiKey = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { id } = req.params;
    const { name, allowedDomains, rateLimitPerMinute, tokenLimitDaily, isActive, expiresAt } = req.body;

    if (!id) {
      throw new AppError('API key ID is required', 400);
    }

    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Find the API key
    const apiKey = await ApiKey.findOne({
      where: {
        id,
        userId: user.id
      }
    });

    if (!apiKey) {
      throw new AppError('API key not found', 404);
    }

    // Update fields that are provided
    const updates: Partial<ApiKey> = {};
    if (name !== undefined) updates.name = name.trim();
    if (allowedDomains !== undefined) updates.allowedDomains = allowedDomains;
    if (rateLimitPerMinute !== undefined) updates.rateLimitPerMinute = rateLimitPerMinute;
    if (tokenLimitDaily !== undefined) updates.tokenLimitDaily = tokenLimitDaily;
    if (isActive !== undefined) updates.isActive = isActive;
    if (expiresAt !== undefined) updates.expiresAt = expiresAt ? new Date(expiresAt) : null;

    await apiKey.update(updates);

    logger.info('API key updated', {
      keyId: apiKey.id,
      updates: Object.keys(updates)
    });

    return res.status(200).json({
      status: 'success',
      data: {
        apiKey: {
          id: apiKey.id,
          keyPrefix: apiKey.keyPrefix,
          name: apiKey.name,
          allowedDomains: apiKey.allowedDomains,
          rateLimitPerMinute: apiKey.rateLimitPerMinute,
          tokenLimitDaily: apiKey.tokenLimitDaily,
          isActive: apiKey.isActive,
          expiresAt: apiKey.expiresAt,
          lastUsedAt: apiKey.lastUsedAt,
          createdAt: apiKey.createdAt,
          updatedAt: apiKey.updatedAt
        }
      }
    });
  } catch (error) {
    logger.error('Update API key error:', error);
    next(error);
  }
};

/**
 * Revoke (deactivate) an API key
 * @route POST /api/api-keys/:id/revoke
 */
export const revokeApiKey = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { id } = req.params;

    if (!id) {
      throw new AppError('API key ID is required', 400);
    }

    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Find the API key
    const apiKey = await ApiKey.findOne({
      where: {
        id,
        userId: user.id
      }
    });

    if (!apiKey) {
      throw new AppError('API key not found', 404);
    }

    // Deactivate the key
    await apiKey.update({ isActive: false });

    logger.info('API key revoked', {
      keyId: apiKey.id,
      userId: user.id
    });

    return res.status(200).json({
      status: 'success',
      message: 'API key revoked successfully'
    });
  } catch (error) {
    logger.error('Revoke API key error:', error);
    next(error);
  }
};

/**
 * Regenerate an API key (creates new key, keeps settings)
 * @route POST /api/api-keys/:id/regenerate
 */
export const regenerateApiKey = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { id } = req.params;

    if (!id) {
      throw new AppError('API key ID is required', 400);
    }

    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Find the API key
    const apiKey = await ApiKey.findOne({
      where: {
        id,
        userId: user.id
      }
    });

    if (!apiKey) {
      throw new AppError('API key not found', 404);
    }

    // Generate a new key
    const { key, keyHash, keyPrefix } = await ApiKey.generateKey();

    // Update the key hash
    await apiKey.update({
      keyHash,
      keyPrefix,
      isActive: true // Reactivate if it was revoked
    });

    logger.info('API key regenerated', {
      keyId: apiKey.id,
      userId: user.id
    });

    return res.status(200).json({
      status: 'success',
      data: {
        apiKey: {
          id: apiKey.id,
          keyPrefix: apiKey.keyPrefix,
          name: apiKey.name,
          allowedDomains: apiKey.allowedDomains,
          rateLimitPerMinute: apiKey.rateLimitPerMinute,
          tokenLimitDaily: apiKey.tokenLimitDaily,
          isActive: apiKey.isActive,
          expiresAt: apiKey.expiresAt,
          createdAt: apiKey.createdAt,
          updatedAt: apiKey.updatedAt
        },
        // IMPORTANT: The full key is only returned once
        key
      },
      message: 'API key regenerated. Save this key securely - it will not be shown again.'
    });
  } catch (error) {
    logger.error('Regenerate API key error:', error);
    next(error);
  }
};

/**
 * Delete an API key permanently
 * @route DELETE /api/api-keys/:id
 */
export const deleteApiKey = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { id } = req.params;

    if (!id) {
      throw new AppError('API key ID is required', 400);
    }

    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Find and delete the API key
    const apiKey = await ApiKey.findOne({
      where: {
        id,
        userId: user.id
      }
    });

    if (!apiKey) {
      throw new AppError('API key not found', 404);
    }

    await apiKey.destroy();

    logger.info('API key deleted', {
      keyId: id,
      userId: user.id
    });

    return res.status(200).json({
      status: 'success',
      message: 'API key deleted successfully'
    });
  } catch (error) {
    logger.error('Delete API key error:', error);
    next(error);
  }
};
