import { Request, Response, NextFunction } from 'express';
import { AppError } from '../middlewares/errorHandler';
import { logger } from '../../config/logger';
import { userService } from '../../services/userService';

/**
 * Handle a Creator-surface user's request to access Studio features.
 * Logs the interest signal and returns 200 — no DB write, no email.
 * Phase 16 will wire real notification when it owns pricing.
 */
export const requestStudioAccess = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const user = await userService.getUserByAuth0Id(req.user.userId);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    logger.info('Studio access requested', {
      userId: user.id,
      email: user.email,
      productSurface: user.productSurface,
    });

    return res.status(200).json({ ok: true });
  } catch (error: any) {
    logger.error('Studio access request error:', error);
    next(error);
  }
};
