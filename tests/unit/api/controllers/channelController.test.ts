import { describe, it, expect, beforeEach, jest } from '@jest/globals';

// Create mock functions that can be used in mocks
const mockFn = () => jest.fn();
const _mockFnReturnThis = () => jest.fn().mockReturnThis();

// Mock all dependencies BEFORE importing the controller
jest.mock('@/config/db', () => ({
  __esModule: true,
  default: {
    define: mockFn().mockReturnValue({}),
    sync: mockFn(),
    authenticate: mockFn(),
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
  default: { findOne: mockFn(), findByPk: mockFn(), create: mockFn(), init: mockFn(), findAll: mockFn() }
}));

jest.mock('@/db/models/Folder', () => ({
  __esModule: true,
  default: { findOne: mockFn(), findByPk: mockFn(), create: mockFn(), init: mockFn() }
}));

jest.mock('@/services/userService', () => ({
  __esModule: true,
  userService: { findOrCreateUser: mockFn(), findByAuth0Id: mockFn(), getUserByAuth0Id: mockFn() }
}));

jest.mock('@/services/youtube/channelService', () => ({
  __esModule: true,
  ChannelService: { fetchVideosFromDatabase: mockFn() }
}));

jest.mock('@/services/youtube/fetcher');

jest.mock('@/config/environment', () => ({
  config: {
    youtube: { apiKey: 'test-api-key' },
    database: { host: 'localhost', port: 5432, username: 'test', password: 'test', database: 'test' },
    auth: {
      jwtSecret: 'test-secret',
      jwtExpiresIn: '1h',
      auth0: { domain: 'test.auth0.com', clientId: 'test-client-id', clientSecret: 'test-client-secret', audience: 'test-audience', callbackUrl: 'http://localhost:3001/callback' }
    }
  }
}));

// Now import after mocks are set up
import { validateChannel, getAllChannels } from '@/api/controllers/channelController';
import * as youtubeService from '@/services/youtube/fetcher';
import Channel from '@/db/models/Channel';
import Video from '@/db/models/Video';
import { userService } from '@/services/userService';

type MockFn = jest.Mock<any>;
const mockValidateYouTubeChannel = youtubeService.validateYouTubeChannel as MockFn;
const mockChannelFindAll = Channel.findAll as unknown as MockFn;
const mockVideoFindAll = Video.findAll as unknown as MockFn;
const mockGetUserByAuth0Id = userService.getUserByAuth0Id as unknown as MockFn;

describe('Channel Controller Unit Tests', () => {
  let req: any;
  let res: any;

  beforeEach(() => {
    jest.clearAllMocks();

    req = {
      body: {}
    };

    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn()
    };
  });

  describe('validateChannel', () => {
    it('should return 400 if no channel identifier is provided', async () => {
      await validateChannel(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        status: 'error',
        message: 'Channel identifier is required'
      });
    });

    it('should return channel data for a valid channel', async () => {
      const mockChannel = {
        items: [{
          id: 'test-channel-id',
          snippet: {
            title: 'Test Channel',
            description: 'Test Description',
            thumbnails: {
              default: {
                url: 'https://example.com/thumbnail.jpg'
              }
            }
          },
          statistics: {
            viewCount: '1000',
            subscriberCount: '5000',
            videoCount: '42'
          }
        }]
      };

      mockValidateYouTubeChannel.mockResolvedValue(mockChannel);

      req.body = { channelIdentifier: '@TestChannel' };

      await validateChannel(req, res);

      expect(mockValidateYouTubeChannel).toHaveBeenCalledWith('@TestChannel', expect.any(String));
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        status: 'success',
        data: {
          channel: {
            id: 'test-channel-id',
            name: 'Test Channel',
            description: 'Test Description',
            thumbnailUrl: 'https://example.com/thumbnail.jpg',
            videoCount: 42,
            subscriberCount: '5000',
            viewCount: '1000'
          }
        }
      });
    });

    it('should return 404 when channel is not found', async () => {
      mockValidateYouTubeChannel.mockResolvedValue({ items: [] });

      req.body = { channelIdentifier: '@NonExistentChannel' };

      await validateChannel(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({
        status: 'error',
        message: 'Channel not found'
      });
    });

    it('should return 500 when YouTube API call fails', async () => {
      mockValidateYouTubeChannel.mockRejectedValue(new Error('API error'));

      req.body = { channelIdentifier: '@TestChannel' };

      await validateChannel(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        status: 'error',
        message: 'Failed to validate channel'
      });
    });
  });

  describe('getAllChannels (GET /api/channels)', () => {
    // One channel and one API collection (migration 015) for user-1, plus another user's channel.
    const rows = [
      { id: 'ch-1', userId: 'user-1', kind: 'channel', name: 'A channel' },
      { id: 'col-1', userId: 'user-1', kind: 'collection', name: 'Transcription 2026-10-17T00:00:00Z' },
      { id: 'ch-2', userId: 'user-2', kind: 'channel', name: 'Someone else' }
    ];
    let next: MockFn;

    beforeEach(() => {
      next = jest.fn();
      req = { user: { userId: 'auth0|user-1' } };
      mockGetUserByAuth0Id.mockResolvedValue({ id: 'user-1' });
      // Evaluates the equality where-clause the controller passes, so a missing kind filter leaks col-1
      mockChannelFindAll.mockImplementation(async (opts: unknown) =>
        rows
          .filter(r => Object.entries((opts as { where: Record<string, unknown> }).where)
            .every(([k, v]) => (r as Record<string, unknown>)[k] === v))
          .map(r => ({ ...r, toJSON: () => ({ ...r }) })));
      mockVideoFindAll.mockResolvedValue([]);
    });

    it('queries kind = channel for the signed-in user only', async () => {
      await getAllChannels(req, res, next);

      expect(mockChannelFindAll).toHaveBeenCalledWith(expect.objectContaining({
        where: { userId: 'user-1', kind: 'channel' }
      }));
    });

    it('does not list API collections', async () => {
      await getAllChannels(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      const channels = res.json.mock.calls[0][0].data.channels as Array<{ id: string }>;
      expect(channels.map(c => c.id)).toEqual(['ch-1']);
    });
  });
});
