import { Request, Response, NextFunction } from 'express';
import { AppError } from '../middlewares/errorHandler';
import { logger } from '../../config/logger';
import { userActivityService } from '../../services/userActivityService';
import { userService } from '../../services/userService';

/**
 * Get login history for the authenticated user
 */
export const getLoginHistory = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    // Get user from our database to get the internal user ID
    const user = await userService.getUserByAuth0Id(req.user.userId);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Parse pagination parameters
    const page = parseInt(req.query.page as string) || 1;
    const limit = Math.min(parseInt(req.query.limit as string) || 20, 100); // Max 100 per page

    const result = await userActivityService.getLoginHistory(user.id, { page, limit });

    return res.status(200).json({
      success: true,
      data: result
    });
  } catch (error) {
    logger.error('Get login history error:', error);
    next(error);
  }
};

/**
 * Get all activity for the authenticated user
 */
export const getAllActivity = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    // Get user from our database to get the internal user ID
    const user = await userService.getUserByAuth0Id(req.user.userId);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Parse pagination parameters
    const page = parseInt(req.query.page as string) || 1;
    const limit = Math.min(parseInt(req.query.limit as string) || 20, 100); // Max 100 per page
    const action = req.query.action as string | undefined;

    const validActions = ['login', 'logout', 'password_change', 'profile_update'];
    const actionFilter = action && validActions.includes(action) ? action as any : undefined;

    const result = await userActivityService.getAllActivity(user.id, { page, limit, action: actionFilter });

    return res.status(200).json({
      success: true,
      data: result
    });
  } catch (error) {
    logger.error('Get all activity error:', error);
    next(error);
  }
};
