import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * KC-08 — channel creation MATERIALIZES the knowledge-context identity at insert.
 *
 * The identity write goes through the REAL resolver (only the models are mocked), so this
 * suite also pins the contract KC-08 leans on: `Channel.create` returns a FULL instance, so
 * the resolver sees `contextId` as loaded-and-null and performs its lazy persist-back.
 */

// Mock the model + IO graph BEFORE importing the service (keeps src/config/db out of require).
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: { create: jest.fn(), update: jest.fn(), findByPk: jest.fn(), findOne: jest.fn(), findAll: jest.fn() },
}));

jest.mock('../../../../src/db/models/Folder', () => ({
  __esModule: true,
  default: { findByPk: jest.fn(), findOne: jest.fn() },
}));

jest.mock('../../../../src/db/models/Video', () => ({
  __esModule: true,
  default: { findAll: jest.fn(), findOne: jest.fn(), bulkCreate: jest.fn(), create: jest.fn(), count: jest.fn() },
}));

jest.mock('../../../../src/db/models/Upload', () => ({
  __esModule: true,
  default: { findAll: jest.fn(), destroy: jest.fn() },
}));

jest.mock('../../../../src/db/models/Widget', () => ({
  __esModule: true,
  default: { findByPk: jest.fn(), findAll: jest.fn() },
}));

jest.mock('../../../../src/services/youtube/videoFetcher', () => ({
  __esModule: true,
  fetchVideoDetails: jest.fn(),
  fetchNewVideoIds: jest.fn(),
  fetchPlaylistVideos: jest.fn(),
  getUploadsPlaylistId: jest.fn(),
  extractVideoIdsFromPlaylistItems: jest.fn(),
  filterVideosByPrivacy: jest.fn(),
}));

jest.mock('../../../../src/services/kernel/kernelService', () => ({
  __esModule: true,
  kernelService: { createKernelForChannel: jest.fn(), deleteKernelForChannel: jest.fn() },
}));

jest.mock('../../../../src/config/environment', () => ({
  __esModule: true,
  config: { youtube: { apiKey: 'test-key' } },
}));

import Channel from '../../../../src/db/models/Channel';
import Folder from '../../../../src/db/models/Folder';
import { logger } from '../../../../src/config/logger';
import { ChannelService, YouTubeChannelDetails } from '../../../../src/services/youtube/channelService';

type AnyMock = jest.Mock<(...args: any[]) => any>;

const mockedChannelCreate = Channel.create as unknown as AnyMock;
const mockedFolderFindByPk = Folder.findByPk as unknown as AnyMock;
const mockedLoggerWarn = logger.warn as unknown as AnyMock;

const CHANNEL_DETAILS: YouTubeChannelDetails = {
  id: 'UC-youtube-id',
  name: 'Test Channel',
  description: 'desc',
  thumbnailUrl: 'https://img',
  videoCount: 0,
  subscriberCount: '1',
  viewCount: '1',
};

/** A freshly created row: every attribute is present in dataValues, contextId is NULL. */
const makeCreatedChannel = (id: string, userId: string, folderId: string | null) => {
  const dataValues: Record<string, unknown> = {
    id,
    userId,
    folderId,
    contextId: null,
    qdrantCollectionName: null,
  };
  const update = jest.fn() as jest.Mock<(v: Record<string, unknown>) => Promise<unknown>>;
  update.mockResolvedValue(undefined);
  return { ...dataValues, dataValues, isNewRecord: false, update };
};

const service = new ChannelService();

beforeEach(() => {
  jest.clearAllMocks();
  // No videos -> createChannelWithMetadata early-returns right after the identity write.
  jest.spyOn(service as any, 'fetchAllVideoIdsForChannel').mockResolvedValue([] as never);
});

describe('KC-08 — channel creation writes both identity columns', () => {
  it('foldered channel persists contextId = folder.slug and the derived collection name', async () => {
    const channel = makeCreatedChannel('ch-1', 'u1', 'f-1');
    mockedChannelCreate.mockResolvedValue(channel);
    mockedFolderFindByPk.mockResolvedValue({ slug: 'demo-slug' });

    await service.createChannelWithMetadata(CHANNEL_DETAILS, 'u1', 'api-key', 'f-1');

    expect(channel.update).toHaveBeenCalledWith({
      contextId: 'demo-slug',
      qdrantCollectionName: 'cc-u1-demo-slug-default',
    });
  });

  it('folderless channel persists contextId = channel.id (F-03) and the derived collection name', async () => {
    const channel = makeCreatedChannel('ch-2', 'u1', null);
    mockedChannelCreate.mockResolvedValue(channel);

    await service.createChannelWithMetadata(CHANNEL_DETAILS, 'u1', 'api-key');

    expect(channel.update).toHaveBeenCalledWith({
      contextId: 'ch-2',
      qdrantCollectionName: 'cc-u1-ch-2-default',
    });
    expect(mockedFolderFindByPk).not.toHaveBeenCalled();
  });

  it('an identity-write failure NEVER blocks channel creation — the row is returned and the failure is logged', async () => {
    const channel = makeCreatedChannel('ch-3', 'u1', 'f-1');
    mockedChannelCreate.mockResolvedValue(channel);
    mockedFolderFindByPk.mockRejectedValue(new Error('folder table is down'));

    const created = await service.createChannelWithMetadata(CHANNEL_DETAILS, 'u1', 'api-key', 'f-1');

    expect(created).toBe(channel); // creation succeeded; Task 1's lazy persist heals it on first read
    expect(mockedLoggerWarn).toHaveBeenCalledWith(
      '[knowledge-context] failed to write channel identity at creation',
      expect.objectContaining({ channelId: 'ch-3' }),
    );
  });
});
