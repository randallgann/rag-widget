import { Request, Response, NextFunction } from 'express';
import { problems } from './problemDetails';
import { getRedisClient } from '../../config/redis';
import { logger } from '../../config/logger';

const WINDOW_MS = 60 * 1000;
// Counters live twice the window so a straggling read never sees a vanished key
const KEY_TTL_MS = WINDOW_MS * 2;

// Throttle the degradation warning so a Redis outage logs once a minute,
// not once per request.
let lastFailOpenWarnMs = 0;
const FAIL_OPEN_WARN_INTERVAL_MS = 60 * 1000;

function warnFailOpen(reason: string): void {
  const now = Date.now();
  if (now - lastFailOpenWarnMs >= FAIL_OPEN_WARN_INTERVAL_MS) {
    lastFailOpenWarnMs = now;
    logger.warn(`v1 rate limiter failing OPEN (documented B5 policy): ${reason}`);
  }
}

/**
 * Per-key rate limiting for /v1 using each key's rate_limit_per_minute,
 * backed by Redis fixed-window counters (B5 pre-gate, gap G1) so the limit
 * holds across replicas and under concurrent agent traffic.
 * Surfaces X-RateLimit-Remaining on success and 429 + Retry-After on excess.
 *
 * Degradation policy: if Redis is unconfigured or unreachable the limiter
 * FAILS OPEN with a throttled warning — availability of the API is preferred
 * over rate enforcement; spend enforcement (402) never fails open and is
 * handled separately in costGovernance.
 *
 * Must run after v1ApiKeyAuth (needs req.principal).
 */
export const v1RateLimiter = async (req: Request, res: Response, next: NextFunction) => {
  const principal = req.principal;
  if (!principal) {
    return next(problems.unauthorized('Missing X-API-Key header.'));
  }

  const redis = getRedisClient();
  if (!redis) {
    warnFailOpen('Redis is not configured');
    return next();
  }

  const now = Date.now();
  const windowIndex = Math.floor(now / WINDOW_MS);
  const redisKey = `v1:rl:${principal.keyId}:${windowIndex}`;

  let count: number;
  try {
    const results = await redis
      .multi()
      .incr(redisKey)
      .pexpire(redisKey, KEY_TTL_MS)
      .exec();
    const incrResult = results?.[0];
    if (!incrResult || incrResult[0]) {
      throw incrResult?.[0] || new Error('empty MULTI result');
    }
    count = incrResult[1] as number;
  } catch (error: any) {
    warnFailOpen(`Redis error: ${error.message}`);
    return next();
  }

  if (count > principal.rateLimitPerMinute) {
    const windowEndMs = (windowIndex + 1) * WINDOW_MS;
    const retryAfterSeconds = Math.max(1, Math.ceil((windowEndMs - now) / 1000));
    res.setHeader('X-RateLimit-Remaining', '0');
    return next(problems.rateLimited(
      `Rate limit of ${principal.rateLimitPerMinute} requests per minute exceeded.`,
      retryAfterSeconds
    ));
  }

  res.setHeader('X-RateLimit-Remaining', String(principal.rateLimitPerMinute - count));
  next();
};
