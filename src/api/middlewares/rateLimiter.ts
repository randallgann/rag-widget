import rateLimit from 'express-rate-limit';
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
export const tokenUsageLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 10, // 10 requests per minute per user
  message: 'Too many token reconciliation requests, please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: Request) => {
    // Use authenticated user ID if available, fallback to IP
    return req.user?.userId || req.ip || 'unknown';
  },
});