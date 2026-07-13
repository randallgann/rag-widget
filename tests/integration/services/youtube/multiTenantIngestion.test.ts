/**
 * multiTenantIngestion.test.ts
 * Owner: 18-06 / Task 1 / Wave 3 (MULTI-01 closure)
 *
 * Integration test for MULTI-01: two different users each add the same YouTube channel
 * (same youtube_id set). Each user's ingestion must produce video rows scoped to their
 * own channelId — independent per-channel rows, not deduped to a single global row.
 *
 * Invariants asserted (the MULTI-01 truths):
 *   - User A's bulkCreate records all carry channelId === chan-a
 *   - User B's bulkCreate records all carry channelId === chan-b
 *   - The same youtube_id ('video1', 'video2') appears in BOTH users' bulkCreate calls
 *     (i.e., it is NOT deduped away — each user gets an independent row)
 *   - Neither call's updateOnDuplicate includes any D-09 processing/selection column
 *
 * NOTE: This test may not be fully green until migration 011 is applied to the live DB
 * (see 18-06 checkpoint:human-action). The test logic itself is correct; DB-level
 * constraint enforcement is validated in Task 2 after the migration is applied.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';

// ---- Mock GCP clients (avoid real network/credentials at construction) ----
// KC-16: the resolver now imports the KnowledgeContext model, so it must be mocked here
// alongside the other models — otherwise the real model loads src/config/db and this suite
// (which stubs config/environment) blows up at import time.
// Plain functions, not jest.fn() — see the config/db mock note: `jest.resetAllMocks()` would
// wipe their implementations and ensureKnowledgeContext's lookup would return undefined.
// This suite asserts nothing about the registry; it just needs it to resolve.
jest.mock('../../../../src/db/models/KnowledgeContext', () => ({
  __esModule: true,
  default: {
    findByPk: async () => null,
    findOne: async () => ({ id: 'kc-1', userId: 'u1', contextId: 'ctx', origin: 'channel' }),
    bulkCreate: async () => [],
  },
}));

jest.mock('@google-cloud/pubsub', () => ({
  PubSub: jest.fn().mockImplementation(() => ({
    subscription: jest.fn().mockReturnValue({
      exists: jest.fn().mockImplementation(() => Promise.resolve([true])),
      on: jest.fn(),
      close: jest.fn(),
    }),
  })),
}));

jest.mock('@google-cloud/storage', () => ({
  Storage: jest.fn().mockImplementation(() => ({})),
}));

jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

jest.mock('../../../../src/config/environment', () => ({
  __esModule: true,
  config: {
    gcp: {
      projectId: 'test-project',
      pubsub: {
        videoProcessingResultsTopic: 'test-results-topic',
        videoProcessingResultsSubscription: 'test-results-sub',
      },
    },
    kernelApi: {
      baseUrl: 'http://test-chat-copilot:3080',
    },
  },
}));

// ---- Model mocks ----
jest.mock('../../../../src/db/models/Video', () => ({
  __esModule: true,
  default: {
    findOne: jest.fn(),
    findByPk: jest.fn(),
    findAll: jest.fn(),
    bulkCreate: jest.fn(),
    count: jest.fn(),
    upsert: jest.fn(),
  },
}));

jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: {
    create: jest.fn(),
    findByPk: jest.fn(),
    findOne: jest.fn(),
    findAll: jest.fn(),
    update: jest.fn(),
  },
}));

jest.mock('../../../../src/db/models/Upload', () => ({
  __esModule: true,
  default: {
    findByPk: jest.fn(),
    update: jest.fn(),
  },
}));

jest.mock('../../../../src/db/models/Folder', () => ({
  __esModule: true,
  default: {
    findByPk: jest.fn(),
  },
}));

jest.mock('../../../../src/db/models/Widget', () => ({
  __esModule: true,
  default: {
    findByPk: jest.fn(),
    findOne: jest.fn(),
    update: jest.fn(),
  },
}));

jest.mock('../../../../src/db/models/ContentSource', () => ({
  __esModule: true,
  default: {
    findByPk: jest.fn(),
    findOne: jest.fn(),
    update: jest.fn(),
  },
}));

// Mock the shared sequelize instance (db.ts destructures config.database at import).
jest.mock('../../../../src/config/db', () => ({
  __esModule: true,
  default: {
    where: jest.fn((left: any, right: any) => ({ __seqWhere: true, left, right })),
    json: jest.fn((path: string) => ({ __seqJson: path })),
    // KC-17: channel creation commits the channel row + its knowledge_contexts row + the FK in
    // one transaction. Run the callback inline — this suite is about per-channel ingest scoping.
    //
    // NOTE: a plain function, deliberately NOT jest.fn() — this suite calls `jest.resetAllMocks()`
    // in beforeEach, which would wipe a jest.fn's implementation and make the transaction return
    // undefined (so `createChannelWithMetadata` would get an undefined channel back).
    transaction: (cb: any) => cb({ id: 'mock-tx' }),
  },
}));

// ---- Mock the YouTube fetcher (external API boundary) ----
jest.mock('../../../../src/services/youtube/videoFetcher', () => ({
  __esModule: true,
  fetchVideoDetails: jest.fn(),
  fetchNewVideoIds: jest.fn(),
  fetchPlaylistVideos: jest.fn(),
  fetchChannelVideos: jest.fn(),
  getUploadsPlaylistId: jest.fn((channelId: string) => channelId.replace(/^UC/, 'UU')),
  extractVideoIdsFromPlaylistItems: jest.fn(),
  extractVideoIdsFromSearchResults: jest.fn(),
  filterVideosByPrivacy: jest.fn(),
  ChannelType: {},
}));

// ---- Mock kernelService (called during channel creation) ----
jest.mock('../../../../src/services/kernel/kernelService', () => ({
  __esModule: true,
  kernelService: {
    createKernel: jest.fn(),
    updateKernel: jest.fn(),
    deleteKernel: jest.fn(),
  },
}));

// ---- Imports after mocks ----
import { ChannelService } from '../../../../src/services/youtube/channelService';
import Channel from '../../../../src/db/models/Channel';
import Video from '../../../../src/db/models/Video';
import {
  fetchVideoDetails,
  fetchPlaylistVideos,
  extractVideoIdsFromPlaylistItems,
  filterVideosByPrivacy,
} from '../../../../src/services/youtube/videoFetcher';

type MockFn = jest.Mock<any>;

// ---- Shared test fixtures ----

/** The YouTube channel details both users add (same external channel). */
const YT_CHANNEL_ID = 'UCshared-channel-youtube-id';
const SHARED_API_KEY = 'test-api-key';

const sharedChannelDetails = {
  id: YT_CHANNEL_ID,
  name: 'Shared Test Channel',
  description: 'A channel both users add',
  thumbnailUrl: 'https://example.com/thumbnail.jpg',
  videoCount: 2,
  subscriberCount: '1000',
  viewCount: '5000',
};

/** Playlist response returning the two shared video IDs. */
const mockPlaylistResponse = {
  kind: 'youtube#playlistItemListResponse',
  etag: 'playlist_etag',
  pageInfo: { totalResults: 2, resultsPerPage: 50 },
  items: [
    {
      kind: 'youtube#playlistItem',
      etag: 'item_etag_1',
      id: 'playlist-item-1',
      snippet: {
        publishedAt: '2023-01-01T00:00:00Z',
        channelId: YT_CHANNEL_ID,
        title: 'Video 1',
        description: 'Description 1',
        thumbnails: { default: { url: 'https://example.com/t1.jpg', width: 120, height: 90 } },
        channelTitle: 'Shared Test Channel',
        playlistId: 'UUshared-channel-youtube-id',
        position: 0,
        resourceId: { kind: 'youtube#video', videoId: 'video1' },
      },
      contentDetails: { videoId: 'video1', videoPublishedAt: '2023-01-01T00:00:00Z' },
    },
    {
      kind: 'youtube#playlistItem',
      etag: 'item_etag_2',
      id: 'playlist-item-2',
      snippet: {
        publishedAt: '2023-01-02T00:00:00Z',
        channelId: YT_CHANNEL_ID,
        title: 'Video 2',
        description: 'Description 2',
        thumbnails: { default: { url: 'https://example.com/t2.jpg', width: 120, height: 90 } },
        channelTitle: 'Shared Test Channel',
        playlistId: 'UUshared-channel-youtube-id',
        position: 1,
        resourceId: { kind: 'youtube#video', videoId: 'video2' },
      },
      contentDetails: { videoId: 'video2', videoPublishedAt: '2023-01-02T00:00:00Z' },
    },
  ],
};

/** Full video details response for 'video1' and 'video2'. */
const mockVideoDetailsResponse = {
  kind: 'youtube#videoListResponse',
  etag: 'video_details_etag',
  pageInfo: { totalResults: 2, resultsPerPage: 2 },
  items: [
    {
      id: 'video1',
      snippet: {
        publishedAt: '2023-01-01T00:00:00Z',
        channelId: YT_CHANNEL_ID,
        title: 'Video 1 Full',
        description: 'Full description 1',
        thumbnails: { default: { url: 'https://example.com/t1.jpg', width: 120, height: 90 } },
        channelTitle: 'Shared Test Channel',
        liveBroadcastContent: 'none',
        localized: { title: 'Video 1 Full', description: 'Full description 1' },
      },
      contentDetails: {
        duration: 'PT10M30S',
        dimension: '2d',
        definition: 'hd',
        caption: 'false',
        licensedContent: true,
        projection: 'rectangular',
      },
      statistics: { viewCount: '1000', likeCount: '100', favoriteCount: '0', commentCount: '50' },
      status: { privacyStatus: 'public' },
    },
    {
      id: 'video2',
      snippet: {
        publishedAt: '2023-01-02T00:00:00Z',
        channelId: YT_CHANNEL_ID,
        title: 'Video 2 Full',
        description: 'Full description 2',
        thumbnails: { default: { url: 'https://example.com/t2.jpg', width: 120, height: 90 } },
        channelTitle: 'Shared Test Channel',
        liveBroadcastContent: 'none',
        localized: { title: 'Video 2 Full', description: 'Full description 2' },
      },
      contentDetails: {
        duration: 'PT5M15S',
        dimension: '2d',
        definition: 'hd',
        caption: 'false',
        licensedContent: true,
        projection: 'rectangular',
      },
      statistics: { viewCount: '2000', likeCount: '200', favoriteCount: '0', commentCount: '75' },
      status: { privacyStatus: 'public' },
    },
  ],
};

/** The D-09 forbidden columns that must NEVER appear in any updateOnDuplicate list. */
const D09_FORBIDDEN_COLUMNS = [
  'processingStatus',
  'selectedForProcessing',
  'processingProgress',
  'processingError',
  'processingStage',
  'processingLastUpdated',
];

describe('MULTI-01: two users, same YouTube channel, independent per-channel video rows', () => {
  let channelService: ChannelService;

  beforeEach(() => {
    jest.resetAllMocks();
    channelService = new ChannelService();

    // Set up YouTube fetcher mocks
    (fetchPlaylistVideos as MockFn).mockResolvedValue(mockPlaylistResponse);
    (extractVideoIdsFromPlaylistItems as MockFn).mockImplementation(
      (playlistResponse: any) =>
        playlistResponse.items
          .filter((item: any) => item.contentDetails?.videoId)
          .map((item: any) => item.contentDetails.videoId)
    );
    (fetchVideoDetails as MockFn).mockResolvedValue(mockVideoDetailsResponse);
    // filterVideosByPrivacy returns the response unchanged (all public)
    (filterVideosByPrivacy as MockFn).mockImplementation(
      (response: any, _channelType: any) => response
    );

    // Video model default mocks
    (Video.findAll as MockFn).mockResolvedValue([]);
    (Video.count as MockFn).mockResolvedValue(2);
    (Video.bulkCreate as MockFn).mockImplementation((records: any[]) =>
      Promise.resolve(records.map((r: any, i: number) => ({ id: `db-video-id-${i}`, ...r })))
    );

    // Channel.create returns a channel whose id reflects which user added it
    // The beforeEach sets a default; each test overrides as needed per call.
    (Channel.create as MockFn).mockResolvedValue({
      ...sharedChannelDetails,
      id: 'chan-a', // overridden per test
      userId: 'u1',
      folderId: null,
      update: async () => undefined,
    } as any);
  });

  it('each user gets bulkCreate records scoped to their own channelId (not the other user\'s)', async () => {
    // User A adds the channel → Channel.create returns chan-a
    (Channel.create as MockFn).mockResolvedValueOnce({
      ...sharedChannelDetails,
      id: 'chan-a',
      userId: 'u1',
      folderId: null,
      update: async () => undefined,
    } as any);
    await channelService.createChannelWithMetadata(sharedChannelDetails, 'user-a', SHARED_API_KEY);

    // Capture User A's bulkCreate calls
    const callsAfterUserA = (Video.bulkCreate as MockFn).mock.calls.slice();

    jest.clearAllMocks();
    // Re-apply mocks after clearAllMocks
    (fetchPlaylistVideos as MockFn).mockResolvedValue(mockPlaylistResponse);
    (extractVideoIdsFromPlaylistItems as MockFn).mockImplementation(
      (playlistResponse: any) =>
        playlistResponse.items
          .filter((item: any) => item.contentDetails?.videoId)
          .map((item: any) => item.contentDetails.videoId)
    );
    (fetchVideoDetails as MockFn).mockResolvedValue(mockVideoDetailsResponse);
    (filterVideosByPrivacy as MockFn).mockImplementation(
      (response: any, _channelType: any) => response
    );
    (Video.findAll as MockFn).mockResolvedValue([]);
    (Video.count as MockFn).mockResolvedValue(2);
    (Video.bulkCreate as MockFn).mockImplementation((records: any[]) =>
      Promise.resolve(records.map((r: any, i: number) => ({ id: `db-video-id-${i}`, ...r })))
    );

    // User B adds the same channel → Channel.create returns chan-b
    (Channel.create as MockFn).mockResolvedValueOnce({
      ...sharedChannelDetails,
      id: 'chan-b',
      userId: 'u1',
      folderId: null,
      update: async () => undefined,
    } as any);
    await channelService.createChannelWithMetadata(sharedChannelDetails, 'user-b', SHARED_API_KEY);

    const callsAfterUserB = (Video.bulkCreate as MockFn).mock.calls.slice();

    // ASSERTION 1: User A's bulkCreate records must all carry channelId === 'chan-a'
    expect(callsAfterUserA.length).toBeGreaterThan(0);
    for (const [records] of callsAfterUserA) {
      for (const record of (records as any[])) {
        expect(record.channelId).toBe('chan-a');
      }
    }

    // ASSERTION 2: User B's bulkCreate records must all carry channelId === 'chan-b'
    expect(callsAfterUserB.length).toBeGreaterThan(0);
    for (const [records] of callsAfterUserB) {
      for (const record of (records as any[])) {
        expect(record.channelId).toBe('chan-b');
      }
    }
  });

  it('the same youtube_id appears in both users\' bulkCreate calls (independent rows, not deduped)', async () => {
    const bulkCreateCallsPerUser: Array<{ userId: string; calls: any[][] }> = [];

    // User A
    (Channel.create as MockFn).mockResolvedValueOnce({ ...sharedChannelDetails, id: 'chan-a', userId: 'u1', folderId: null, update: async () => undefined } as any);
    (Video.bulkCreate as MockFn).mockImplementation((records: any[]) =>
      Promise.resolve(records.map((r: any, i: number) => ({ id: `a-${i}`, ...r })))
    );
    await channelService.createChannelWithMetadata(sharedChannelDetails, 'user-a', SHARED_API_KEY);
    const userACalls = (Video.bulkCreate as MockFn).mock.calls.map((c: any) => c);
    bulkCreateCallsPerUser.push({ userId: 'user-a', calls: userACalls });

    jest.clearAllMocks();
    // Re-apply mocks after clearAllMocks
    (fetchPlaylistVideos as MockFn).mockResolvedValue(mockPlaylistResponse);
    (extractVideoIdsFromPlaylistItems as MockFn).mockImplementation(
      (playlistResponse: any) =>
        playlistResponse.items
          .filter((item: any) => item.contentDetails?.videoId)
          .map((item: any) => item.contentDetails.videoId)
    );
    (fetchVideoDetails as MockFn).mockResolvedValue(mockVideoDetailsResponse);
    (filterVideosByPrivacy as MockFn).mockImplementation(
      (response: any, _channelType: any) => response
    );
    (Video.findAll as MockFn).mockResolvedValue([]);
    (Video.count as MockFn).mockResolvedValue(2);

    // User B
    (Channel.create as MockFn).mockResolvedValueOnce({ ...sharedChannelDetails, id: 'chan-b', userId: 'u1', folderId: null, update: async () => undefined } as any);
    (Video.bulkCreate as MockFn).mockImplementation((records: any[]) =>
      Promise.resolve(records.map((r: any, i: number) => ({ id: `b-${i}`, ...r })))
    );
    await channelService.createChannelWithMetadata(sharedChannelDetails, 'user-b', SHARED_API_KEY);
    const userBCalls = (Video.bulkCreate as MockFn).mock.calls.map((c: any) => c);
    bulkCreateCallsPerUser.push({ userId: 'user-b', calls: userBCalls });

    // Collect all youtube_ids per user
    const youtubeIdsForUser = (calls: any[][]) => {
      const ids = new Set<string>();
      for (const [records] of calls) {
        for (const record of (records as any[])) {
          if (record.youtubeId) ids.add(record.youtubeId);
        }
      }
      return ids;
    };

    const userAIds = youtubeIdsForUser(bulkCreateCallsPerUser[0].calls);
    const userBIds = youtubeIdsForUser(bulkCreateCallsPerUser[1].calls);

    // ASSERTION 3: 'video1' and 'video2' appear for BOTH users (independent rows, not deduped)
    expect(userAIds.has('video1')).toBe(true);
    expect(userAIds.has('video2')).toBe(true);
    expect(userBIds.has('video1')).toBe(true);
    expect(userBIds.has('video2')).toBe(true);
  });

  it('neither user\'s ingestion includes D-09 processing/selection columns in updateOnDuplicate (MULTI-01 + D-09)', async () => {
    const allBulkCreateCalls: any[][] = [];

    // User A ingestion
    (Channel.create as MockFn).mockResolvedValueOnce({ ...sharedChannelDetails, id: 'chan-a', userId: 'u1', folderId: null, update: async () => undefined } as any);
    (Video.bulkCreate as MockFn).mockImplementation((records: any[]) => {
      return Promise.resolve(records.map((r: any, i: number) => ({ id: `a-${i}`, ...r })));
    });
    await channelService.createChannelWithMetadata(sharedChannelDetails, 'user-a', SHARED_API_KEY);
    allBulkCreateCalls.push(...(Video.bulkCreate as MockFn).mock.calls);

    jest.clearAllMocks();
    // Re-apply mocks after clearAllMocks
    (fetchPlaylistVideos as MockFn).mockResolvedValue(mockPlaylistResponse);
    (extractVideoIdsFromPlaylistItems as MockFn).mockImplementation(
      (playlistResponse: any) =>
        playlistResponse.items
          .filter((item: any) => item.contentDetails?.videoId)
          .map((item: any) => item.contentDetails.videoId)
    );
    (fetchVideoDetails as MockFn).mockResolvedValue(mockVideoDetailsResponse);
    (filterVideosByPrivacy as MockFn).mockImplementation(
      (response: any, _channelType: any) => response
    );
    (Video.findAll as MockFn).mockResolvedValue([]);
    (Video.count as MockFn).mockResolvedValue(2);

    // User B ingestion
    (Channel.create as MockFn).mockResolvedValueOnce({ ...sharedChannelDetails, id: 'chan-b', userId: 'u1', folderId: null, update: async () => undefined } as any);
    (Video.bulkCreate as MockFn).mockImplementation((records: any[]) => {
      return Promise.resolve(records.map((r: any, i: number) => ({ id: `b-${i}`, ...r })));
    });
    await channelService.createChannelWithMetadata(sharedChannelDetails, 'user-b', SHARED_API_KEY);
    allBulkCreateCalls.push(...(Video.bulkCreate as MockFn).mock.calls);

    // ASSERTION 4: No bulkCreate call for either user contains any D-09 forbidden column
    expect(allBulkCreateCalls.length).toBeGreaterThan(0);
    for (const [_records, options] of allBulkCreateCalls) {
      if (options?.updateOnDuplicate) {
        for (const forbidden of D09_FORBIDDEN_COLUMNS) {
          expect(options.updateOnDuplicate).not.toContain(forbidden);
        }
      }
    }
  });
});
