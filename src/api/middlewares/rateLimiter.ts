import rateLimit, { Options } from 'express-rate-limit';
import { Request } from 'express';

// Create a rate limiter for transcription requests
export const rateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // Limit each IP to 10 requests per windowMs
  message: 'Too many transcription requests from this IP, please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
});

// Rate limiter for token usage/reconciliation endpoint
// Prevents abuse through mass reconciliation requests
// The factory lets a test build its own instance with its own store (TEST_FLAKES R1); production uses the
// instance below, whose configuration is unchanged.
export function createTokenUsageLimiter(overrides: Partial<Options> = {}) {
  return rateLimit({
    windowMs: 60 * 1000, // 1 minute
    max: 10, // 10 requests per minute per user
    message: 'Too many token reconciliation requests, please try again later.',
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req: Request) => {
      // Use authenticated user ID if available, fallback to IP
      return req.user?.userId || req.ip || 'unknown';
    },
    ...overrides,
  });
}

export const tokenUsageLimiter = createTokenUsageLimiter();
