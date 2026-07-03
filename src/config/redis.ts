import Redis from 'ioredis';
import { config } from './environment';
import { logger } from './logger';

/**
 * Shared Redis client for the /v1 pre-gate (B5 / G1): rate-limit windows,
 * spend counters, and the idempotency store. Redis is a cache/accelerator
 * here — Postgres remains the source of truth for spend — so the client is
 * tuned to FAIL FAST (no offline queue, one retry per command) rather than
 * block requests while Redis is unreachable.
 *
 * Degradation policy (documented per B5, enforced by the consumers):
 *   - rate limit  -> fail OPEN with a logged warning (v1RateLimiter)
 *   - spend gate  -> fail CLOSED against overspend: fall back to the
 *                    authoritative Postgres check; if that also fails the
 *                    request is rejected (costGovernance)
 *   - idempotency -> fail OPEN: the write proceeds without replay
 *                    protection, with a logged warning (v1Idempotency)
 */

let client: Redis | null = null;
let created = false;
let lastState: 'ready' | 'error' | null = null;

function isConfigured(): boolean {
  return Boolean(config.redis.url || config.redis.host);
}

function createClient(): Redis {
  const options = {
    // Fail fast: never queue commands while disconnected, retry a command
    // at most once. Reconnection itself keeps retrying in the background.
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    retryStrategy: (times: number) => Math.min(times * 500, 5000),
  };

  const redis = config.redis.url
    ? new Redis(config.redis.url, options)
    : new Redis({ host: config.redis.host, port: config.redis.port, ...options });

  // Only log state *transitions* — ioredis emits an error per failed
  // reconnect attempt, which would otherwise flood the logs.
  redis.on('ready', () => {
    if (lastState !== 'ready') {
      logger.info('Redis connected (v1 pre-gate: rate limit, spend counters, idempotency)');
      lastState = 'ready';
    }
  });
  redis.on('error', (err: Error) => {
    if (lastState !== 'error') {
      logger.warn(`Redis unavailable — /v1 degrades per B5 policy (rate limit fails open, spend falls back to Postgres): ${err.message}`);
      lastState = 'error';
    }
  });

  return redis;
}

/**
 * The shared client, or null when Redis is not configured (REDIS_URL /
 * REDIS_HOST unset) or in tests without an injected client. Callers must
 * treat null and thrown command errors identically: apply their documented
 * degradation policy.
 */
export function getRedisClient(): Redis | null {
  if (!created) {
    created = true;
    if (config.nodeEnv !== 'test' && isConfigured()) {
      client = createClient();
    }
  }
  return client;
}

/** Test hook: inject a fake/mock client (pass null to simulate "not configured"). */
export function setRedisClientForTests(fake: Redis | null): void {
  client = fake;
  created = true;
}

export async function closeRedisClient(): Promise<void> {
  if (client) {
    try {
      await client.quit();
    } catch {
      client.disconnect();
    }
    client = null;
    created = false;
  }
}
