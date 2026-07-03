import { Request, Response, NextFunction } from 'express';
import { problems } from './problemDetails';
import { consumeRateLimit, rateLimitExceededDetail } from '../../services/programmaticApiKey/rateLimit';

/**
 * Per-key rate limiting for /v1 using each key's rate_limit_per_minute.
 * The window logic (Redis fixed-window counters + fail-open degradation)
 * lives in services/programmaticApiKey/rateLimit so the M3 forward-auth
 * endpoint enforces the identical limit against the same counters when the
 * APISIX gateway fronts /v1.
 * Surfaces X-RateLimit-Remaining on success and 429 + Retry-After on excess.
 *
 * Must run after v1ApiKeyAuth (needs req.principal).
 */
export const v1RateLimiter = async (req: Request, res: Response, next: NextFunction) => {
  const principal = req.principal;
  if (!principal) {
    return next(problems.unauthorized('Missing X-API-Key header.'));
  }

  const decision = await consumeRateLimit(principal);

  if (!decision.allowed) {
    res.setHeader('X-RateLimit-Remaining', '0');
    return next(problems.rateLimited(
      rateLimitExceededDetail(principal),
      decision.retryAfterSeconds ?? 1
    ));
  }

  if (decision.remaining !== null) {
    res.setHeader('X-RateLimit-Remaining', String(decision.remaining));
  }
  next();
};
