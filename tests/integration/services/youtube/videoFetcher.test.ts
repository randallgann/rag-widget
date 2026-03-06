import { describe, it, expect, beforeAll } from '@jest/globals';
import {
  fetchChannelVideos,
  fetchVideoDetails,
  extractVideoId,
  extractVideoIdsFromSearchResults,
  filterVideosByPrivacy,
  canProcessVideo,
  ChannelType
} from '../../../../src/services/youtube/videoFetcher';
import { config } from '../../../../src/config/environment';
import { YouTubeSearchListResponse, YouTubeVideoListResponse } from '../../../../src/services/youtube/types';

// node-fetch types not currently needed (mock testing code commented out)

// Mock fetch implementation for testing
//const mockFetch = jest.fn() as jest.MockedFunction<FetchLike>;

//const mockFetch = jest.fn() as jest.MockedFunction<typeof fetch>;

describe('YouTube Video Fetcher', () => {
  let apiKey: string = '';

  beforeAll(() => {
    // Get API key from environment or use a test key
    apiKey = config.youtube?.apiKey || '';
    console.log('Using API key:', apiKey ? apiKey : 'No API key available');
  });

//   beforeEach(() => {
//     mockFetch.mockClear();
//   });

  describe('extractVideoId', () => {
    it('should extract video ID from youtube.com/watch URL', () => {
      const url = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
      expect(extractVideoId(url)).toBe('dQw4w9WgXcQ');
    });

    it('should extract video ID from youtu.be URL', () => {
      const url = 'https://youtu.be/dQw4w9WgXcQ';
      expect(extractVideoId(url)).toBe('dQw4w9WgXcQ');
    });

    it('should extract video ID from youtube.com/embed URL', () => {
      const url = 'https://www.youtube.com/embed/dQw4w9WgXcQ';
      expect(extractVideoId(url)).toBe('dQw4w9WgXcQ');
    });

    it('should extract video ID from youtube.com/v URL', () => {
      const url = 'https://www.youtube.com/v/dQw4w9WgXcQ';
      expect(extractVideoId(url)).toBe('dQw4w9WgXcQ');
    });

    it('should return null for invalid URLs', () => {
      const url = 'https://example.com';
      expect(extractVideoId(url)).toBeNull();
    });
  });

  describe('extractVideoIdsFromSearchResults', () => {
    it('should extract video IDs from search results', () => {
      const mockSearchResults: YouTubeSearchListResponse = {
        kind: 'youtube#searchListResponse',
        etag: 'etag',
        pageInfo: {
          totalResults: 2,
          resultsPerPage: 2
        },
        items: [
          {
            kind: 'youtube#searchResult',
            etag: 'etag1',
            id: {
              kind: 'youtube#video',
              videoId: 'video1'
            },
            snippet: {
              publishedAt: '2021-01-01T00:00:00Z',
              channelId: 'channel1',
              title: 'Video 1',
              description: 'Description 1',
              thumbnails: {
                default: {
                  url: 'https://example.com/1.jpg',
                  width: 120,
                  height: 90
                },
                medium: {
                  url: 'https://example.com/1_medium.jpg',
                  width: 320,
                  height: 180
                },
                high: {
                  url: 'https://example.com/1_high.jpg',
                  width: 480,
                  height: 360
                }
              },
              channelTitle: 'Channel 1',
              liveBroadcastContent: 'none',
              publishTime: '2021-01-01T00:00:00Z'
            }
          },
          {
            kind: 'youtube#searchResult',
            etag: 'etag2',
            id: {
              kind: 'youtube#video',
              videoId: 'video2'
            },
            snippet: {
              publishedAt: '2021-01-02T00:00:00Z',
              channelId: 'channel1',
              title: 'Video 2',
              description: 'Description 2',
              thumbnails: {
                default: {
                  url: 'https://example.com/2.jpg',
                  width: 120,
                  height: 90
                },
                medium: {
                  url: 'https://example.com/2_medium.jpg',
                  width: 320,
                  height: 180
                },
                high: {
                  url: 'https://example.com/2_high.jpg',
                  width: 480,
                  height: 360
                }
              },
              channelTitle: 'Channel 1',
              liveBroadcastContent: 'none',
              publishTime: '2021-01-02T00:00:00Z'
            }
          }
        ]
      };

      const videoIds = extractVideoIdsFromSearchResults(mockSearchResults);
      expect(videoIds).toEqual(['video1', 'video2']);
    });

    it('should return empty array for empty results', () => {
      const emptyResults: YouTubeSearchListResponse = {
        kind: 'youtube#searchListResponse',
        etag: 'etag',
        pageInfo: {
          totalResults: 0,
          resultsPerPage: 0
        },
        items: []
      };

      const videoIds = extractVideoIdsFromSearchResults(emptyResults);
      expect(videoIds).toEqual([]);
    });
  });

  // These tests require a real API key to run
  const describeWithApiKey = config.youtube?.apiKey ? describe : describe.skip;
  describeWithApiKey('API integration', () => {
    // Use YouTube's official channel for testing - known to have public videos
    const testChannelId = 'UCBR8-60-B28hp2BmDPdntcQ'; // YouTube's official channel

    it('should fetch videos from a channel and log the response structure', async () => {
      // Only run test if we have an API key
      if (!apiKey) {
        console.log('Skipping API test - no API key available');
        return;
      }

      const response = await fetchChannelVideos(
        testChannelId,
        apiKey,
        5 // Just fetch a few videos
      );

      // Log the response structure to help with debugging and understanding
      console.log('Channel videos response structure:');
      console.log(JSON.stringify({
        kind: response?.kind,
        etag: response?.etag,
        pageInfo: response?.pageInfo,
        nextPageToken: response?.nextPageToken,
        itemsCount: response?.items?.length,
        firstItem: response?.items?.[0] ? {
          kind: response.items[0].kind,
          id: response.items[0].id,
          snippet: {
            title: response.items[0].snippet.title,
            publishedAt: response.items[0].snippet.publishedAt,
            // Just log a subset for clarity
          }
        } : null
      }, null, 2));

      expect(response).not.toBeNull();
      expect(response?.items?.length).toBeGreaterThan(0);
    });

    it('should fetch video details and log the response structure', async () => {
      // Only run test if we have an API key
      if (!apiKey) {
        console.log('Skipping API test - no API key available');
        return;
      }

      // First, get video IDs from the channel
      const channelVideos = await fetchChannelVideos(
        testChannelId,
        apiKey,
        2 // Just fetch a couple videos
      );

      const videoIds = extractVideoIdsFromSearchResults(channelVideos!);
      expect(videoIds.length).toBeGreaterThan(0);

      // Then fetch details for those videos
      const videoDetails = await fetchVideoDetails(videoIds, apiKey);

      // Log the response structure to help with debugging and understanding
      console.log('Video details response structure:');
      console.log(JSON.stringify({
        kind: videoDetails?.kind,
        etag: videoDetails?.etag,
        pageInfo: videoDetails?.pageInfo,
        itemsCount: videoDetails?.items?.length,
        firstItem: videoDetails?.items?.[0] ? {
          id: videoDetails.items[0].id,
          snippet: {
            title: videoDetails.items[0].snippet.title,
            description: videoDetails.items[0].snippet.description.substring(0, 100) + '...',
            // Just log a subset for clarity
          },
          contentDetails: {
            duration: videoDetails.items[0].contentDetails.duration,
            // Add more fields as needed
          },
          statistics: {
            viewCount: videoDetails.items[0].statistics.viewCount,
            likeCount: videoDetails.items[0].statistics.likeCount,
            // Add more fields as needed
          }
        } : null
      }, null, 2));

      expect(videoDetails).not.toBeNull();
      expect(videoDetails?.items?.length).toBeGreaterThan(0);
    });
  });

//   describe('Mock API tests', () => {
//     // Create a simpler mock response that works with the tests
//     const mockResponse = (status: number, data: any) => {
//       // Create a simplified response with just the properties we need
//       const response = {
//         ok: status >= 200 && status < 300,
//         status,
//         statusText: status === 200 ? 'OK' : 'Error',
//         json: () => Promise.resolve(data)
//       };

//       // Cast to any first to avoid type errors
//       return Promise.resolve(response as any as Response);
//     };

//     // Our mockFetch is already properly typed

//     it('should handle channel videos fetch failure', async () => {
//       mockFetch.mockImplementation((_url: RequestInfo, _init?: RequestInit) => mockResponse(400, { error: 'Bad request' }));

//       const result = await fetchChannelVideos('invalid-channel', 'invalid-key', 10, undefined, mockFetch);
//       expect(result).toBeNull();
//     });

//     it('should handle video details fetch failure', async () => {
//       mockFetch.mockImplementation((_url: RequestInfo, _init?: RequestInit) => mockResponse(400, { error: 'Bad request' }));

//       const result = await fetchVideoDetails(['invalid-video'], 'invalid-key', mockFetch);
//       expect(result).toBeNull();
//     });

//     it('should return null when no video IDs are provided', async () => {
//       const result = await fetchVideoDetails([], 'test-key', mockFetch);
//       expect(result).toBeNull();
//       expect(mockFetch).not.toHaveBeenCalled();
//     });
//   });

  describe('filterVideosByPrivacy', () => {
    // Helper function to create mock video response
    const createMockVideoResponse = (videos: Array<{ id: string; privacyStatus?: 'public' | 'unlisted' | 'private' }>): YouTubeVideoListResponse => ({
      kind: 'youtube#videoListResponse',
      etag: 'test-etag',
      pageInfo: {
        totalResults: videos.length,
        resultsPerPage: videos.length
      },
      items: videos.map(v => ({
        id: v.id,
        snippet: {
          publishedAt: '2024-01-01T00:00:00Z',
          channelId: 'test-channel',
          title: `Video ${v.id}`,
          description: 'Test description',
          thumbnails: {
            default: { url: 'http://example.com/thumb.jpg', width: 120, height: 90 },
            medium: { url: 'http://example.com/thumb-m.jpg', width: 320, height: 180 },
            high: { url: 'http://example.com/thumb-h.jpg', width: 480, height: 360 }
          },
          channelTitle: 'Test Channel',
          tags: [],
          categoryId: '22',
          liveBroadcastContent: 'none',
          localized: { title: `Video ${v.id}`, description: 'Test description' }
        },
        contentDetails: {
          duration: 'PT10M30S',
          dimension: '2d',
          definition: 'hd',
          caption: 'false',
          licensedContent: false,
          projection: 'rectangular'
        },
        statistics: {
          viewCount: '1000',
          likeCount: '100',
          favoriteCount: '0',
          commentCount: '10'
        },
        status: v.privacyStatus ? {
          uploadStatus: 'processed',
          privacyStatus: v.privacyStatus,
          license: 'youtube',
          embeddable: true,
          publicStatsViewable: true,
          madeForKids: false
        } : undefined
      }))
    });

    it('should return null if videoDetails is null', () => {
      const result = filterVideosByPrivacy(null, 'public');
      expect(result).toBeNull();
    });

    it('should return original response if items array is empty', () => {
      const emptyResponse = createMockVideoResponse([]);
      const result = filterVideosByPrivacy(emptyResponse, 'public');
      expect(result).toEqual(emptyResponse);
    });

    describe('for public channels', () => {
      const channelType: ChannelType = 'public';

      it('should keep public videos', () => {
        const response = createMockVideoResponse([
          { id: 'video1', privacyStatus: 'public' }
        ]);
        const result = filterVideosByPrivacy(response, channelType);
        expect(result?.items.length).toBe(1);
        expect(result?.items[0].id).toBe('video1');
      });

      it('should keep unlisted videos', () => {
        const response = createMockVideoResponse([
          { id: 'video1', privacyStatus: 'unlisted' }
        ]);
        const result = filterVideosByPrivacy(response, channelType);
        expect(result?.items.length).toBe(1);
        expect(result?.items[0].id).toBe('video1');
      });

      it('should filter out private videos', () => {
        const response = createMockVideoResponse([
          { id: 'video1', privacyStatus: 'private' }
        ]);
        const result = filterVideosByPrivacy(response, channelType);
        expect(result?.items.length).toBe(0);
      });

      it('should filter mixed privacy statuses correctly', () => {
        const response = createMockVideoResponse([
          { id: 'public1', privacyStatus: 'public' },
          { id: 'private1', privacyStatus: 'private' },
          { id: 'unlisted1', privacyStatus: 'unlisted' },
          { id: 'private2', privacyStatus: 'private' },
          { id: 'public2', privacyStatus: 'public' }
        ]);
        const result = filterVideosByPrivacy(response, channelType);
        expect(result?.items.length).toBe(3);
        expect(result?.items.map(i => i.id)).toEqual(['public1', 'unlisted1', 'public2']);
        expect(result?.pageInfo.totalResults).toBe(3);
      });
    });

    describe('for owned channels', () => {
      const channelType: ChannelType = 'owned';

      it('should keep all videos including private ones', () => {
        const response = createMockVideoResponse([
          { id: 'public1', privacyStatus: 'public' },
          { id: 'private1', privacyStatus: 'private' },
          { id: 'unlisted1', privacyStatus: 'unlisted' }
        ]);
        const result = filterVideosByPrivacy(response, channelType);
        expect(result?.items.length).toBe(3);
        expect(result?.items.map(i => i.id)).toEqual(['public1', 'private1', 'unlisted1']);
      });

      it('should keep private videos for future OAuth support', () => {
        const response = createMockVideoResponse([
          { id: 'private1', privacyStatus: 'private' },
          { id: 'private2', privacyStatus: 'private' }
        ]);
        const result = filterVideosByPrivacy(response, channelType);
        expect(result?.items.length).toBe(2);
      });
    });
  });

  describe('canProcessVideo', () => {
    describe('for any channel type', () => {
      it('should return true for public videos', () => {
        expect(canProcessVideo('public', 'public')).toBe(true);
        expect(canProcessVideo('public', 'owned')).toBe(true);
      });

      it('should return true for unlisted videos', () => {
        expect(canProcessVideo('unlisted', 'public')).toBe(true);
        expect(canProcessVideo('unlisted', 'owned')).toBe(true);
      });

      it('should return false for private videos (OAuth not implemented)', () => {
        // Private videos cannot be processed without OAuth, regardless of channel type
        expect(canProcessVideo('private', 'public')).toBe(false);
        expect(canProcessVideo('private', 'owned')).toBe(false);
      });

      it('should return true for null/undefined privacy status (legacy data)', () => {
        expect(canProcessVideo(null, 'public')).toBe(true);
        expect(canProcessVideo(null, 'owned')).toBe(true);
        expect(canProcessVideo(undefined, 'public')).toBe(true);
        expect(canProcessVideo(undefined, 'owned')).toBe(true);
      });
    });
  });
});