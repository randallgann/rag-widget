import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * KC-10 — the WIDGET vector-delete path (`deleteWidgetCentric` -> `deleteWidgetVectors`).
 *
 * TWO defects are under test here.
 *
 * 1. THE SKIP. `deleteWidgetVectors` used to early-return on a null `qdrantCollectionName`, so the
 *    resolver was never consulted and the widget's points were orphaned forever. It must now
 *    RESOLVE instead of skipping.
 *
 * 2. THE FILTER KEY. Verified read-only against a live Qdrant point payload (2026-07-11): the
 *    payload chat-copilot writes has top-level keys ['id','payload','tags'], where `tags` is an
 *    array of "key:value" strings (user_id:…, channel_id:…, content_id:…, import_id:…). There is
 *    NO `widget_id` anywhere. A `{key:'widget_id'}` filter therefore matches ZERO points — a
 *    silent no-op. The delete is keyed on `tags = content_id:{id}`, which the import provably
 *    writes. (The `deleteVectorsByWidgetId` that carried the bad filter is gone — see #80.)
 *
 *    ⚠ "a points-delete was issued" is NOT sufficient evidence — that is exactly how a
 *    zero-matching filter passes a unit test. These tests therefore assert the delete is routed
 *    through `deleteVectorsByContentSourceId`, whose filter shape is pinned byte-for-byte by the
 *    FILTER SHAPE test at the bottom (which drives the REAL kernel primitive against a mocked
 *    fetch).
 *
 * The RESOLVER IS REAL here on purpose (pure logic over mocked models): the trap being guarded is
 * that the widget must reach it as a FULL row, or a null channelId misclassifies a channel-bound
 * widget as standalone and re-introduces F-02 through the fix itself.
 */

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
    kernelApi: { baseUrl: 'http://test-api:3080', authType: 'bearer' },
    database: { host: 'localhost', port: 5432, username: 't', password: 't', database: 't' },
  },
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

jest.mock('../../../../src/db/models/ContentSource', () => ({
  __esModule: true,
  default: { findAll: jest.fn() },
}));

jest.mock('../../../../src/db/models/ChatSession', () => ({
  __esModule: true,
  default: { findOne: jest.fn(), create: jest.fn(), update: jest.fn() },
}));

jest.mock('../../../../src/services/auth/tokenService', () => ({
  tokenService: { getToken: jest.fn() },
}));

jest.mock('../../../../src/services/kernel/kernelService', () => ({
  kernelService: {
    deleteVectorsByContentSourceId: jest.fn(),
    releaseKernelForWidget: jest.fn(),
  },
}));

import { widgetService } from '../../../../src/services/widget/widgetService';
import Widget from '../../../../src/db/models/Widget';
import Channel from '../../../../src/db/models/Channel';
import Folder from '../../../../src/db/models/Folder';
import ContentSource from '../../../../src/db/models/ContentSource';
import { kernelService } from '../../../../src/services/kernel/kernelService';
import { logger } from '../../../../src/config/logger';

type MockFn = jest.Mock<any>;

const mockWidgetFindByPk = Widget.findByPk as unknown as MockFn;
const mockChannelFindByPk = Channel.findByPk as unknown as MockFn;
const mockFolderFindByPk = Folder.findByPk as unknown as MockFn;
const mockContentFindAll = ContentSource.findAll as unknown as MockFn;
const mockDeleteByContentSource = kernelService.deleteVectorsByContentSourceId as unknown as MockFn;
const mockReleaseKernel = kernelService.releaseKernelForWidget as unknown as MockFn;

const USER_ID = 'u2';
const WIDGET_ID = 'w1';
const CS_ID = 'cs-1';
const DEMO_ACCOUNT_ID = '00000000-0000-0000-0000-000000000001';

/** A full (unprojected) Widget row, as `Widget.findByPk(widgetId)` returns. */
function widgetRow(overrides: Record<string, any> = {}) {
  return {
    id: WIDGET_ID,
    userId: USER_ID,
    channelId: null,
    slug: null,
    qdrantCollectionName: null,
    qdrantCollectionStatus: 'pending',
    kernelStatus: 'pending',
    destroy: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
    ...overrides,
  };
}

/** The collection name the vector delete actually targeted. */
function targetedCollection(): string {
  expect(mockDeleteByContentSource).toHaveBeenCalled();
  return mockDeleteByContentSource.mock.calls[0][0] as string;
}

describe('widgetService.deleteWidgetCentric — KC-10 resolver-routed vector cleanup', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDeleteByContentSource.mockResolvedValue(undefined as never);
    mockContentFindAll.mockResolvedValue([{ id: CS_ID }] as never);
  });

  it('KC-10: a STANDALONE widget with a NULL stored name still issues a points-delete against the resolver-derived collection (was a silent skip)', async () => {
    const widget = widgetRow({ slug: 'my-bot', qdrantCollectionName: null });
    mockWidgetFindByPk.mockResolvedValue(widget as never);

    await widgetService.deleteWidgetCentric(WIDGET_ID, USER_ID);

    expect(mockDeleteByContentSource).toHaveBeenCalledTimes(1);
    expect(targetedCollection()).toBe('cc-u2-my-bot-default');
    expect(widget.destroy).toHaveBeenCalledTimes(1);
  });

  it('a standalone widget with a null stored name AND no slug falls back to the widget id', async () => {
    mockWidgetFindByPk.mockResolvedValue(widgetRow({ slug: null }) as never);

    await widgetService.deleteWidgetCentric(WIDGET_ID, USER_ID);

    expect(targetedCollection()).toBe(`cc-u2-${WIDGET_ID}-default`);
  });

  it('F-02: a CHANNEL-BOUND widget with a null stored name targets the CHANNEL collection', async () => {
    mockWidgetFindByPk.mockResolvedValue(
      widgetRow({ channelId: 'chan-1', slug: 'my-bot' }) as never,
    );
    mockChannelFindByPk.mockResolvedValue({ id: 'chan-1', userId: USER_ID, folderId: 'f1' } as never);
    mockFolderFindByPk.mockResolvedValue({ id: 'f1', slug: 'ai-news-daily' } as never);

    await widgetService.deleteWidgetCentric(WIDGET_ID, USER_ID);

    expect(targetedCollection()).toBe('cc-u2-ai-news-daily-default');
  });

  it('F-05: a CHANNEL-BOUND widget with a STALE stored name still targets the CHANNEL collection', async () => {
    mockWidgetFindByPk.mockResolvedValue(
      widgetRow({
        channelId: 'chan-1',
        slug: 'my-bot',
        qdrantCollectionName: 'cc-u2-my-bot-default', // the stale F-05 name
        qdrantCollectionStatus: 'created',
      }) as never,
    );
    mockChannelFindByPk.mockResolvedValue({ id: 'chan-1', userId: USER_ID, folderId: 'f1' } as never);
    mockFolderFindByPk.mockResolvedValue({ id: 'f1', slug: 'ai-news-daily' } as never);

    await widgetService.deleteWidgetCentric(WIDGET_ID, USER_ID);

    const target = targetedCollection();
    expect(target).toBe('cc-u2-ai-news-daily-default');
    expect(target).not.toBe('cc-u2-my-bot-default');
  });

  it('D-07: a STANDALONE widget with a stored name deletes from the STORED collection (adopted-demo shield)', async () => {
    const stored = `cc-${DEMO_ACCOUNT_ID}-${WIDGET_ID}-default`;
    mockWidgetFindByPk.mockResolvedValue(
      widgetRow({
        userId: 'adopting-user',
        qdrantCollectionName: stored,
        qdrantCollectionStatus: 'created',
      }) as never,
    );

    await widgetService.deleteWidgetCentric(WIDGET_ID, 'adopting-user');

    const target = targetedCollection();
    expect(target).toBe(stored);
    expect(target).not.toContain('adopting-user');
  });

  it('logs that the target was RESOLVED when no name was stored', async () => {
    mockWidgetFindByPk.mockResolvedValue(widgetRow({ slug: 'my-bot' }) as never);

    await widgetService.deleteWidgetCentric(WIDGET_ID, USER_ID);

    expect(logger.info).toHaveBeenCalledWith(
      '[knowledge-context] widget collection resolved for delete (no stored name)',
      { widgetId: WIDGET_ID, target: 'cc-u2-my-bot-default' },
    );
  });

  it('does NOT log the fallback when the name came from the stored column', async () => {
    mockWidgetFindByPk.mockResolvedValue(
      widgetRow({ qdrantCollectionName: 'cc-u2-my-bot-default', qdrantCollectionStatus: 'created' }) as never,
    );

    await widgetService.deleteWidgetCentric(WIDGET_ID, USER_ID);

    expect(logger.info).not.toHaveBeenCalledWith(
      '[knowledge-context] widget collection resolved for delete (no stored name)',
      expect.anything(),
    );
  });

  it("qdrantCollectionStatus !== 'created' no longer suppresses the delete", async () => {
    mockWidgetFindByPk.mockResolvedValue(
      widgetRow({ slug: 'my-bot', qdrantCollectionStatus: 'pending' }) as never,
    );

    await widgetService.deleteWidgetCentric(WIDGET_ID, USER_ID);

    expect(mockDeleteByContentSource).toHaveBeenCalledWith('cc-u2-my-bot-default', CS_ID);
  });

  it('deletes once PER ContentSource row — the filter is content-source-keyed, not widget-keyed', async () => {
    mockWidgetFindByPk.mockResolvedValue(widgetRow({ slug: 'my-bot' }) as never);
    mockContentFindAll.mockResolvedValue([{ id: 'cs-a' }, { id: 'cs-b' }, { id: 'cs-c' }] as never);

    await widgetService.deleteWidgetCentric(WIDGET_ID, USER_ID);

    expect(mockDeleteByContentSource).toHaveBeenCalledTimes(3);
    expect(mockDeleteByContentSource).toHaveBeenCalledWith('cc-u2-my-bot-default', 'cs-a');
    expect(mockDeleteByContentSource).toHaveBeenCalledWith('cc-u2-my-bot-default', 'cs-b');
    expect(mockDeleteByContentSource).toHaveBeenCalledWith('cc-u2-my-bot-default', 'cs-c');
    // the ContentSource rows are scoped to THIS widget (D-07)
    expect(mockContentFindAll).toHaveBeenCalledWith(
      expect.objectContaining({ where: { widgetId: WIDGET_ID } }),
    );
  });

  it('T-23-15: a resolver throw (missing channel row) does NOT block the widget delete', async () => {
    const widget = widgetRow({ channelId: 'chan-gone' });
    mockWidgetFindByPk.mockResolvedValue(widget as never);
    mockChannelFindByPk.mockResolvedValue(null as never); // resolver will throw

    await expect(widgetService.deleteWidgetCentric(WIDGET_ID, USER_ID)).resolves.toBeUndefined();

    expect(mockDeleteByContentSource).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
    expect(widget.destroy).toHaveBeenCalledTimes(1);
  });

  it('a failing vector delete does not block the widget delete, and the other sources are still attempted', async () => {
    const widget = widgetRow({ slug: 'my-bot' });
    mockWidgetFindByPk.mockResolvedValue(widget as never);
    mockContentFindAll.mockResolvedValue([{ id: 'cs-a' }, { id: 'cs-b' }] as never);
    mockDeleteByContentSource.mockRejectedValue(new Error('qdrant down') as never);

    await expect(widgetService.deleteWidgetCentric(WIDGET_ID, USER_ID)).resolves.toBeUndefined();

    expect(mockDeleteByContentSource).toHaveBeenCalledTimes(2); // one failure did not strand the other
    expect(widget.destroy).toHaveBeenCalledTimes(1);
  });

  it('a widget with no content sources resolves the target but issues no delete', async () => {
    mockWidgetFindByPk.mockResolvedValue(widgetRow({ slug: 'my-bot' }) as never);
    mockContentFindAll.mockResolvedValue([] as never);

    await widgetService.deleteWidgetCentric(WIDGET_ID, USER_ID);

    expect(mockDeleteByContentSource).not.toHaveBeenCalled();
  });

  it('T-23-13: the ownership check precedes resolution — a foreign caller never triggers a delete', async () => {
    mockWidgetFindByPk.mockResolvedValue(widgetRow({ slug: 'my-bot' }) as never);

    await expect(widgetService.deleteWidgetCentric(WIDGET_ID, 'someone-else')).rejects.toThrow(
      'Widget not found or access denied',
    );
    expect(mockDeleteByContentSource).not.toHaveBeenCalled();
  });

  it('releases the kernel when one was created', async () => {
    mockWidgetFindByPk.mockResolvedValue(
      widgetRow({ slug: 'my-bot', kernelStatus: 'created' }) as never,
    );
    mockReleaseKernel.mockResolvedValue(undefined as never);

    await widgetService.deleteWidgetCentric(WIDGET_ID, USER_ID);

    expect(mockReleaseKernel).toHaveBeenCalledTimes(1);
  });
});

/**
 * FILTER SHAPE — the load-bearing assertion for KC-10.
 *
 * The suite above mocks the kernel, so it can only prove WHICH collection was targeted. This block
 * drives the REAL `kernelService.deleteVectorsByContentSourceId` against a mocked `fetch` and pins
 * the FILTER BODY it puts on the wire, byte-for-byte, against the payload shape observed live:
 * `tags` is an array of "key:value" strings containing `content_id:{id}`.
 *
 * If someone "simplifies" this back to a `widget_id` filter, this test fails — which is the whole
 * point, because a `widget_id` filter matches zero points and would otherwise fail SILENTLY.
 */
describe('kernelService.deleteVectorsByContentSourceId — the filter matches the LIVE payload shape', () => {
  const COLLECTION = 'cc-u2-my-bot-default';

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('filters on the `tags` key with a `content_id:{id}` value — NOT on `widget_id`', async () => {
    jest.resetModules();
    const fetchMock = jest.fn<any>().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ result: { operation_id: 1, status: 'completed' } }),
      text: async () => '',
    });
    (global as any).fetch = fetchMock;

    const { kernelService: realKernel } = jest.requireActual<
      typeof import('../../../../src/services/kernel/kernelService')
    >('../../../../src/services/kernel/kernelService');

    await realKernel.deleteVectorsByContentSourceId(COLLECTION, CS_ID);

    expect(fetchMock).toHaveBeenCalled();
    const [url, init] = fetchMock.mock.calls[0] as [string, any];

    // Targets the collection's FILTERED points-delete endpoint — never `DELETE /collections/{name}`.
    expect(url).toContain(`/collections/${COLLECTION}/points/delete`);
    expect(init.method).toBe('POST');

    const body = JSON.parse(init.body as string);
    expect(body.filter.must).toEqual([
      { key: 'tags', match: { value: `content_id:${CS_ID}` } },
    ]);

    // The key that does NOT exist in the live payload must appear nowhere in the filter.
    expect(init.body).not.toContain('widget_id');
  });

  /**
   * #80 — `deleteVectorsByWidgetId` was REMOVED. It filtered on `widget_id`, matched zero points,
   * and returned 200, so it reported success while deleting nothing. It had no callers; the
   * content-source path above is the correct primitive. This fails if anyone reintroduces it.
   */
  it('kernelService exposes no `deleteVectorsByWidgetId` — a widget_id filter can only no-op', () => {
    const { kernelService: realKernel } = jest.requireActual<
      typeof import('../../../../src/services/kernel/kernelService')
    >('../../../../src/services/kernel/kernelService');

    expect((realKernel as unknown as Record<string, unknown>).deleteVectorsByWidgetId).toBeUndefined();
  });
});
