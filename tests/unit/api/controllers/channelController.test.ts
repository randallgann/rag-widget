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
  default: { findOne: mockFn(), findByPk: mockFn(), create: mockFn(), init: mockFn() }
}));

jest.mock('@/db/models/Folder', () => ({
  __esModule: true,
  default: { findOne: mockFn(), findByPk: mockFn(), create: mockFn(), init: mockFn() }
}));

jest.mock('@/services/userService', () => ({
  __esModule: true,
  userService: { findOrCreateUser: mockFn(), findByAuth0Id: mockFn() }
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
import { validateChannel } from '@/api/controllers/channelController';
import * as youtubeService from '@/services/youtube/fetcher';

type MockFn = jest.Mock<any>;
const mockValidateYouTubeChannel = youtubeService.validateYouTubeChannel as MockFn;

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
});
