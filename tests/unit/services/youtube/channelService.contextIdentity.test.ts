import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * KC-08 + KC-17 — channel creation MATERIALIZES the knowledge-context identity at insert,
 * IN ONE TRANSACTION.
 *
 * 🔴 CONTRACT CHANGE (Plan 24-02 Task 3): KC-08 originally created the channel and let
 * `resolveForChannel`'s lazy persist-back write both identity columns. That trick CANNOT survive
 * a transaction — the resolver's `update()` would run outside it. Creation now writes the
 * identity columns + the knowledge_contexts FK EXPLICITLY, inside `sequelize.transaction`, so
 * the channel row and its registry linkage commit together or not at all. The resolver's lazy
 * persist-back is now purely the HEAL path.
 *
 * Consequence, pinned below: an identity-write failure no longer "heals later" — it ROLLS BACK
 * the channel. A half-created channel is worse than no channel.
 */

// Mock the model + IO graph BEFORE importing the service.
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

// The transaction is the unit under test here: run the callback with a sentinel `t` so the
// assertions below can prove every write joined the SAME transaction.
const MOCK_TX = { id: 'mock-tx' };
jest.mock('../../../../src/config/db', () => ({
  __esModule: true,
  default: {
    transaction: jest.fn((cb: any) => cb({ id: 'mock-tx' })),
  },
}));

jest.mock('../../../../src/db/models/KnowledgeContext', () => ({
  __esModule: true,
  default: { findByPk: jest.fn(), findOne: jest.fn(), bulkCreate: jest.fn() },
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
import KnowledgeContext from '../../../../src/db/models/KnowledgeContext';
import { ChannelService, YouTubeChannelDetails } from '../../../../src/services/youtube/channelService';

type AnyMock = jest.Mock<(...args: any[]) => any>;

const mockedChannelCreate = Channel.create as unknown as AnyMock;
const mockedFolderFindByPk = Folder.findByPk as unknown as AnyMock;
const mockedKcBulkCreate = KnowledgeContext.bulkCreate as unknown as AnyMock;
const mockedKcFindOne = KnowledgeContext.findOne as unknown as AnyMock;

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
  mockedKcBulkCreate.mockResolvedValue([]);
  mockedKcFindOne.mockResolvedValue({ id: 'kc-1', userId: 'u1', contextId: 'ctx', origin: 'channel' });
});

describe('KC-08/KC-17 — channel creation writes both identity columns AND the FK, in one transaction', () => {
  it('foldered channel persists contextId = folder.slug, the derived collection name, and the FK', async () => {
    const channel = makeCreatedChannel('ch-1', 'u1', 'f-1');
    mockedChannelCreate.mockResolvedValue(channel);
    mockedFolderFindByPk.mockResolvedValue({ slug: 'demo-slug' });
    mockedKcFindOne.mockResolvedValue({ id: 'kc-1', userId: 'u1', contextId: 'demo-slug', origin: 'channel' });

    await service.createChannelWithMetadata(CHANNEL_DETAILS, 'u1', 'api-key', 'f-1');

    expect(channel.update).toHaveBeenCalledWith(
      {
        contextId: 'demo-slug',
        qdrantCollectionName: 'cc-u1-demo-slug-default', // D-07: byte-identical to pre-phase
        knowledgeContextId: 'kc-1',
      },
      { transaction: MOCK_TX },
    );
  });

  it('every write joins the SAME transaction — entity row, registry row and FK commit together', async () => {
    const channel = makeCreatedChannel('ch-1', 'u1', 'f-1');
    mockedChannelCreate.mockResolvedValue(channel);
    mockedFolderFindByPk.mockResolvedValue({ slug: 'demo-slug' });

    await service.createChannelWithMetadata(CHANNEL_DETAILS, 'u1', 'api-key', 'f-1');

    expect(mockedChannelCreate).toHaveBeenCalledWith(
      expect.anything(),
      { transaction: MOCK_TX },
    );
    expect(mockedFolderFindByPk).toHaveBeenCalledWith('f-1', { transaction: MOCK_TX });
    // T-24-11: ON CONFLICT DO NOTHING + lookup, never findOrCreate.
    expect(mockedKcBulkCreate).toHaveBeenCalledWith(
      [expect.objectContaining({ userId: 'u1', contextId: 'demo-slug', origin: 'channel' })],
      expect.objectContaining({ ignoreDuplicates: true, transaction: MOCK_TX }),
    );
    expect(mockedKcFindOne).toHaveBeenCalledWith(
      expect.objectContaining({ transaction: MOCK_TX }),
    );
  });

  it('folderless channel persists contextId = channel.id (F-03) and the derived collection name', async () => {
    const channel = makeCreatedChannel('ch-2', 'u1', null);
    mockedChannelCreate.mockResolvedValue(channel);
    mockedKcFindOne.mockResolvedValue({ id: 'kc-2', userId: 'u1', contextId: 'ch-2', origin: 'channel' });

    await service.createChannelWithMetadata(CHANNEL_DETAILS, 'u1', 'api-key');

    expect(channel.update).toHaveBeenCalledWith(
      {
        contextId: 'ch-2',
        qdrantCollectionName: 'cc-u1-ch-2-default',
        knowledgeContextId: 'kc-2',
      },
      { transaction: MOCK_TX },
    );
    expect(mockedFolderFindByPk).not.toHaveBeenCalled();
  });

  it('🔴 CONTRACT CHANGE: an identity-write failure now ROLLS BACK the channel instead of healing later', async () => {
    // Pre-KC-17 this was swallowed (logger.warn) and the channel was returned FK-less, on the
    // theory that the lazy persist-back would heal it. Under KC-17 the identity write is part of
    // the creation transaction: if it fails, the channel was NOT created. That is correct and it
    // must PROPAGATE — a channel row with no registry linkage fails the KC-19 invariant, and a
    // half-created channel is worse than no channel.
    const channel = makeCreatedChannel('ch-3', 'u1', 'f-1');
    mockedChannelCreate.mockResolvedValue(channel);
    mockedFolderFindByPk.mockRejectedValue(new Error('folder table is down'));

    await expect(
      service.createChannelWithMetadata(CHANNEL_DETAILS, 'u1', 'api-key', 'f-1'),
    ).rejects.toThrow();

    expect(channel.update).not.toHaveBeenCalled();
  });
});
