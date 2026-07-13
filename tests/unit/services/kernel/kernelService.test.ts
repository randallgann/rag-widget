import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';

/**
 * F-05 — `createKernelForWidget` used to stamp a WIDGET-SLUG collection name onto a
 * CHANNEL-BOUND widget (`cc-{user}-{widget.slug}-default`), even though ingest has always
 * written that widget's content into the CHANNEL's collection. That stored lie is what
 * seeded the F-02 delete mismatch. The persist must now be the resolver's answer.
 *
 * The adopted-demo half of the same contract (D-07 / SC-5) is asserted too: the persist goes
 * through `collectionNameForWidget`, so for a standalone widget with a stored demo collection
 * the write is a NO-OP, not an orphaning rename.
 *
 * The resolver is REAL (pure logic over the mocked models).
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

jest.mock('../../../../src/config/environment', () => ({
  config: {
    kernelApi: { baseUrl: 'http://test-api:3080', authType: 'none', defaultModel: 'gpt-4' },
  },
}));

jest.mock('../../../../src/config/logger', () => ({
  logger: { debug: jest.fn(), error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

jest.mock('../../../../src/utils/logger', () => ({
  createLogger: () => ({ debug: jest.fn(), error: jest.fn(), info: jest.fn(), warn: jest.fn() }),
}));

jest.mock('../../../../src/db/models/Widget', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: { findByPk: jest.fn() },
}));
jest.mock('../../../../src/db/models/Folder', () => ({
  __esModule: true,
  default: { findByPk: jest.fn() },
}));

jest.mock('../../../../src/services/auth/tokenService', () => ({
  tokenService: { getToken: jest.fn<() => Promise<string>>().mockResolvedValue('') },
}));

import { kernelService } from '../../../../src/services/kernel/kernelService';
import Channel from '../../../../src/db/models/Channel';
import Folder from '../../../../src/db/models/Folder';

type MockFn = jest.Mock<any>;

const mockChannelFindByPk = Channel.findByPk as unknown as MockFn;
const mockFolderFindByPk = Folder.findByPk as unknown as MockFn;

const DEMO_ACCOUNT_ID = '00000000-0000-0000-0000-000000000001';

/** A widget test double: `update` records what was persisted. */
function widgetDouble(overrides: Record<string, any>) {
  return {
    id: 'w1',
    name: 'My Widget',
    userId: 'u2',
    slug: 'my-widget',
    channelId: null,
    qdrantCollectionName: null,
    kernelStatus: 'pending',
    retryCount: 0,
    update: jest.fn<(values: any) => Promise<void>>().mockResolvedValue(undefined),
    ...overrides,
  } as any;
}

/** The qdrantCollectionName written by the success-branch `widget.update(...)`. */
function persistedCollectionName(widget: any): string | undefined {
  const call = widget.update.mock.calls.find(
    (c: any[]) => c[0] && Object.prototype.hasOwnProperty.call(c[0], 'qdrantCollectionName'),
  );
  return call?.[0].qdrantCollectionName;
}

describe('kernelService.createKernelForWidget — persists the resolver answer (F-05)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = jest.fn<any>().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        userId: 'u2',
        contextId: 'ai-news-daily',
        lastAccessTime: new Date().toISOString(),
        plugins: [],
        modelInfo: { completionModelId: 'gpt-4', temperature: 0.7, maxTokens: 1000 },
      }),
    }) as any;
  });

  afterEach(() => {
    delete (global as any).fetch;
  });

  it('F-05: a CHANNEL-BOUND widget persists the CHANNEL collection, not the widget-slug name', async () => {
    const widget = widgetDouble({ channelId: 'chan-1', slug: 'my-widget', userId: 'u2' });
    mockChannelFindByPk.mockResolvedValue({ id: 'chan-1', userId: 'u2', folderId: 'f1' } as never);
    mockFolderFindByPk.mockResolvedValue({ id: 'f1', slug: 'ai-news-daily' } as never);

    await kernelService.createKernelForWidget(widget);

    expect(persistedCollectionName(widget)).toBe('cc-u2-ai-news-daily-default');
    expect(persistedCollectionName(widget)).not.toBe('cc-u2-my-widget-default');

    // and the kernel payload carries the CHANNEL's (userId, contextId) pair
    const init = (global.fetch as unknown as MockFn).mock.calls[0][1] as any;
    expect(JSON.parse(init.body)).toMatchObject({ contextId: 'ai-news-daily', userId: 'u2' });
  });

  it('D-07 / SC-5: an ADOPTED DEMO widget keeps its stored demo collection (the persist is a no-op)', async () => {
    const stored = `cc-${DEMO_ACCOUNT_ID}-w-demo-default`;
    const widget = widgetDouble({
      id: 'w-demo',
      channelId: null,
      slug: null,
      userId: 'adopting-user',
      qdrantCollectionName: stored,
    });

    await kernelService.createKernelForWidget(widget);

    expect(persistedCollectionName(widget)).toBe(stored);
    expect(persistedCollectionName(widget)).not.toContain('adopting-user');
  });

  it('a STANDALONE widget with no stored name persists the byte-identical cc-{user}-{slug}-default', async () => {
    const widget = widgetDouble({ channelId: null, slug: 'my-widget', userId: 'u2' });

    await kernelService.createKernelForWidget(widget);

    expect(persistedCollectionName(widget)).toBe('cc-u2-my-widget-default');
  });
});
