import rateLimit, { RateLimitRequestHandler } from 'express-rate-limit';
import { Request, Response } from 'express';
import { logger } from '../../config/logger';
import ApiKey from '../../db/models/ApiKey';

// Check if Redis is configured
const REDIS_URL = process.env.REDIS_URL || process.env.REDIS_HOST;

// Conditionally import Redis dependencies if Redis is configured
let RedisStore: any;
let Redis: any;
let redisClient: any = null;

const initializeRedisStore = async () => {
  if (REDIS_URL && !redisClient) {
    try {
      // Dynamic import for Redis dependencies
      const { default: IORedis } = await import('ioredis');
      const rateLimitRedis = await import('rate-limit-redis');
      RedisStore = rateLimitRedis.default;
      Redis = IORedis;

      const redisOptions = REDIS_URL.startsWith('redis://')
        ? { lazyConnect: true }
        : { host: REDIS_URL, port: parseInt(process.env.REDIS_PORT || '6379'), lazyConnect: true };

      redisClient = REDIS_URL.startsWith('redis://')
        ? new Redis(REDIS_URL, redisOptions)
        : new Redis(redisOptions);

      await redisClient.connect();
      logger.info('Redis connected for rate limiting');
    } catch (error) {
      logger.warn('Failed to connect to Redis, falling back to in-memory rate limiting:', error);
      redisClient = null;
    }
  }
};

// Initialize Redis on module load
initializeRedisStore().catch(err => {
  logger.warn('Redis initialization failed:', err);
});

/**
 * Extract a unique key for rate limiting based on API key
 */
const keyGenerator = (req: Request): string => {
  // If we have an API key on the request, use its ID
  if (req.apiKey) {
    return `widget-rate-limit:${req.apiKey.id}`;
  }

  // Fallback to IP-based limiting for unauthenticated requests
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  return `widget-rate-limit:ip:${ip}`;
};

/**
 * Dynamic rate limit handler that uses per-key limits
 */
const getRateLimitForRequest = (req: Request): number => {
  if (req.apiKey) {
    return req.apiKey.rateLimitPerMinute || 100;
  }
  // Default limit for unauthenticated requests
  return 10;
};

/**
 * Custom handler when rate limit is exceeded
 */
const rateLimitHandler = (req: Request, res: Response): void => {
  const retryAfter = res.getHeader('Retry-After') || 60;

  logger.warn('Rate limit exceeded', {
    keyId: req.apiKey?.id,
    ip: req.ip,
    path: req.path,
    retryAfter
  });

  res.status(429).json({
    status: 'error',
    message: 'Rate limit exceeded. Please slow down.',
    retryAfter: typeof retryAfter === 'number' ? retryAfter : parseInt(retryAfter as string)
  });
};

/**
 * Skip rate limiting for certain conditions
 */
const shouldSkip = (req: Request): boolean => {
  // Skip rate limiting in test environment
  if (process.env.NODE_ENV === 'test') {
    return true;
  }
  return false;
};

/**
 * Create a rate limiter for widget API endpoints
 * Uses Redis if available, falls back to in-memory
 */
export const createWidgetRateLimiter = (): RateLimitRequestHandler => {
  const baseConfig = {
    windowMs: 60 * 1000, // 1 minute window
    max: getRateLimitForRequest, // Dynamic limit per API key
    keyGenerator,
    handler: rateLimitHandler,
    skip: shouldSkip,
    standardHeaders: true, // Return rate limit info in headers
    legacyHeaders: false, // Disable X-RateLimit-* headers
    message: 'Rate limit exceeded',
  };

  // Try to use Redis store if available
  if (redisClient && RedisStore) {
    logger.info('Using Redis-backed rate limiting');
    return rateLimit({
      ...baseConfig,
      store: new RedisStore({
        // @ts-ignore - sendCommand type mismatch
        sendCommand: (...args: string[]) => redisClient.call(...args),
        prefix: 'rl:widget:'
      })
    });
  }

  // Fallback to in-memory rate limiting
  logger.info('Using in-memory rate limiting (Redis not available)');
  return rateLimit(baseConfig);
};

/**
 * Pre-configured rate limiter instance for widget endpoints
 * Note: This should be created after Redis is initialized
 */
let cachedWidgetRateLimiter: RateLimitRequestHandler | null = null;

export const getWidgetRateLimiter = (): RateLimitRequestHandler => {
  if (!cachedWidgetRateLimiter) {
    cachedWidgetRateLimiter = createWidgetRateLimiter();
  }
  return cachedWidgetRateLimiter;
};

/**
 * Middleware factory for rate limiting specific endpoints with custom limits
 */
export const createCustomRateLimiter = (maxRequests: number, windowMs: number = 60000): RateLimitRequestHandler => {
  const baseConfig = {
    windowMs,
    max: maxRequests,
    keyGenerator,
    handler: rateLimitHandler,
    skip: shouldSkip,
    standardHeaders: true,
    legacyHeaders: false,
    message: 'Rate limit exceeded',
  };

  if (redisClient && RedisStore) {
    return rateLimit({
      ...baseConfig,
      store: new RedisStore({
        // @ts-ignore - sendCommand type mismatch
        sendCommand: (...args: string[]) => redisClient.call(...args),
        prefix: 'rl:custom:'
      })
    });
  }

  return rateLimit(baseConfig);
};

/**
 * Cleanup function to close Redis connection
 */
export const closeRateLimiterConnection = async (): Promise<void> => {
  if (redisClient) {
    try {
      await redisClient.quit();
      logger.info('Redis rate limiter connection closed');
    } catch (error) {
      logger.error('Error closing Redis connection:', error);
    }
  }
};

/**
 * Export the rate limiter middleware for direct use
 */
export const widgetRateLimiter = getWidgetRateLimiter();
