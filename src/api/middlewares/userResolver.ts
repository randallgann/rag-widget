import { Request, Response, NextFunction } from 'express';
import User from '../../db/models/User';
import { AppError } from './errorHandler';

// Extend Express Request type to include resolvedUser property
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      resolvedUser?: User;
    }
  }
}

/**
 * Middleware to resolve Auth0 ID to internal User record.
 *
 * This middleware looks up the user by auth0Id (from the JWT token)
 * and attaches the full User model instance to req.resolvedUser.
 *
 * Use this middleware after authentication on routes that need
 * the internal user ID or full user record.
 *
 * @example
 * // In routes:
 * router.post('/messages', validateAuth0Token, resolveUserFromAuth0, createChatMessage);
 *
 * // In controller:
 * const userId = req.resolvedUser!.id;
 */
export async function resolveUserFromAuth0(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    // req.user is set by validateAuth0Token middleware
    if (!req.user || !req.user.userId) {
      throw new AppError('Authentication required', 401);
    }

    const auth0Id = req.user.userId;
    const user = await User.findOne({ where: { auth0Id } });

    if (!user) {
      throw new AppError('User not found', 404);
    }

    req.resolvedUser = user;
    next();
  } catch (error) {
    next(error);
  }
}
