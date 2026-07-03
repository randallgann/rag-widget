import { Request, Response, NextFunction } from 'express';

interface CachedResponse {
  status: number;
  body: unknown;
  expiresAtMs: number;
}

const TTL_MS = 24 * 60 * 60 * 1000; // 24h replay window
const MAX_ENTRIES = 10_000;

// In-memory idempotency cache keyed by (key id, Idempotency-Key).
// Redis takes over when the APISIX gateway lands (G1).
const cache = new Map<string, CachedResponse>();

const evictExpired = (now: number): void => {
  for (const [key, entry] of cache) {
    if (entry.expiresAtMs <= now) {
      cache.delete(key);
    }
  }
  // Hard cap as a safety valve: drop oldest entries first (Map preserves insertion order)
  while (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
};

/**
 * Idempotency-Key support for /v1 writes (G4): replaying a request with the
 * same key returns the original response instead of performing the action
 * twice. Successful (2xx) JSON responses are cached per API key for 24h.
 * Must run after v1ApiKeyAuth (needs req.principal).
 */
export const v1Idempotency = (req: Request, res: Response, next: NextFunction) => {
  const idempotencyKey = req.header('Idempotency-Key');
  const principal = req.principal;

  if (!idempotencyKey || !principal) {
    return next();
  }

  const cacheKey = `${principal.keyId}:${idempotencyKey.substring(0, 255)}`;
  const now = Date.now();
  const cached = cache.get(cacheKey);

  if (cached && cached.expiresAtMs > now) {
    res.setHeader('X-Idempotency-Replayed', 'true');
    res.status(cached.status).json(cached.body);
    return;
  }

  const originalJson = res.json.bind(res);
  res.json = (body: unknown) => {
    if (res.statusCode >= 200 && res.statusCode < 300) {
      evictExpired(now);
      cache.set(cacheKey, { status: res.statusCode, body, expiresAtMs: now + TTL_MS });
    }
    return originalJson(body);
  };

  next();
};

/** Test hook: clear the idempotency cache. */
export const _resetIdempotencyCache = (): void => {
  cache.clear();
};
