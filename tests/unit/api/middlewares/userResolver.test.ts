import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { Request, Response, NextFunction } from 'express';

// Mock User model before importing middleware
jest.mock('../../../../src/db/models/User', () => ({
  __esModule: true,
  default: {
    findOne: jest.fn(),
  },
}));

import { resolveUserFromAuth0 } from '../../../../src/api/middlewares/userResolver';
import User from '../../../../src/db/models/User';

type MockFn = jest.Mock<any>;

describe('userResolver middleware', () => {
  let req: any;
  let res: any;
  let next: NextFunction;

  const mockUser = {
    id: 'user-uuid-123',
    auth0Id: 'auth0|123',
    email: 'test@example.com',
    name: 'Test User',
  };

  beforeEach(() => {
    jest.clearAllMocks();

    req = {
      user: { userId: 'auth0|123', email: 'test@example.com' },
    };

    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    next = jest.fn();
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('resolveUserFromAuth0', () => {
    it('should attach resolved user to request when user is found', async () => {
      (User.findOne as MockFn).mockResolvedValue(mockUser);

      await resolveUserFromAuth0(req as Request, res as Response, next);

      expect(User.findOne).toHaveBeenCalledWith({ where: { auth0Id: 'auth0|123' } });
      expect(req.resolvedUser).toEqual(mockUser);
      expect(next).toHaveBeenCalledWith();
    });

    it('should call next with error when user is not found', async () => {
      (User.findOne as MockFn).mockResolvedValue(null);

      await resolveUserFromAuth0(req as Request, res as Response, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'User not found',
          statusCode: 404,
        })
      );
      expect(req.resolvedUser).toBeUndefined();
    });

    it('should call next with error when req.user is missing', async () => {
      req.user = undefined;

      await resolveUserFromAuth0(req as Request, res as Response, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Authentication required',
          statusCode: 401,
        })
      );
      expect(User.findOne).not.toHaveBeenCalled();
    });

    it('should call next with error when req.user.userId is missing', async () => {
      req.user = { email: 'test@example.com' };

      await resolveUserFromAuth0(req as Request, res as Response, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Authentication required',
          statusCode: 401,
        })
      );
      expect(User.findOne).not.toHaveBeenCalled();
    });

    it('should call next with error when database lookup fails', async () => {
      const dbError = new Error('Database connection failed');
      (User.findOne as MockFn).mockRejectedValue(dbError);

      await resolveUserFromAuth0(req as Request, res as Response, next);

      expect(next).toHaveBeenCalledWith(dbError);
      expect(req.resolvedUser).toBeUndefined();
    });
  });
});
