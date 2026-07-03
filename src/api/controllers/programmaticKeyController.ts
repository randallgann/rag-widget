import { Request, Response, NextFunction } from 'express';
import { AppError } from '../middlewares/errorHandler';
import { programmaticApiKeyService } from '../../services/programmaticApiKey/programmaticApiKeyService';
import { createLogger } from '../../utils/logger';

const logger = createLogger('PROGRAMMATIC KEYS');

/**
 * Dashboard management of programmatic /v1 API keys (Auth0-session surface).
 * The full key is returned exactly once, at creation; afterwards only the
 * masked key_prefix is ever shown.
 */

/**
 * POST /api/keys — mint a new key (show-once)
 */
export const createKey = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.resolvedUser!.id;
    const {
      name,
      scopes,
      allChannels,
      channelIds,
      tokenBudgetPeriod,
      rateLimitPerMinute,
      expiresAt
    } = req.body || {};

    let parsedExpiresAt: Date | null = null;
    if (expiresAt !== undefined && expiresAt !== null) {
      parsedExpiresAt = new Date(expiresAt);
      if (Number.isNaN(parsedExpiresAt.getTime())) {
        throw new AppError('expiresAt must be a valid ISO date-time', 400);
      }
      if (parsedExpiresAt.getTime() <= Date.now()) {
        throw new AppError('expiresAt must be in the future', 400);
      }
    }

    const result = await programmaticApiKeyService.createKey({
      userId,
      name,
      scopes,
      allChannels: allChannels === true,
      channelIds: Array.isArray(channelIds) ? channelIds : [],
      tokenBudgetPeriod: tokenBudgetPeriod ?? null,
      rateLimitPerMinute: rateLimitPerMinute ?? 60,
      expiresAt: parsedExpiresAt,
      ip: req.ip
    });

    logger.info(`User ${userId} created programmatic key ${result.apiKey.id}`);

    res.status(201).json({
      status: 'success',
      data: {
        // Shown ONCE — never retrievable again
        key: result.plaintextKey,
        apiKey: {
          id: result.apiKey.id,
          name: result.apiKey.name,
          keyPrefix: result.apiKey.keyPrefix,
          scopes: result.apiKey.scopes,
          allChannels: result.apiKey.allChannels,
          channelIds: result.channelIds,
          tokenBudgetPeriod: result.apiKey.tokenBudgetPeriod,
          rateLimitPerMinute: result.apiKey.rateLimitPerMinute,
          isActive: result.apiKey.isActive,
          expiresAt: result.apiKey.expiresAt,
          createdAt: result.apiKey.createdAt
        }
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/keys — list the user's keys (masked)
 */
export const listKeys = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.resolvedUser!.id;
    const keys = await programmaticApiKeyService.listKeys(userId);
    res.json({
      status: 'success',
      data: { keys }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * DELETE /api/keys/:id — revoke a key
 */
export const revokeKey = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.resolvedUser!.id;
    const apiKey = await programmaticApiKeyService.revokeKey(userId, req.params.id, req.ip);
    res.json({
      status: 'success',
      message: 'API key revoked',
      data: {
        apiKey: {
          id: apiKey.id,
          keyPrefix: apiKey.keyPrefix,
          isActive: apiKey.isActive
        }
      }
    });
  } catch (error) {
    next(error);
  }
};
