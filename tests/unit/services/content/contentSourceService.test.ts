import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * SC-4 / F-02 — the content-source vector-delete path.
 *
 * `contentSourceService.delete` is the sole implementation of phase success criterion 4:
 * a CHANNEL-BOUND widget's vectors live in the CHANNEL's collection, but the delete used to
 * target `widget.qdrantCollectionName` — the stale widget-slug name F-05 stamped on it. The
 * fix routes the target through the knowledge-context resolver.
 *
 * The RESOLVER IS REAL here on purpose (it is pure logic over the mocked models). Mocking it
 * would defeat the point of the suite: the trap being guarded is that the widget projection
 * must actually SELECT `channelId` and `slug`, or the resolver reads a null channelId and
 * misclassifies a channel-bound widget as standalone — re-introducing F-02 through the fix.
 */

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

jest.mock('../../../../src/config/logger', () => ({
  logger: {
    debug: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
  },
}));

jest.mock('../../../../src/config/environment', () => ({
  config: {
    gcp: { projectId: 'test-project' },
    kernelApi: { baseUrl: 'http://test-api:3080', authType: 'bearer' },
  },
}));

jest.mock('../../../../src/db/models/ContentSource', () => ({
  __esModule: true,
  default: { findByPk: jest.fn(), findAll: jest.fn(), create: jest.fn() },
}));

jest.mock('../../../../src/db/models/Widget', () => ({
  __esModule: true,
  default: { findByPk: jest.fn() },
}));

jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: { findByPk: jest.fn() },
}));

jest.mock('../../../../src/db/models/Folder', () => ({
  __esModule: true,
  default: { findByPk: jest.fn() },
}));

jest.mock('../../../../src/services/kernel/kernelService', () => ({
  kernelService: {
    deleteVectorsByContentSourceId: jest.fn(),
  },
}));

jest.mock('../../../../src/services/widget/widgetService', () => ({
  widgetService: {
    initializeWidgetKernel: jest.fn(),
  },
}));

jest.mock('@google-cloud/pubsub', () => ({
  PubSub: jest.fn().mockImplementation(() => ({
    topic: jest.fn(),
  })),
}));

jest.mock('@google-cloud/storage', () => ({
  Storage: jest.fn().mockImplementation(() => ({
    bucket: jest.fn(),
  })),
}));

import { contentSourceService } from '../../../../src/services/content/contentSourceService';
import ContentSource from '../../../../src/db/models/ContentSource';
import Channel from '../../../../src/db/models/Channel';
import Folder from '../../../../src/db/models/Folder';
import { kernelService } from '../../../../src/services/kernel/kernelService';

type MockFn = jest.Mock<any>;

const mockContentFindByPk = ContentSource.findByPk as unknown as MockFn;
const mockChannelFindByPk = Channel.findByPk as unknown as MockFn;
const mockFolderFindByPk = Folder.findByPk as unknown as MockFn;
const mockDeleteVectors = kernelService.deleteVectorsByContentSourceId as unknown as MockFn;

const CONTENT_ID = 'cs-1';
const USER_ID = 'u2';
const DEMO_ACCOUNT_ID = '00000000-0000-0000-0000-000000000001';

/** A ContentSource row (youtube => no GCS cleanup) whose `widget` include is `widget`. */
function contentRow(widget: any, overrides: Record<string, any> = {}) {
  return {
    id: CONTENT_ID,
    userId: USER_ID,
    sourceType: 'youtube',
    metadata: {},
    widget,
    destroy: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
    ...overrides,
  };
}

/** The collection name the delete actually targeted. */
function targetedCollection(): string {
  expect(mockDeleteVectors).toHaveBeenCalledTimes(1);
  return mockDeleteVectors.mock.calls[0][0] as string;
}

describe('contentSourceService.delete — resolver-routed vector cleanup (KC-04)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDeleteVectors.mockResolvedValue(undefined as never);
  });

  it('SC-4 / F-02: a CHANNEL-BOUND widget with a STALE stored name deletes from the CHANNEL collection', async () => {
    const widget = {
      id: 'w1',
      channelId: 'chan-1',
      slug: 'my-widget',
      userId: USER_ID,
      qdrantCollectionName: 'cc-u2-my-widget-default', // <- the stale F-05 name
    };
    mockContentFindByPk.mockResolvedValue(contentRow(widget) as never);
    mockChannelFindByPk.mockResolvedValue({ id: 'chan-1', userId: USER_ID, folderId: 'f1' } as never);
    mockFolderFindByPk.mockResolvedValue({ id: 'f1', slug: 'ai-news-daily' } as never);

    await contentSourceService.delete(CONTENT_ID, USER_ID);

    const target = targetedCollection();
    expect(target).toBe('cc-u2-ai-news-daily-default');
    expect(target).not.toBe('cc-u2-my-widget-default');
    expect(mockDeleteVectors).toHaveBeenCalledWith('cc-u2-ai-news-daily-default', CONTENT_ID);
  });

  it('SC-4 / KC-10: a NULL stored name still issues a points-delete against the resolver-derived collection — it does NOT skip', async () => {
    const widget = {
      id: 'w1',
      channelId: null,
      slug: 'my-bot',
      userId: USER_ID,
      qdrantCollectionName: null, // <- the stored column is a CACHE, not a precondition
    };
    mockContentFindByPk.mockResolvedValue(contentRow(widget) as never);

    await contentSourceService.delete(CONTENT_ID, USER_ID);

    expect(mockDeleteVectors).toHaveBeenCalledTimes(1);
    expect(mockDeleteVectors).toHaveBeenCalledWith('cc-u2-my-bot-default', CONTENT_ID);
  });

  it('SC-4 / KC-10: a CHANNEL-BOUND widget with a NULL stored name deletes from the CHANNEL collection', async () => {
    const widget = {
      id: 'w1',
      channelId: 'chan-1',
      slug: 'my-bot',
      userId: USER_ID,
      qdrantCollectionName: null,
    };
    mockContentFindByPk.mockResolvedValue(contentRow(widget) as never);
    mockChannelFindByPk.mockResolvedValue({ id: 'chan-1', userId: USER_ID, folderId: 'f1' } as never);
    mockFolderFindByPk.mockResolvedValue({ id: 'f1', slug: 'ai-news-daily' } as never);

    await contentSourceService.delete(CONTENT_ID, USER_ID);

    expect(targetedCollection()).toBe('cc-u2-ai-news-daily-default');
  });

  it('D-07: a STANDALONE widget still deletes from its STORED collection (unchanged string)', async () => {
    const widget = {
      id: 'w1',
      channelId: null,
      slug: 'my-widget',
      userId: USER_ID,
      qdrantCollectionName: 'cc-u2-my-widget-default',
    };
    mockContentFindByPk.mockResolvedValue(contentRow(widget) as never);

    await contentSourceService.delete(CONTENT_ID, USER_ID);

    expect(targetedCollection()).toBe('cc-u2-my-widget-default');
    expect(mockChannelFindByPk).not.toHaveBeenCalled();
  });

  it('SC-5: an ADOPTED DEMO widget deletes from the STORED cc-{DEMO_ACCOUNT_ID}-… collection', async () => {
    const stored = `cc-${DEMO_ACCOUNT_ID}-w-demo-default`;
    const widget = {
      id: 'w-demo',
      channelId: null,
      slug: null,
      userId: 'adopting-user',
      qdrantCollectionName: stored,
    };
    mockContentFindByPk.mockResolvedValue(
      contentRow(widget, { userId: 'adopting-user' }) as never,
    );

    await contentSourceService.delete(CONTENT_ID, 'adopting-user');

    const target = targetedCollection();
    expect(target).toBe(stored);
    expect(target).not.toContain('adopting-user');
  });

  it('B-1: the widget projection selects channelId and slug (without them the resolver misreads channel-bound as standalone)', async () => {
    const widget = {
      id: 'w1',
      channelId: null,
      slug: 'my-widget',
      userId: USER_ID,
      qdrantCollectionName: 'cc-u2-my-widget-default',
    };
    mockContentFindByPk.mockResolvedValue(contentRow(widget) as never);

    await contentSourceService.delete(CONTENT_ID, USER_ID);

    const options = mockContentFindByPk.mock.calls[0][1] as any;
    const widgetInclude = options.include.find((i: any) => i.as === 'widget');
    expect(widgetInclude.attributes).toEqual(
      expect.arrayContaining(['id', 'qdrantCollectionName', 'userId', 'channelId', 'slug']),
    );
  });

  it('T-22-05: the ownership check precedes the resolver — a foreign caller never triggers a delete', async () => {
    const widget = {
      id: 'w1',
      channelId: 'chan-1',
      slug: 'my-widget',
      userId: USER_ID,
      qdrantCollectionName: 'cc-u2-my-widget-default',
    };
    mockContentFindByPk.mockResolvedValue(contentRow(widget) as never);

    await expect(contentSourceService.delete(CONTENT_ID, 'someone-else')).rejects.toThrow(
      'Content source not found or access denied',
    );
    expect(mockDeleteVectors).not.toHaveBeenCalled();
  });

  it('best-effort: a failing vector delete does not block the DB delete', async () => {
    const widget = {
      id: 'w1',
      channelId: null,
      slug: 'my-widget',
      userId: USER_ID,
      qdrantCollectionName: 'cc-u2-my-widget-default',
    };
    const content = contentRow(widget);
    mockContentFindByPk.mockResolvedValue(content as never);
    mockDeleteVectors.mockRejectedValue(new Error('qdrant down') as never);

    await expect(contentSourceService.delete(CONTENT_ID, USER_ID)).resolves.toBeUndefined();
    expect(content.destroy).toHaveBeenCalledTimes(1);
  });
});
