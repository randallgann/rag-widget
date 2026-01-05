/**
 * URL Source Controller
 * Handles HTTP requests for URL content crawling
 */

import { Request, Response, NextFunction } from 'express';
import { AppError } from '../middlewares/errorHandler';
import { urlSourceService } from '../../services/urlSource/urlSourceService';
import { userService } from '../../services/userService';
import { logger } from '../../config/logger';

/**
 * Get all URL sources for a widget
 * @route GET /api/widgets/:widgetId/urls
 */
export const getUrlSources = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { widgetId } = req.params;
    const { status, limit, offset } = req.query;

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    const result = await urlSourceService.getUrlSources({
      widgetId,
      userId: user.id,
      status: status as 'pending' | 'processing' | 'completed' | 'failed' | undefined,
      limit: limit ? parseInt(limit as string) : undefined,
      offset: offset ? parseInt(offset as string) : undefined,
    });

    return res.status(200).json({
      success: true,
      data: result.urlSources,
      total: result.total,
      message: 'URL sources retrieved successfully',
    });
  } catch (error) {
    logger.error('Get URL sources error:', error);
    next(error);
  }
};

/**
 * Add a URL to a widget
 * @route POST /api/widgets/:widgetId/urls
 */
export const addUrl = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { widgetId } = req.params;
    const { url, crawlDepth } = req.body;

    if (!url) {
      throw new AppError('URL is required', 400);
    }

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    const urlSource = await urlSourceService.addUrl({
      widgetId,
      userId: user.id,
      url,
      crawlDepth: crawlDepth ? parseInt(crawlDepth) : undefined,
    });

    return res.status(201).json({
      success: true,
      data: urlSource,
      message: 'URL added successfully',
    });
  } catch (error) {
    logger.error('Add URL error:', error);
    next(error);
  }
};

/**
 * Add multiple URLs to a widget
 * @route POST /api/widgets/:widgetId/urls/bulk
 */
export const addBulkUrls = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { widgetId } = req.params;
    const { urls, crawlDepth } = req.body;

    if (!urls || !Array.isArray(urls) || urls.length === 0) {
      throw new AppError('URLs array is required', 400);
    }

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    const result = await urlSourceService.addBulkUrls(
      widgetId,
      user.id,
      urls,
      crawlDepth ? parseInt(crawlDepth) : undefined
    );

    return res.status(201).json({
      success: true,
      data: result,
      message: `Added ${result.added.length} URLs, ${result.failed.length} failed`,
    });
  } catch (error) {
    logger.error('Add bulk URLs error:', error);
    next(error);
  }
};

/**
 * Get a single URL source
 * @route GET /api/widgets/:widgetId/urls/:urlId
 */
export const getUrlSourceById = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { widgetId, urlId } = req.params;

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    const urlSource = await urlSourceService.getUrlSourceById(urlId, widgetId, user.id);

    return res.status(200).json({
      success: true,
      data: urlSource,
      message: 'URL source retrieved successfully',
    });
  } catch (error) {
    logger.error('Get URL source by ID error:', error);
    next(error);
  }
};

/**
 * Delete a URL source
 * @route DELETE /api/widgets/:widgetId/urls/:urlId
 */
export const deleteUrlSource = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { widgetId, urlId } = req.params;

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    await urlSourceService.deleteUrlSource(urlId, widgetId, user.id);

    return res.status(200).json({
      success: true,
      message: 'URL source deleted successfully',
    });
  } catch (error) {
    logger.error('Delete URL source error:', error);
    next(error);
  }
};

/**
 * Recrawl a URL source
 * @route POST /api/widgets/:widgetId/urls/:urlId/recrawl
 */
export const recrawlUrlSource = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { widgetId, urlId } = req.params;

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    const urlSource = await urlSourceService.recrawlUrlSource(urlId, widgetId, user.id);

    return res.status(200).json({
      success: true,
      data: urlSource,
      message: 'Recrawl started successfully',
    });
  } catch (error) {
    logger.error('Recrawl URL source error:', error);
    next(error);
  }
};

/**
 * Get processing stats for a widget's URLs
 * @route GET /api/widgets/:widgetId/urls/stats
 */
export const getUrlStats = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { widgetId } = req.params;

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    const stats = await urlSourceService.getProcessingStats(widgetId, user.id);

    return res.status(200).json({
      success: true,
      data: stats,
      message: 'Stats retrieved successfully',
    });
  } catch (error) {
    logger.error('Get URL stats error:', error);
    next(error);
  }
};
