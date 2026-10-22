import { Request, Response, NextFunction } from 'express';
import { AppError } from '../middlewares/errorHandler';
import { programmaticApiKeyService } from '../../services/programmaticApiKey/programmaticApiKeyService';
import { createLogger } from '../../utils/logger';
import { microsToUsdString, usdToMicros } from '../../services/pricing/pricingService';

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
      budgetUsd,
      rateLimitPerMinute,
      expiresAt
    } = req.body || {};

    // The per-key period cap is set in dollars (Issue #34: no customer-facing tokens).
    let budgetUsdMicrosPeriod: number | null = null;
    if (budgetUsd !== undefined && budgetUsd !== null && budgetUsd !== '') {
      try {
        budgetUsdMicrosPeriod = usdToMicros(String(budgetUsd), 'budgetUsd');
      } catch (error: any) {
        throw new AppError(error.message, 400);
      }
    }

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
      budgetUsdMicrosPeriod,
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
          budgetUsd: result.apiKey.budgetUsdMicrosPeriod === null ? null : microsToUsdString(result.apiKey.budgetUsdMicrosPeriod),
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
