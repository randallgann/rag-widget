import { Request, Response, NextFunction } from 'express';
import { problems } from './problemDetails';

interface WindowState {
  count: number;
  windowStartMs: number;
}

const WINDOW_MS = 60 * 1000;

// In-memory fixed-window counters keyed by programmatic key id.
// Redis takes over when the APISIX gateway lands (G1); Express-local is the
// documented interim enforcement point.
const windows = new Map<string, WindowState>();

/**
 * Per-key rate limiting for /v1 using each key's rate_limit_per_minute.
 * Surfaces X-RateLimit-Remaining on success and 429 + Retry-After on excess.
 * Must run after v1ApiKeyAuth (needs req.principal).
 */
export const v1RateLimiter = (req: Request, res: Response, next: NextFunction) => {
  const principal = req.principal;
  if (!principal) {
    return next(problems.unauthorized('Missing X-API-Key header.'));
  }

  const now = Date.now();
  let state = windows.get(principal.keyId);

  if (!state || now - state.windowStartMs >= WINDOW_MS) {
    state = { count: 0, windowStartMs: now };
    windows.set(principal.keyId, state);
  }

  if (state.count >= principal.rateLimitPerMinute) {
    const retryAfterSeconds = Math.max(1, Math.ceil((state.windowStartMs + WINDOW_MS - now) / 1000));
    res.setHeader('X-RateLimit-Remaining', '0');
    return next(problems.rateLimited(
      `Rate limit of ${principal.rateLimitPerMinute} requests per minute exceeded.`,
      retryAfterSeconds
    ));
  }

  state.count += 1;
  res.setHeader('X-RateLimit-Remaining', String(principal.rateLimitPerMinute - state.count));
  next();
};

/** Test hook: clear all rate-limit windows. */
export const _resetRateLimiter = (): void => {
  windows.clear();
};
