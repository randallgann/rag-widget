import { Request, Response, NextFunction } from 'express';
import { AppError } from '../middlewares/errorHandler';
import { logger } from '../../config/logger';
import {
  getVideoCount,
  findVideoByTitle,
  getRecentVideos,
} from '../../services/kbStatsService';

const MAX_LIMIT = 50;

/**
 * GET /api/internal/kb-stats
 *
 * Internal-service-only endpoint for knowledge-base metadata queries.
 * Authentication: X-Internal-Service: chat-copilot header required.
 *
 * Query params:
 *   userId     (string, required) — tenant identifier
 *   contextId  (string, required) — folder slug, channel id, widget slug, or widget id
 *   query      ('count' | 'title' | 'recency', required) — query type
 *   title      (string, required when query=title) — title substring to match
 *   recencyType ('published' | 'added', default 'published') — for query=recency
 *   limit      (number, default 3, max 50) — for title / recency queries
 *
 * Responses:
 *   200 { success: true, data: { count } }          — for query=count
 *   200 { success: true, data: { matches: string[] } } — for query=title
 *   200 { success: true, data: { items: { title, date }[] } } — for query=recency
 *   400 — missing required params
 *   403 — missing or invalid X-Internal-Service header (T-20-04)
 */
export const getKbStats = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // T-20-04: Reject requests lacking the internal-service header
    const internalService = req.headers['x-internal-service'];
    if (!internalService || internalService !== 'chat-copilot') {
      throw new AppError('Unauthorized - internal service access only', 403);
    }

    const { userId, contextId, query, title, recencyType, limit } = req.query;

    // Validate required params
    if (!userId || typeof userId !== 'string') {
      throw new AppError('userId is required', 400);
    }
    if (!contextId || typeof contextId !== 'string') {
      throw new AppError('contextId is required', 400);
    }
    if (!query || typeof query !== 'string') {
      throw new AppError('query is required (count|title|recency)', 400);
    }
    if (!['count', 'title', 'recency'].includes(query)) {
      throw new AppError('query must be one of: count, title, recency', 400);
    }

    // Clamp limit to a sane max (T-20-08: DoS protection)
    let limitNum = 3;
    if (limit !== undefined) {
      const parsed = parseInt(String(limit), 10);
      if (!isNaN(parsed) && parsed > 0) {
        limitNum = Math.min(parsed, MAX_LIMIT);
      }
    }

    let result: Record<string, unknown>;

    if (query === 'count') {
      const count = await getVideoCount(userId, contextId);
      result = { count };
    } else if (query === 'title') {
      if (!title || typeof title !== 'string') {
        throw new AppError('title is required for query=title', 400);
      }
      const matches = await findVideoByTitle(userId, contextId, title, limitNum);
      result = { matches };
    } else {
      // query === 'recency'
      const recencyTypeStr =
        recencyType === 'added' ? 'added' : 'published';
      const items = await getRecentVideos(userId, contextId, recencyTypeStr, limitNum);
      result = {
        items: items.map((item) => ({ title: item.title, date: item.date })),
      };
    }

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error: any) {
    logger.error('KB stats error:', error);
    next(error);
  }
};
