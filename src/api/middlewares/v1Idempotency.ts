import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { getRedisClient } from '../../config/redis';
import { logger } from '../../config/logger';

const TTL_SECONDS = 24 * 60 * 60; // 24h replay window

// Throttle the degradation warning so a Redis outage logs once a minute,
// not once per write.
let lastFailOpenWarnMs = 0;
const FAIL_OPEN_WARN_INTERVAL_MS = 60 * 1000;

function warnFailOpen(reason: string): void {
  const now = Date.now();
  if (now - lastFailOpenWarnMs >= FAIL_OPEN_WARN_INTERVAL_MS) {
    lastFailOpenWarnMs = now;
    logger.warn(`v1 idempotency store unavailable — writes proceed WITHOUT replay protection: ${reason}`);
  }
}

/**
 * Response fields a replay never repeats: a collection token's plaintext is sent once
 * (T3) and must not sit in Redis for the replay window.
 */
const SEND_ONCE_FIELDS = ['collection_token'];

function replayableBody(body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return body;
  }
  const record = body as Record<string, unknown>;
  if (!SEND_ONCE_FIELDS.some(field => field in record)) {
    return body;
  }
  const copy = { ...record };
  for (const field of SEND_ONCE_FIELDS) {
    delete copy[field];
  }
  return copy;
}

/** v1:idem:<keyId>:<sha256(Idempotency-Key)> — hashing bounds key length/charset */
function idempotencyRedisKey(keyId: string, idempotencyKey: string): string {
  const digest = crypto.createHash('sha256').update(idempotencyKey.substring(0, 255)).digest('hex');
  return `v1:idem:${keyId}:${digest}`;
}

/**
 * Idempotency-Key support for /v1 writes (G4), backed by Redis so replays
 * are recognized across replicas: (key id, Idempotency-Key) -> the original
 * response, held for 24h. A replay returns that response verbatim (marked
 * X-Idempotency-Replayed: true) without re-executing the action — no second
 * Pub/Sub publish, no duplicate row. Send-once fields (a collection token) are
 * dropped from the stored copy, so a replay answers without them. Successful (2xx) JSON responses only;
 * errors are not cached, so a failed request may be retried with the same
 * key.
 *
 * Degradation policy: if Redis is down the middleware FAILS OPEN — the write
 * executes without replay protection (an agent retry may then duplicate the
 * action) with a throttled warning. Blocking all writes on a cache outage
 * would be worse than a rare duplicate; spend enforcement, by contrast,
 * never fails open (see costGovernance).
 *
 * Must run after v1ApiKeyAuth (needs req.principal).
 */
export const v1Idempotency = async (req: Request, res: Response, next: NextFunction) => {
  const idempotencyKey = req.header('Idempotency-Key');
  const principal = req.principal;

  if (!idempotencyKey || !principal) {
    return next();
  }

  const redis = getRedisClient();
  if (!redis) {
    warnFailOpen('Redis is not configured');
    return next();
  }

  const redisKey = idempotencyRedisKey(principal.keyId, idempotencyKey);

  try {
    const cached = await redis.get(redisKey);
    if (cached) {
      const { status, body } = JSON.parse(cached) as { status: number; body: unknown };
      res.setHeader('X-Idempotency-Replayed', 'true');
      res.status(status).json(body);
      return;
    }
  } catch (error: any) {
    warnFailOpen(`Redis error: ${error.message}`);
    return next();
  }

  const originalJson = res.json.bind(res);
  res.json = (body: unknown) => {
    if (res.statusCode >= 200 && res.statusCode < 300) {
      redis
        .set(redisKey, JSON.stringify({ status: res.statusCode, body: replayableBody(body) }), 'EX', TTL_SECONDS)
        .catch((error: Error) => warnFailOpen(`failed to store response: ${error.message}`));
    }
    return originalJson(body);
  };

  next();
};
