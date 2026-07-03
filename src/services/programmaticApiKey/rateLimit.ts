import { ProgrammaticPrincipal } from '../../types/programmaticApi';
import { getRedisClient } from '../../config/redis';
import { logger } from '../../config/logger';

/**
 * Per-key fixed-window rate limiting for /v1, backed by Redis (B5 pre-gate,
 * gap G1) so the limit holds across replicas and under concurrent agent
 * traffic. Shared by the in-process v1RateLimiter middleware (no-gateway
 * mode) and the /internal/v1/authenticate forward-auth endpoint (M3 gateway
 * mode) — both consume the same v1:rl:<keyId>:<window> counters, so the
 * limit stays consistent whichever edge enforces it.
 *
 * Degradation policy: if Redis is unconfigured or unreachable the limiter
 * FAILS OPEN (allowed, remaining=null) with a throttled warning —
 * availability of the API is preferred over rate enforcement; spend
 * enforcement never fails open (costGovernance).
 */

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

export interface RateLimitDecision {
  allowed: boolean;
  /** Requests left in the window; null when Redis was down and we failed open */
  remaining: number | null;
  /** Seconds until the window resets — set only on a denial */
  retryAfterSeconds?: number;
}

export function rateLimitExceededDetail(principal: ProgrammaticPrincipal): string {
  return `Rate limit of ${principal.rateLimitPerMinute} requests per minute exceeded.`;
}

/**
 * Counts this request against the key's fixed window and decides whether it
 * may proceed. One call = one consumed slot.
 */
export async function consumeRateLimit(principal: ProgrammaticPrincipal): Promise<RateLimitDecision> {
  const redis = getRedisClient();
  if (!redis) {
    warnFailOpen('Redis is not configured');
    return { allowed: true, remaining: null };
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
    return { allowed: true, remaining: null };
  }

  if (count > principal.rateLimitPerMinute) {
    const windowEndMs = (windowIndex + 1) * WINDOW_MS;
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((windowEndMs - now) / 1000))
    };
  }

  return { allowed: true, remaining: principal.rateLimitPerMinute - count };
}
