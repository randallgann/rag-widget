import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { ChannelService } from '../../../../src/services/youtube/channelService';
import Channel from '../../../../src/db/models/Channel';
import Video from '../../../../src/db/models/Video';
import {
  fetchChannelVideos,
  fetchVideoDetails,
  fetchPlaylistVideos,
  extractVideoIdsFromPlaylistItems,
  getUploadsPlaylistId
} from '../../../../src/services/youtube/videoFetcher';
import { mocked } from 'jest-mock';
import {
  YouTubeSearchListResponse,
  YouTubeVideoListResponse,
  YouTubePlaylistItemsResponse
} from '../../../../src/services/youtube/types';

// Mock dependencies
jest.mock('../../../../src/db/models/Channel');
jest.mock('../../../../src/db/models/Video');
jest.mock('../../../../src/services/youtube/videoFetcher');

// KC-17: channel creation now commits the channel row + its knowledge_contexts row + the FK in
// ONE transaction, so the service imports `sequelize` and the KnowledgeContext model. Mock both
// (the fake transaction just runs its callback) — this suite is about the YouTube ingest paths,
// not the registry; channelService.contextIdentity.test.ts owns the identity contract.
// The default export must stay a REAL Sequelize instance (it never connects — `new Sequelize()`
// only builds config): the models this suite does NOT mock still run `Model.init` against it.
// Only `transaction` is stubbed, to run its callback inline.
jest.mock('../../../../src/config/db', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Sequelize } = require('sequelize');
  const instance = new Sequelize('postgres://u:p@localhost:5432/testdb', { logging: false });
  instance.transaction = (cb: any) => cb({ id: 'mock-tx' });
  return { __esModule: true, default: instance };
});

// NOTE: plain async functions, deliberately NOT jest.fn() — this suite calls
// `jest.resetAllMocks()` in its beforeEach, which would wipe a jest.fn's implementation and make
// ensureKnowledgeContext's lookup return undefined. This suite makes no assertions about the
// registry (channelService.contextIdentity.test.ts owns that); it just needs it to resolve.
jest.mock('../../../../src/db/models/KnowledgeContext', () => ({
  __esModule: true,
  default: {
    bulkCreate: async () => [],
    findOne: async () => ({ id: 'kc-1', userId: 'u1', contextId: 'ctx', origin: 'channel' }),
    findByPk: async () => null,
  },
}));

// Import the function we need to mock
import { extractVideoIdsFromSearchResults } from '../../../../src/services/youtube/videoFetcher';

// Create mocked versions of the dependencies
const mockedFetchChannelVideos = mocked(fetchChannelVideos);
const mockedFetchVideoDetails = mocked(fetchVideoDetails);
const mockedExtractVideoIds = mocked(extractVideoIdsFromSearchResults);
const mockedFetchPlaylistVideos = mocked(fetchPlaylistVideos);
const mockedExtractVideoIdsFromPlaylistItems = mocked(extractVideoIdsFromPlaylistItems);
const mockedGetUploadsPlaylistId = mocked(getUploadsPlaylistId);
const mockedChannelCreate = mocked(Channel.create);
const mockedVideoBulkCreate = mocked(Video.bulkCreate);

describe('ChannelService', () => {
  // Sample test data
  const userId = 'test-user-id';
  const apiKey = 'test-api-key';
  const channelDetails = {
    id: 'UCtest-UCtest-channel-youtube-id',  // Start with UC for playlist ID conversion
    name: 'Test Channel',
    description: 'Channel description',
    thumbnailUrl: 'https://example.com/thumbnail.jpg',
    videoCount: 50,
    subscriberCount: '1000',
    viewCount: '5000'
  };

  // Mock video data
  const mockSearchResponse: YouTubeSearchListResponse = {
    kind: "youtube#searchListResponse",
    etag: "etag_value",
    pageInfo: {
      totalResults: 2,
      resultsPerPage: 2
    },
    items: [
      {
        kind: "youtube#searchResult",
        etag: "etag_search_1",
        id: {
          kind: "youtube#video",
          videoId: 'video1'
        },
        snippet: {
          publishedAt: '2023-01-01T00:00:00Z',
          channelId: 'UCtest-channel-youtube-id',
          title: 'Video 1',
          description: 'Description 1',
          thumbnails: {
            default: {
              url: 'https://example.com/thumb1.jpg',
              width: 120,
              height: 90
            },
            medium: {
              url: 'https://example.com/thumb1_medium.jpg',
              width: 320,
              height: 180
            },
            high: {
              url: 'https://example.com/thumb1_high.jpg',
              width: 480,
              height: 360
            }
          },
          channelTitle: 'Test Channel',
          liveBroadcastContent: 'none',
          publishTime: '2023-01-01T00:00:00Z'
        }
      },
      {
        kind: "youtube#searchResult",
        etag: "etag_search_2",
        id: {
          kind: "youtube#video",
          videoId: 'video2'
        },
        snippet: {
          publishedAt: '2023-01-02T00:00:00Z',
          channelId: 'UCtest-channel-youtube-id',
          title: 'Video 2',
          description: 'Description 2', 
          thumbnails: {
            default: {
              url: 'https://example.com/thumb2.jpg',
              width: 120,
              height: 90
            },
            medium: {
              url: 'https://example.com/thumb2_medium.jpg',
              width: 320,
              height: 180
            },
            high: {
              url: 'https://example.com/thumb2_high.jpg',
              width: 480,
              height: 360
            }
          },
          channelTitle: 'Test Channel',
          liveBroadcastContent: 'none',
          publishTime: '2023-01-02T00:00:00Z'
        }
      }
    ]
  };

  // Mock playlist items response (used by fetchPlaylistVideos)
  const mockPlaylistResponse: YouTubePlaylistItemsResponse = {
    kind: "youtube#playlistItemListResponse",
    etag: "playlist_etag_value",
    pageInfo: {
      totalResults: 2,
      resultsPerPage: 50
    },
    items: [
      {
        kind: "youtube#playlistItem",
        etag: "playlist_item_etag_1",
        id: "playlist-item-id-1",
        snippet: {
          publishedAt: '2023-01-01T00:00:00Z',
          channelId: 'UCtest-UCtest-channel-youtube-id',
          title: 'Video 1',
          description: 'Description 1',
          thumbnails: {
            default: { url: 'https://example.com/thumb1.jpg', width: 120, height: 90 },
            medium: { url: 'https://example.com/thumb1_medium.jpg', width: 320, height: 180 },
            high: { url: 'https://example.com/thumb1_high.jpg', width: 480, height: 360 }
          },
          channelTitle: 'Test Channel',
          playlistId: 'UUtest-UCtest-channel-youtube-id',
          position: 0,
          resourceId: {
            kind: "youtube#video",
            videoId: 'video1'
          }
        },
        contentDetails: {
          videoId: 'video1',
          videoPublishedAt: '2023-01-01T00:00:00Z'
        }
      },
      {
        kind: "youtube#playlistItem",
        etag: "playlist_item_etag_2",
        id: "playlist-item-id-2",
        snippet: {
          publishedAt: '2023-01-02T00:00:00Z',
          channelId: 'UCtest-UCtest-channel-youtube-id',
          title: 'Video 2',
          description: 'Description 2',
          thumbnails: {
            default: { url: 'https://example.com/thumb2.jpg', width: 120, height: 90 },
            medium: { url: 'https://example.com/thumb2_medium.jpg', width: 320, height: 180 },
            high: { url: 'https://example.com/thumb2_high.jpg', width: 480, height: 360 }
          },
          channelTitle: 'Test Channel',
          playlistId: 'UUtest-UCtest-channel-youtube-id',
          position: 1,
          resourceId: {
            kind: "youtube#video",
            videoId: 'video2'
          }
        },
        contentDetails: {
          videoId: 'video2',
          videoPublishedAt: '2023-01-02T00:00:00Z'
        }
      }
    ]
  };

  const mockVideoDetailsResponse: YouTubeVideoListResponse = {
    kind: "youtube#videoListResponse",
    etag: "etag_value",
    pageInfo: {
      totalResults: 2,
      resultsPerPage: 2
    },
    items: [
      {
        id: 'video1',
        snippet: {
          publishedAt: '2023-01-01T00:00:00Z',
          channelId: 'UCtest-channel-youtube-id',
          title: 'Video 1 Full',
          description: 'Full description 1',
          thumbnails: {
            default: {
              url: 'https://example.com/thumb1.jpg',
              width: 120,
              height: 90
            },
            medium: {
              url: 'https://example.com/thumb1_medium.jpg',
              width: 320,
              height: 180
            },
            high: {
              url: 'https://example.com/thumb1_high.jpg',
              width: 480,
              height: 360
            }
          },
          channelTitle: 'Test Channel',
          tags: ['tag1', 'tag2'],
          categoryId: '22',
          liveBroadcastContent: 'none',
          localized: {
            title: 'Video 1 Full',
            description: 'Full description 1'
          }
        },
        contentDetails: {
          duration: 'PT10M30S',
          dimension: '2d',
          definition: 'hd',
          caption: 'false',
          licensedContent: true,
          projection: 'rectangular'
        },
        statistics: {
          viewCount: '1000',
          likeCount: '100',
          favoriteCount: '0',
          commentCount: '50'
        }
      },
      {
        id: 'video2',
        snippet: {
          publishedAt: '2023-01-02T00:00:00Z',
          channelId: 'UCtest-channel-youtube-id',
          title: 'Video 2 Full',
          description: 'Full description 2',
          thumbnails: {
            default: {
              url: 'https://example.com/thumb2.jpg',
              width: 120,
              height: 90
            },
            medium: {
              url: 'https://example.com/thumb2_medium.jpg',
              width: 320,
              height: 180
            },
            high: {
              url: 'https://example.com/thumb2_high.jpg',
              width: 480,
              height: 360
            }
          },
          channelTitle: 'Test Channel',
          categoryId: '22',
          liveBroadcastContent: 'none',
          localized: {
            title: 'Video 2 Full',
            description: 'Full description 2'
          }
        },
        contentDetails: {
          duration: 'PT5M15S',
          dimension: '2d',
          definition: 'hd',
          caption: 'false',
          licensedContent: true,
          projection: 'rectangular'
        },
        statistics: {
          viewCount: '2000',
          likeCount: '200',
          favoriteCount: '0',
          commentCount: '75'
        }
      }
    ]
  };

  let channelService: ChannelService;

  beforeEach(() => {
    // Reset mocks
    jest.resetAllMocks();

    // Mock getUploadsPlaylistId to return the proper playlist ID
    mockedGetUploadsPlaylistId.mockImplementation((channelId: string) => {
      // The real implementation replaces UC with UU
      return channelId.replace(/^UC/, 'UU');
    });

    // Mock implementation of fetchChannelVideos (legacy - kept for backwards compat)
    mockedFetchChannelVideos.mockResolvedValue(mockSearchResponse);
    mockedFetchVideoDetails.mockResolvedValue(mockVideoDetailsResponse);

    // Mock implementation of fetchPlaylistVideos (used by fetchAllVideoIdsForChannel)
    mockedFetchPlaylistVideos.mockResolvedValue(mockPlaylistResponse);

    // Mock implementation of extractVideoIdsFromPlaylistItems
    mockedExtractVideoIdsFromPlaylistItems.mockImplementation((playlistResponse) => {
      return playlistResponse.items
        .filter(item => item.contentDetails && item.contentDetails.videoId)
        .map(item => item.contentDetails.videoId);
    });

    // Mock implementation of extractVideoIdsFromSearchResults (legacy)
    mockedExtractVideoIds.mockImplementation((searchResults) => {
      return searchResults.items
        .filter(item => item.id && item.id.videoId)
        .map(item => item.id.videoId as string);
    });

    // Mock Channel.create to return a channel with an ID.
    // KC-17: a REAL `Channel.create` returns a full instance — `userId`, the identity columns,
    // and an `update()` method. Creation now materializes the knowledge-context identity from
    // exactly those, so the fixture has to look like the row it is standing in for.
    mockedChannelCreate.mockResolvedValue({
        ...channelDetails,
        id: 'db-channel-id',
        name: channelDetails.name,
        userId,
        folderId: null,
        contextId: null,
        qdrantCollectionName: null,
        knowledgeContextId: null,
        isNewRecord: false,
        dataValues: {
          id: 'db-channel-id',
          userId,
          folderId: null,
          contextId: null,
          qdrantCollectionName: null,
          knowledgeContextId: null,
        },
        update: jest.fn(async () => undefined),
    } as any);

    // Mock Video.bulkCreate to return the created videos
    mockedVideoBulkCreate.mockResolvedValue([
      { id: 'db-video-id-1', youtubeId: 'video1' } as unknown as Video,
      { id: 'db-video-id-2', youtubeId: 'video2' } as unknown as Video
    ]);

    // Mock Video.findAll to return empty array (no existing videos)
    const mockedVideoFindAll = mocked(Video.findAll);
    mockedVideoFindAll.mockResolvedValue([]);

    // Mock Video.count to return 0 (no existing videos)
    const mockedVideoCount = mocked(Video.count);
    mockedVideoCount.mockResolvedValue(0);

    // Instantiate the service
    channelService = new ChannelService();
  });

  describe('createChannelWithMetadata', () => {
    it('should create a channel in the database', async () => {
      await channelService.createChannelWithMetadata(channelDetails, userId, apiKey);

      // Verify Channel.create was called with the right arguments — and that it joined the
      // creation transaction (KC-17: the channel row and its registry linkage commit together).
      expect(Channel.create).toHaveBeenCalledWith({
        name: channelDetails.name,
        description: channelDetails.description,
        userId: userId,
        folderId: null,
        channelType: 'public',
        config: expect.objectContaining({
          youtubeChannelId: channelDetails.id,
          thumbnailUrl: channelDetails.thumbnailUrl,
          subscriberCount: channelDetails.subscriberCount,
          viewCount: channelDetails.viewCount,
          videoCount: channelDetails.videoCount,
          processingStatus: 'idle',
          totalProcessed: 0,
        }),
        status: 'active',
      }, { transaction: { id: 'mock-tx' } });
    });

    it('should fetch videos from YouTube API', async () => {
      await channelService.createChannelWithMetadata(channelDetails, userId, apiKey);

      // Verify fetchPlaylistVideos was called (implementation uses PlaylistItems API)
      // The uploads playlist ID is derived from channel ID: UC -> UU
      const uploadsPlaylistId = channelDetails.id.replace(/^UC/, 'UU');
      expect(fetchPlaylistVideos).toHaveBeenCalledWith(
        uploadsPlaylistId,
        apiKey,
        50, // Default maxResults
        undefined // No page token for first page
      );
    });

    it('should fetch video details for all retrieved videos', async () => {
      await channelService.createChannelWithMetadata(channelDetails, userId, apiKey);

      // Verify fetchVideoDetails was called with the right video IDs
      expect(fetchVideoDetails).toHaveBeenCalledWith(
        ['video1', 'video2'], // Video IDs from search results
        apiKey
      );
    });

    it('should store all video metadata in the database', async () => {
      // Call the method and store the result to check it
      const _result = await channelService.createChannelWithMetadata(channelDetails, userId, apiKey);

      // The implementation creates basic video records first, then updates with full details
      // First bulkCreate call creates basic records with minimal info
      expect(Video.bulkCreate).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({
            youtubeId: 'video1',
            channelId: 'db-channel-id',
            status: 'active',
            processingStatus: 'pending',
          }),
          expect.objectContaining({
            youtubeId: 'video2',
            channelId: 'db-channel-id',
            status: 'active',
            processingStatus: 'pending',
          })
        ]),
        expect.objectContaining({
          // D-09: on-conflict update set refreshes metadata only, never processing/selection columns
          updateOnDuplicate: expect.arrayContaining(['title', 'updatedAt'])
        })
      );
    });

    it('excludes processing/selection columns from every updateOnDuplicate list (MULTI-03, D-09)', async () => {
      await channelService.createChannelWithMetadata(channelDetails, userId, apiKey);

      const forbiddenColumns = [
        'processingStatus',
        'selectedForProcessing',
        'processingProgress',
        'processingError',
        'processingStage',
        'processingLastUpdated',
      ];

      const bulkCreateCalls = mockedVideoBulkCreate.mock.calls;
      // The ingestion path must have invoked bulkCreate at least once
      expect(bulkCreateCalls.length).toBeGreaterThan(0);

      bulkCreateCalls.forEach(([_records, options]: any) => {
        if (options?.updateOnDuplicate) {
          forbiddenColumns.forEach((col) => {
            expect(options.updateOnDuplicate).not.toContain(col);
          });
        }
      });
    });

    it('scopes ingestion records per-channel by including channelId (MULTI-03)', async () => {
      await channelService.createChannelWithMetadata(channelDetails, userId, apiKey);

      const bulkCreateCalls = mockedVideoBulkCreate.mock.calls;
      expect(bulkCreateCalls.length).toBeGreaterThan(0);

      // Every record passed to bulkCreate must carry a channelId so inserts/updates
      // land on the caller's own (channel_id, youtube_id) row, not another tenant's row
      bulkCreateCalls.forEach(([records]: any) => {
        expect(Array.isArray(records)).toBe(true);
        expect(records.length).toBeGreaterThan(0);
        records.forEach((record: any) => {
          expect(record).toEqual(
            expect.objectContaining({ channelId: 'db-channel-id' })
          );
        });
      });
    });

    it('should handle empty video results', async () => {
      // Mock empty playlist results
      const emptyPlaylistResponse: YouTubePlaylistItemsResponse = {
        kind: "youtube#playlistItemListResponse",
        etag: "empty_etag",
        pageInfo: {
          totalResults: 0,
          resultsPerPage: 0
        },
        items: []
      };

      mockedFetchPlaylistVideos.mockResolvedValue(emptyPlaylistResponse);

      // Make sure the extract function returns an empty array for empty results
      mockedExtractVideoIdsFromPlaylistItems.mockReturnValue([]);

      await channelService.createChannelWithMetadata(channelDetails, userId, apiKey);

      // Verify extractVideoIdsFromPlaylistItems was called once
      expect(extractVideoIdsFromPlaylistItems).toHaveBeenCalledTimes(1);
      expect(extractVideoIdsFromPlaylistItems).toHaveBeenCalledWith(emptyPlaylistResponse);

      // Verify fetchVideoDetails was not called
      expect(fetchVideoDetails).not.toHaveBeenCalled();

      // Verify Video.bulkCreate was called with an empty array
      // This doesn't get called if there are not videos - the code returns the Channel
      //expect(Video.bulkCreate).toHaveBeenCalledWith([]);
    });

    it('should handle pagination for channels with many videos', async () => {
      // Mock pagination in playlist results
      const firstPagePlaylistResults: YouTubePlaylistItemsResponse = {
        ...mockPlaylistResponse,
        nextPageToken: 'next-page-token'
      };

      const secondPagePlaylistResults: YouTubePlaylistItemsResponse = {
        kind: "youtube#playlistItemListResponse",
        etag: "playlist_etag_page2",
        pageInfo: {
          totalResults: 3,
          resultsPerPage: 50
        },
        items: [
          {
            kind: "youtube#playlistItem",
            etag: "playlist_item_etag_3",
            id: "playlist-item-id-3",
            snippet: {
              publishedAt: '2023-01-03T00:00:00Z',
              channelId: 'UCtest-UCtest-channel-youtube-id',
              title: 'Video 3',
              description: 'Description 3',
              thumbnails: {
                default: { url: 'https://example.com/thumb3.jpg', width: 120, height: 90 },
                medium: { url: 'https://example.com/thumb3_medium.jpg', width: 320, height: 180 },
                high: { url: 'https://example.com/thumb3_high.jpg', width: 480, height: 360 }
              },
              channelTitle: 'Test Channel',
              playlistId: 'UUtest-UCtest-channel-youtube-id',
              position: 2,
              resourceId: {
                kind: "youtube#video",
                videoId: 'video3'
              }
            },
            contentDetails: {
              videoId: 'video3',
              videoPublishedAt: '2023-01-03T00:00:00Z'
            }
          }
        ]
      };

      // Update mock implementations for this test case
      mockedFetchPlaylistVideos
        .mockResolvedValueOnce(firstPagePlaylistResults)
        .mockResolvedValueOnce(secondPagePlaylistResults);

      // Make sure the extract function is called with the correct results
      mockedExtractVideoIdsFromPlaylistItems
        .mockImplementationOnce(() => ['video1', 'video2']) // First page result
        .mockImplementationOnce(() => ['video3']);          // Second page result

      // Add third video to the mock video details response
      const extendedVideoDetailsResponse = {
        ...mockVideoDetailsResponse,
        items: [
          ...mockVideoDetailsResponse.items,
          {
            id: 'video3',
            snippet: {
              publishedAt: '2023-01-03T00:00:00Z',
              channelId: 'UCtest-channel-youtube-id',
              title: 'Video 3 Full',
              description: 'Full description 3',
              thumbnails: {
                default: { url: 'https://example.com/thumb3.jpg', width: 120, height: 90 },
                medium: { url: 'https://example.com/thumb3_medium.jpg', width: 320, height: 180 },
                high: { url: 'https://example.com/thumb3_high.jpg', width: 480, height: 360 }
              },
              channelTitle: 'Test Channel',
              categoryId: '22',
              liveBroadcastContent: 'none',
              localized: {
                title: 'Video 3 Full',
                description: 'Full description 3'
              }
            },
            contentDetails: {
              duration: 'PT3M15S',
              dimension: '2d',
              definition: 'hd',
              caption: 'false',
              licensedContent: true,
              projection: 'rectangular'
            },
            statistics: {
              viewCount: '3000',
              likeCount: '300',
              favoriteCount: '0',
              commentCount: '100'
            }
          }
        ]
      };

      mockedFetchVideoDetails.mockResolvedValue(extendedVideoDetailsResponse);

      await channelService.createChannelWithMetadata(channelDetails, userId, apiKey);

      // Verify fetchPlaylistVideos was called twice, second time with page token
      const uploadsPlaylistId = channelDetails.id.replace(/^UC/, 'UU');
      expect(fetchPlaylistVideos).toHaveBeenCalledTimes(2);
      expect(fetchPlaylistVideos).toHaveBeenNthCalledWith(
        2,
        uploadsPlaylistId,
        apiKey,
        50,
        'next-page-token'
      );

      // Verify extractVideoIdsFromPlaylistItems was called for both pages
      expect(extractVideoIdsFromPlaylistItems).toHaveBeenCalledTimes(2);

      // Verify fetchVideoDetails was called with all video IDs
      expect(fetchVideoDetails).toHaveBeenCalledWith(
        expect.arrayContaining(['video1', 'video2', 'video3']),
        apiKey
      );
    });

    it('should update channel with metadata fetch timestamp', async () => {
      // Mock Channel.update
      const mockedChannelUpdate = mocked(Channel.update);
      mockedChannelUpdate.mockResolvedValue([1]); // Typically returns number of rows updated

      await channelService.createChannelWithMetadata(channelDetails, userId, apiKey);

      // Get the channel ID from the mock Channel.create response
      //const dbChannelId = mockedChannelCreate.mock.results[0].value.id;

      // Verify Channel.update was called to update the timestamp
      expect(Channel.update).toHaveBeenCalledWith(
        expect.objectContaining({
          updatedAt: expect.any(Date)
        }),
        {
          where: { id: 'db-channel-id' }
        }
      );
    });
  });
});