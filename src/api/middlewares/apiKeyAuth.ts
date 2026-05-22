import { Request, Response, NextFunction } from 'express';
import { AppError } from './errorHandler';
import { logger } from '../../config/logger';
import ApiKey from '../../db/models/ApiKey';
import Widget from '../../db/models/Widget';
import Channel from '../../db/models/Channel';

// Extend Express Request to include widget context
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      apiKey?: ApiKey;
      widget?: Widget;
      channel?: Channel;
      widgetUserId?: string;
    }
  }
}

/**
 * Middleware to validate API keys for public widget endpoints
 * Expects: X-API-Key header
 * Sets: req.apiKey, req.widget, req.channel on success
 *
 * Demo bypass: if the widget at req.params.widgetId has is_demo=true and
 * status=active in the DB, the request is allowed through without a key.
 * isDemo is ALWAYS read from the DB row — never from req.body or req.query.
 */
export const apiKeyAuth = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const apiKeyHeader = req.headers['x-api-key'];

    // ========= is_demo BYPASS =========
    // Check before throwing 401: if the target widget is a demo widget, allow
    // anonymous access without an API key. widgetId is from the route param
    // (set by publicWidgetRoutes: /:widgetId/...). We load the widget from DB to
    // verify isDemo — never trust req.body / req.query for this decision.
    if (!apiKeyHeader) {
      // NOTE: apiKeyAuth runs as router-level middleware (`router.use(apiKeyAuth)`),
      // so Express has NOT yet populated route params like :widgetId here. Fall back
      // to parsing the widget id from the URL. Public widget routes are mounted at
      // /api/v1/widget/:widgetId/... (see publicWidgetRoutes).
      let widgetId = req.params.widgetId as string | undefined;
      if (!widgetId) {
        const m = req.originalUrl.match(/\/widget\/([^/?#]+)/);
        if (m) widgetId = decodeURIComponent(m[1]);
      }
      if (widgetId) {
        const widget = await Widget.findByPk(widgetId);
        if (widget && widget.isDemo && widget.status === 'active') {
          // Check expiry
          if (widget.expiresAt && widget.expiresAt < new Date()) {
            // Fire-and-forget lazy cleanup
            import('../../services/demo/demoWidgetService')
              .then(({ cleanupExpiredWidget }) => cleanupExpiredWidget(widget.id))
              .catch((err: any) => {
                logger.warn('Failed to trigger demo widget cleanup', { widgetId: widget.id, error: err?.message });
              });
            return next(new AppError('Demo widget has expired', 410));
          }
          // Grant access on the demo path
          req.widget = widget;
          req.apiKey = null as any; // demo path has no API key
          req.widgetUserId = widget.userId || undefined;
          logger.debug('Demo widget bypass granted', { widgetId: widget.id });
          return next();
        }
      }
      // Not a demo widget (or no widgetId) — fall through to regular 401
      throw new AppError('API key required in X-API-Key header', 401);
    }
    // ========= END is_demo BYPASS =========

    if (typeof apiKeyHeader !== 'string') {
      throw new AppError('API key required in X-API-Key header', 401);
    }

    // Validate key format
    if (!apiKeyHeader.startsWith('rw_live_')) {
      throw new AppError('Invalid API key format', 401);
    }

    // Find all active API keys and verify against the provided key
    // We need to check against all keys since we can't look up by the key directly
    // (it's hashed with bcrypt, not a deterministic hash)
    const activeKeys = await ApiKey.findAll({
      where: { isActive: true }
    });

    let matchedKey: ApiKey | null = null;

    for (const key of activeKeys) {
      const isMatch = await ApiKey.verifyKey(apiKeyHeader, key.keyHash);
      if (isMatch) {
        matchedKey = key;
        break;
      }
    }

    if (!matchedKey) {
      logger.warn('Invalid API key attempted', {
        keyPrefix: apiKeyHeader.substring(0, 16) + '...'
      });
      throw new AppError('Invalid API key', 401);
    }

    // Check if key is valid (active, not expired)
    if (!matchedKey.isValid()) {
      logger.warn('Expired or inactive API key used', {
        keyId: matchedKey.id,
        isActive: matchedKey.isActive,
        expiresAt: matchedKey.expiresAt
      });
      throw new AppError('API key is expired or inactive', 401);
    }

    // Get the associated widget
    const widget = await Widget.findByPk(matchedKey.widgetId);
    if (!widget || widget.status !== 'active') {
      logger.warn('API key references invalid or inactive widget', {
        keyId: matchedKey.id,
        widgetId: matchedKey.widgetId
      });
      throw new AppError('Widget not found or inactive', 404);
    }

    // Get the associated channel (only if widget has one - legacy pattern)
    // New widgets may not have a channelId and own their kernel directly
    let channel: Channel | undefined = undefined;
    if (widget.channelId) {
      channel = await Channel.findByPk(widget.channelId) || undefined;
      if (!channel || channel.status !== 'active') {
        logger.warn('Widget references invalid or inactive channel', {
          widgetId: widget.id,
          channelId: widget.channelId
        });
        throw new AppError('Channel not found or inactive', 404);
      }
    }

    // Update last used timestamp (non-blocking)
    matchedKey.recordUsage().catch(err => {
      logger.error('Failed to record API key usage', { error: err });
    });

    // Attach to request
    req.apiKey = matchedKey;
    req.widget = widget;
    req.channel = channel;
    // For new widgets, use widget.userId directly; for legacy, use channel.userId
    req.widgetUserId = widget.userId || channel?.userId || undefined;

    logger.debug('API key authenticated successfully', {
      keyId: matchedKey.id,
      widgetId: widget.id,
      channelId: channel?.id
    });

    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Middleware to validate Origin header against allowed domains
 * Must be used after apiKeyAuth middleware
 */
export const validateOrigin = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    // Demo widgets skip origin validation — req.apiKey is null on the demo path
    // and there are no allowedDomains restrictions for demo traffic.
    if (req.widget?.isDemo) {
      return next();
    }

    if (!req.apiKey) {
      throw new AppError('API key authentication required before origin validation', 500);
    }

    const origin = req.headers.origin || req.headers.referer;

    // Allow requests without origin in development or when no domain restrictions
    if (!origin) {
      // In production, we should be stricter
      if (process.env.NODE_ENV === 'production' &&
          req.apiKey.allowedDomains.length > 0) {
        logger.warn('Request without origin header in production', {
          keyId: req.apiKey.id
        });
        throw new AppError('Origin header required', 403);
      }
      return next();
    }

    // Extract domain from origin/referer
    let domain: string;
    try {
      const url = new URL(origin);
      domain = url.hostname;
    } catch (_error) {
      logger.warn('Invalid origin header format', { origin });
      throw new AppError('Invalid origin header', 400);
    }

    // Check if domain is allowed
    if (!req.apiKey.isDomainAllowed(domain)) {
      logger.warn('Domain not authorized for API key', {
        keyId: req.apiKey.id,
        domain,
        allowedDomains: req.apiKey.allowedDomains
      });
      throw new AppError('Domain not authorized for this API key', 403);
    }

    logger.debug('Origin validated successfully', {
      keyId: req.apiKey.id,
      domain
    });

    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Combined middleware for API key authentication and origin validation
 */
export const authenticateWidget = [apiKeyAuth, validateOrigin];
