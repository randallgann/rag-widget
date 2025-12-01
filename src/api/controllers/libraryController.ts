import { Request, Response, NextFunction } from 'express';
import { AppError } from '../middlewares/errorHandler';
import { userService } from '../../services/userService';
import { logger } from '../../config/logger';
import sequelize from '../../config/db';
import { QueryTypes } from 'sequelize';

/**
 * Get unified content library (YouTube videos + uploads)
 * @route GET /api/library
 */
export const getContentLibrary = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    const { 
      sourceType, 
      folderId, 
      status, 
      search,
      limit = 50, 
      offset = 0,
      sortBy = 'created_at',
      sortOrder = 'DESC'
    } = req.query;

    // Build dynamic where conditions
    const conditions: string[] = [];
    const replacements: any = { userId: user.id };

    // Filter by source type
    if (sourceType && sourceType !== 'all') {
      conditions.push("source_type = :sourceType");
      replacements.sourceType = sourceType;
    }

    // Filter by folder
    if (folderId) {
      conditions.push("folder_id = :folderId");
      replacements.folderId = folderId;
    }

    // Filter by status
    if (status) {
      conditions.push("processing_status = :status");
      replacements.status = status;
    }

    // Add search functionality
    if (search) {
      conditions.push("(title ILIKE :search OR description ILIKE :search)");
      replacements.search = `%${search}%`;
    }

    const whereClause = conditions.length > 0 ? `AND ${conditions.join(' AND ')}` : '';

    // Validate sort parameters and map to database column names
    const sortFieldMap: Record<string, string> = {
      'title': 'title',
      'createdAt': 'created_at',
      'processingStatus': 'processing_status',
      'durationSeconds': 'duration_seconds'
    };
    
    const validSortOrders = ['ASC', 'DESC'];
    
    const safeSortBy = sortFieldMap[sortBy as string] || 'created_at';
    const safeSortOrder = validSortOrders.includes((sortOrder as string).toUpperCase()) ? 
      (sortOrder as string).toUpperCase() : 'DESC';

    // Query unified content using the view
    const contentQuery = `
      SELECT 
        id,
        title,
        description,
        source_type,
        created_at,
        updated_at,
        processing_status,
        duration_seconds,
        folder_id,
        tags,
        user_id,
        parent_id
      FROM content_library 
      WHERE (user_id = :userId OR parent_id IN (
        SELECT id FROM channels WHERE user_id = :userId
      ))
      ${whereClause}
      ORDER BY ${safeSortBy} ${safeSortOrder}
      LIMIT :limit OFFSET :offset
    `;

    // Count query for total
    const countQuery = `
      SELECT COUNT(*) as total
      FROM content_library 
      WHERE (user_id = :userId OR parent_id IN (
        SELECT id FROM channels WHERE user_id = :userId
      ))
      ${whereClause}
    `;

    replacements.limit = parseInt(limit as string);
    replacements.offset = parseInt(offset as string);

    const [content, countResult] = await Promise.all([
      sequelize.query(contentQuery, {
        replacements,
        type: QueryTypes.SELECT,
      }),
      sequelize.query(countQuery, {
        replacements,
        type: QueryTypes.SELECT,
      }),
    ]);

    const total = (countResult[0] as any)?.total || 0;

    return res.status(200).json({
      success: true,
      data: {
        content,
        pagination: {
          total: parseInt(total),
          limit: parseInt(limit as string),
          offset: parseInt(offset as string),
          pages: Math.ceil(total / parseInt(limit as string)),
        },
      },
      message: 'Content library retrieved successfully',
    });
  } catch (error) {
    logger.error('Get content library error:', error);
    next(error);
  }
};

/**
 * Get content statistics
 * @route GET /api/library/stats
 */
export const getContentStats = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    const statsQuery = `
      SELECT 
        source_type,
        processing_status,
        COUNT(*) as count,
        COALESCE(SUM(duration_seconds), 0) as total_duration
      FROM content_library 
      WHERE (user_id = :userId OR parent_id IN (
        SELECT id FROM channels WHERE user_id = :userId
      ))
      GROUP BY source_type, processing_status
    `;

    const stats = await sequelize.query(statsQuery, {
      replacements: { userId: user.id },
      type: QueryTypes.SELECT,
    });

    // Format stats into a more usable structure
    const formattedStats = {
      youtube: {
        pending: 0,
        processing: 0,
        completed: 0,
        failed: 0,
        totalDuration: 0,
      },
      upload: {
        pending: 0,
        processing: 0,
        completed: 0,
        failed: 0,
        totalDuration: 0,
      },
      total: {
        pending: 0,
        processing: 0,
        completed: 0,
        failed: 0,
        totalDuration: 0,
      },
    };

    (stats as any[]).forEach((stat: any) => {
      const sourceType = stat.source_type as 'youtube' | 'upload';
      const status = stat.processing_status as keyof typeof formattedStats.youtube;
      const count = parseInt(stat.count);
      const duration = parseInt(stat.total_duration) || 0;

      if (formattedStats[sourceType] && formattedStats[sourceType][status] !== undefined) {
        formattedStats[sourceType][status] = count;
        formattedStats[sourceType].totalDuration += duration;
        formattedStats.total[status] += count;
        formattedStats.total.totalDuration += duration;
      }
    });

    return res.status(200).json({
      success: true,
      data: formattedStats,
      message: 'Content statistics retrieved successfully',
    });
  } catch (error) {
    logger.error('Get content stats error:', error);
    next(error);
  }
};

/**
 * Search across all content
 * @route GET /api/library/search
 */
export const searchContent = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const { q, sourceType } = req.query;
    if (!q) {
      throw new AppError('Search query is required', 400);
    }

    // Get user from database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    let sourceFilter = '';
    const replacements: any = { 
      userId: user.id, 
      search: `%${q}%` 
    };

    if (sourceType && sourceType !== 'all') {
      sourceFilter = 'AND source_type = :sourceType';
      replacements.sourceType = sourceType;
    }

    const searchQuery = `
      SELECT 
        id,
        title,
        description,
        source_type,
        created_at,
        processing_status,
        duration_seconds,
        folder_id,
        tags
      FROM content_library 
      WHERE (user_id = :userId OR parent_id IN (
        SELECT id FROM channels WHERE user_id = :userId
      ))
      AND (title ILIKE :search OR description ILIKE :search)
      ${sourceFilter}
      ORDER BY created_at DESC
      LIMIT 20
    `;

    const results = await sequelize.query(searchQuery, {
      replacements,
      type: QueryTypes.SELECT,
    });

    return res.status(200).json({
      success: true,
      data: results,
      message: 'Search completed successfully',
    });
  } catch (error) {
    logger.error('Search content error:', error);
    next(error);
  }
};