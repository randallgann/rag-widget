import { describe, it, expect, beforeEach, jest } from '@jest/globals';

// Create mock functions
const mockFn = () => jest.fn();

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
    define: jest.fn().mockReturnValue({}),
    sync: jest.fn(),
    authenticate: jest.fn(),
    models: {}
  }
}));

jest.mock('@/db/models/User', () => ({
  __esModule: true,
  default: { findOne: mockFn(), findByPk: mockFn(), create: mockFn(), init: mockFn() }
}));

jest.mock('@/db/models/Channel', () => ({
  __esModule: true,
  default: { findOne: mockFn(), findByPk: mockFn(), create: mockFn(), init: mockFn(), findAll: mockFn() }
}));

jest.mock('@/db/models/Video', () => ({
  __esModule: true,
  default: { findOne: mockFn(), findByPk: mockFn(), create: mockFn(), init: mockFn() }
}));

jest.mock('@/db/models/Folder', () => ({
  __esModule: true,
  default: { findOne: mockFn(), findByPk: mockFn(), create: mockFn(), init: mockFn() }
}));

jest.mock('@/services/userService', () => ({
  __esModule: true,
  userService: {
    getUserByAuth0Id: jest.fn()
  }
}));

jest.mock('@/services/processing/videoProcessor', () => ({
  __esModule: true,
  videoProcessorService: {}
}));

jest.mock('@/services/kernel/kernelService', () => ({
  __esModule: true,
  kernelService: {
    getCollectionNamePrefix: jest.fn(),
    deleteVectorsByVideoId: jest.fn()
  }
}));

jest.mock('@/config/environment', () => ({
  config: {
    youtube: { apiKey: 'test-api-key' },
    database: { host: 'localhost', port: 5432, username: 'test', password: 'test', database: 'test' },
    auth: {
      jwtSecret: 'test-secret',
      jwtExpiresIn: '1h',
      auth0: {
        domain: 'test.auth0.com',
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
        audience: 'test-audience',
        callbackUrl: 'http://localhost:3001/callback'
      }
    }
  }
}));

// Now import after mocks are set up
import { resetVideoProcessing } from '@/api/controllers/videoController';
import Channel from '@/db/models/Channel';
import Video from '@/db/models/Video';
import { userService } from '@/services/userService';
import { kernelService } from '@/services/kernel/kernelService';

type MockFn = jest.Mock<any>;

const mockChannelFindByPk = Channel.findByPk as MockFn;
const mockVideoFindByPk = Video.findByPk as MockFn;
const mockGetUserByAuth0Id = userService.getUserByAuth0Id as MockFn;
const mockGetCollectionNamePrefix = kernelService.getCollectionNamePrefix as MockFn;
const mockDeleteVectorsByVideoId = kernelService.deleteVectorsByVideoId as MockFn;

describe('videoController - resetVideoProcessing', () => {
  let req: any;
  let res: any;
  let next: any;

  const VIDEO_ID = 'video-uuid-1234';
  const CHANNEL_ID = 'channel-uuid-5678';
  const USER_ID = 'user-db-id-9999';

  const mockChannel = {
    id: CHANNEL_ID,
    userId: USER_ID,
    folderId: null
  };

  // KC-02: videoController now resolves the collection through knowledgeContextResolver
  // instead of kernelService.getCollectionNamePrefix. The models are mocked and the REAL
  // resolver runs, so this pins the actual D-04 rule: a folder-less channel (folderId: null)
  // falls back to the raw channel id as its contextId (the F-03 legacy branch).
  const EXPECTED_COLLECTION = `cc-${USER_ID}-${CHANNEL_ID}-default`;

  const makeVideo = (processingStatus: string) => ({
    id: VIDEO_ID,
    channelId: CHANNEL_ID,
    processingStatus,
    processingProgress: 100,
    processingLastUpdated: null,
    channel: {
      id: CHANNEL_ID,
      userId: USER_ID
    },
    update: (jest.fn() as jest.Mock<any>).mockResolvedValue(null)
  });

  beforeEach(() => {
    jest.clearAllMocks();

    req = {
      params: { id: VIDEO_ID },
      user: { userId: 'auth0|test-user' }
    };

    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn()
    };

    next = jest.fn();

    // Default: user found
    mockGetUserByAuth0Id.mockResolvedValue({ id: USER_ID });

    // Default: deleteVectorsByVideoId succeeds
    mockDeleteVectorsByVideoId.mockResolvedValue(undefined);

    // Default: channel found by PK
    mockChannelFindByPk.mockResolvedValue(mockChannel);
  });

  describe('completed video reset', () => {
    it('calls deleteVectorsByVideoId with the correct collection name and video id', async () => {
      const video = makeVideo('completed');
      mockVideoFindByPk.mockResolvedValue(video);

      await resetVideoProcessing(req, res, next);

      // Should have looked up the channel for collection name resolution
      expect(mockChannelFindByPk).toHaveBeenCalledWith(CHANNEL_ID);

      // KC-02: the collection name now comes from the resolver, not from kernelService
      expect(mockGetCollectionNamePrefix).not.toHaveBeenCalled();

      // Should have called deleteVectorsByVideoId with the correct collection + video id
      expect(mockDeleteVectorsByVideoId).toHaveBeenCalledWith(
        EXPECTED_COLLECTION,
        VIDEO_ID
      );

      // Should still return 200
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'success' })
      );
    });

    it('returns 200 even when deleteVectorsByVideoId rejects (best-effort)', async () => {
      const video = makeVideo('completed');
      mockVideoFindByPk.mockResolvedValue(video);

      // Simulate Qdrant failure
      mockDeleteVectorsByVideoId.mockRejectedValue(new Error('Qdrant connection refused'));

      await resetVideoProcessing(req, res, next);

      // deleteVectorsByVideoId was still invoked
      expect(mockDeleteVectorsByVideoId).toHaveBeenCalledWith(
        EXPECTED_COLLECTION,
        VIDEO_ID
      );

      // The reset must still succeed
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'success' })
      );

      // next(error) must NOT have been called
      expect(next).not.toHaveBeenCalled();
    });

    it('does not call deleteVectorsByVideoId when the channel is missing', async () => {
      const video = makeVideo('completed');
      mockVideoFindByPk.mockResolvedValue(video);

      // Channel lookup returns null (e.g. already deleted)
      mockChannelFindByPk.mockResolvedValue(null);

      await resetVideoProcessing(req, res, next);

      // Should NOT attempt vector deletion
      expect(mockDeleteVectorsByVideoId).not.toHaveBeenCalled();

      // Should still return 200
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });

  describe('non-completed video reset', () => {
    it('does NOT call deleteVectorsByVideoId for a failed video', async () => {
      const video = makeVideo('failed');
      mockVideoFindByPk.mockResolvedValue(video);

      await resetVideoProcessing(req, res, next);

      expect(mockDeleteVectorsByVideoId).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('does NOT call deleteVectorsByVideoId for a stale processing video', async () => {
      const staleVideo = {
        ...makeVideo('processing'),
        // Last updated 4 hours ago — stale
        processingLastUpdated: new Date(Date.now() - 4 * 60 * 60 * 1000)
      };
      staleVideo.update = (jest.fn() as jest.Mock<any>).mockResolvedValue(null);
      mockVideoFindByPk.mockResolvedValue(staleVideo);

      await resetVideoProcessing(req, res, next);

      expect(mockDeleteVectorsByVideoId).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });
});
