import rateLimit from 'express-rate-limit';

// Create a rate limiter for transcription requests
export const rateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // Limit each IP to 10 requests per windowMs
  message: 'Too many transcription requests from this IP, please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
});