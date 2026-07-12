import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { NextFunction } from 'express';

// Create mock functions that can be used in mocks
const mockFn = () => jest.fn();
type MockFn = jest.Mock<any>;

// Mock all dependencies BEFORE importing the controller
// KC-16: the resolver now imports the KnowledgeContext model, so it must be mocked here
// alongside the other models — otherwise the real model loads src/config/db and this suite
// (which stubs config/environment) blows up at import time.
jest.mock('../../../../src/db/models/KnowledgeContext', () => ({
  __esModule: true,
  default: {
    findByPk: jest.fn(),
    findOne: jest.fn(),
    bulkCreate: jest.fn(),
  },
}));

jest.mock('@/config/db', () => ({
  __esModule: true,
  default: {
    define: mockFn().mockReturnValue({}),
    sync: mockFn(),
    authenticate: mockFn(),
    models: {},
    where: mockFn(),
    fn: mockFn(),
    col: mockFn(),
  }
}));

jest.mock('@/db/models/User', () => ({
  __esModule: true,
  default: { findOne: mockFn(), findByPk: mockFn(), create: mockFn(), init: mockFn() }
}));

jest.mock('@/db/models/Channel', () => ({
  __esModule: true,
  default: { findOne: mockFn(), findByPk: mockFn(), create: mockFn(), init: mockFn(), findAll: mockFn(), count: mockFn() }
}));

jest.mock('@/db/models/Folder', () => ({
  __esModule: true,
  default: { findOne: mockFn(), findByPk: mockFn(), create: mockFn(), init: mockFn(), findAll: mockFn(), count: mockFn() }
}));

jest.mock('@/db/models/Upload', () => ({
  __esModule: true,
  default: { findOne: mockFn(), findByPk: mockFn(), create: mockFn(), init: mockFn(), findAll: mockFn(), count: mockFn() }
}));

jest.mock('@/services/userService', () => ({
  __esModule: true,
  userService: { getUserByAuth0Id: mockFn() }
}));

jest.mock('@/config/logger', () => ({
  __esModule: true,
  logger: {
    info: mockFn(),
    error: mockFn(),
    warn: mockFn(),
    debug: mockFn(),
  }
}));

jest.mock('@/config/environment', () => ({
  config: {
    database: { host: 'localhost', port: 5432, username: 'test', password: 'test', database: 'test' },
    auth: {
      jwtSecret: 'test-secret',
      jwtExpiresIn: '1h',
      auth0: { domain: 'test.auth0.com', clientId: 'test-client-id', clientSecret: 'test-client-secret', audience: 'test-audience', callbackUrl: 'http://localhost:3001/callback' }
    }
  }
}));

jest.mock('@/utils/slugify', () => ({
  __esModule: true,
  validateCollectionName: mockFn(),
  generateUniqueSlug: mockFn(),
}));

// Now import after mocks are set up
import { deleteFolder } from '@/api/controllers/folderController';
import { userService } from '@/services/userService';
import Folder from '@/db/models/Folder';
import Channel from '@/db/models/Channel';
import { AppError } from '@/api/middlewares/errorHandler';

const mockGetUserByAuth0Id = userService.getUserByAuth0Id as MockFn;
const mockFolderFindOne = Folder.findOne as MockFn;
const mockFolderCount = Folder.count as MockFn;
const mockChannelCount = Channel.count as MockFn;

describe('Folder Controller Unit Tests', () => {
  let req: any;
  let res: any;
  let next: NextFunction;

  beforeEach(() => {
    jest.clearAllMocks();

    req = {
      user: { userId: 'auth0-user-id' },
      params: { id: 'folder-uuid' },
      body: {}
    };

    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn()
    };

    next = jest.fn();
  });

  describe('deleteFolder', () => {
    it('should return 401 if user is not authenticated', async () => {
      req.user = null;

      await deleteFolder(req, res, next);

      expect(next).toHaveBeenCalledWith(expect.any(AppError));
      const error = (next as MockFn).mock.calls[0][0] as AppError;
      expect(error.statusCode).toBe(401);
      expect(error.message).toBe('Unauthorized');
    });

    it('should return 404 if user is not found in database', async () => {
      mockGetUserByAuth0Id.mockResolvedValue(null);

      await deleteFolder(req, res, next);

      expect(next).toHaveBeenCalledWith(expect.any(AppError));
      const error = (next as MockFn).mock.calls[0][0] as AppError;
      expect(error.statusCode).toBe(404);
      expect(error.message).toBe('User not found');
    });

    it('should return 404 if folder is not found', async () => {
      mockGetUserByAuth0Id.mockResolvedValue({ id: 'user-uuid' });
      mockFolderFindOne.mockResolvedValue(null);

      await deleteFolder(req, res, next);

      expect(next).toHaveBeenCalledWith(expect.any(AppError));
      const error = (next as MockFn).mock.calls[0][0] as AppError;
      expect(error.statusCode).toBe(404);
      expect(error.message).toBe('Folder not found');
    });

    it('should return 400 if folder has contentType youtube', async () => {
      mockGetUserByAuth0Id.mockResolvedValue({ id: 'user-uuid' });
      mockFolderFindOne.mockResolvedValue({
        id: 'folder-uuid',
        contentType: 'youtube',
        slug: 'test-folder'
      });

      await deleteFolder(req, res, next);

      expect(next).toHaveBeenCalledWith(expect.any(AppError));
      const error = (next as MockFn).mock.calls[0][0] as AppError;
      expect(error.statusCode).toBe(400);
      expect(error.message).toBe('This folder is associated with a YouTube channel. Please delete the channel from the YouTube Channels section instead.');
    });

    it('should return 400 if folder has associated channels (mixed folder)', async () => {
      mockGetUserByAuth0Id.mockResolvedValue({ id: 'user-uuid' });
      mockFolderFindOne.mockResolvedValue({
        id: 'folder-uuid',
        contentType: 'mixed',
        slug: 'test-folder'
      });
      mockChannelCount.mockResolvedValue(2); // Has 2 associated channels

      await deleteFolder(req, res, next);

      expect(next).toHaveBeenCalledWith(expect.any(AppError));
      const error = (next as MockFn).mock.calls[0][0] as AppError;
      expect(error.statusCode).toBe(400);
      expect(error.message).toBe('This folder has associated YouTube channels. Please delete the channels first from the YouTube Channels section.');
    });

    it('should return 400 if folder has children (subfolders)', async () => {
      mockGetUserByAuth0Id.mockResolvedValue({ id: 'user-uuid' });
      mockFolderFindOne.mockResolvedValue({
        id: 'folder-uuid',
        contentType: 'upload',
        slug: 'test-folder'
      });
      mockChannelCount.mockResolvedValue(0);
      mockFolderCount.mockResolvedValue(3); // Has 3 child folders

      await deleteFolder(req, res, next);

      expect(next).toHaveBeenCalledWith(expect.any(AppError));
      const error = (next as MockFn).mock.calls[0][0] as AppError;
      expect(error.statusCode).toBe(400);
      expect(error.message).toBe('Cannot delete folder that contains subfolders');
    });

    it('should successfully delete an upload folder with no channels or children', async () => {
      const mockDestroy = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
      mockGetUserByAuth0Id.mockResolvedValue({ id: 'user-uuid' });
      mockFolderFindOne.mockResolvedValue({
        id: 'folder-uuid',
        contentType: 'upload',
        slug: 'test-folder',
        destroy: mockDestroy
      });
      mockChannelCount.mockResolvedValue(0);
      mockFolderCount.mockResolvedValue(0);

      // Mock fetch for Qdrant cleanup
      global.fetch = jest.fn<() => Promise<Response>>().mockResolvedValue({ ok: true } as Response);

      await deleteFolder(req, res, next);

      expect(mockDestroy).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        message: 'Folder deleted successfully',
      });
    });

    it('should successfully delete a mixed folder with no channels or children', async () => {
      const mockDestroy = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
      mockGetUserByAuth0Id.mockResolvedValue({ id: 'user-uuid' });
      mockFolderFindOne.mockResolvedValue({
        id: 'folder-uuid',
        contentType: 'mixed',
        slug: 'test-folder',
        destroy: mockDestroy
      });
      mockChannelCount.mockResolvedValue(0);
      mockFolderCount.mockResolvedValue(0);

      // Mock fetch for Qdrant cleanup
      global.fetch = jest.fn<() => Promise<Response>>().mockResolvedValue({ ok: true } as Response);

      await deleteFolder(req, res, next);

      expect(mockDestroy).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        message: 'Folder deleted successfully',
      });
    });
  });
});
