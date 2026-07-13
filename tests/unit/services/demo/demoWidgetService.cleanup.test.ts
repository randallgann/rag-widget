import { describe, it, expect, beforeEach, jest } from '@jest/globals';

/**
 * KC-10 / T-23-11 — `cleanupExpiredWidget`, the ONE destructive path in Phase 23 that could
 * destroy data it does not own.
 *
 * This function issues `DELETE /collections/{name}` — a whole-collection DROP, not a filtered
 * points-delete. KC-10 asks the skipping paths to "fall back to the resolver instead of skipping",
 * but applied NAIVELY here that vaporizes a knowledge base: a widget carrying a `channelId`
 * resolves to the CHANNEL's collection, which is shared with the channel and all its other widgets.
 *
 * Hence two things are under test:
 *   1. THE FALLBACK — a null stored name no longer skips the drop (the KC-10 fix).
 *   2. THE REFUSAL — a channel-bound widget NEVER gets a whole-collection DELETE, even though demo
 *      widgets are created standalone and the branch should be unreachable. Unreachable-by-
 *      construction is exactly the kind of assumption that rots; the guard is explicit and asserted.
 *
 * The RESOLVER IS REAL here (pure logic over mocked models).
 */

jest.mock('../../../../src/config/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const mockWidgetFindByPk = jest.fn() as jest.Mock<any>;
jest.mock('../../../../src/db/models/Widget', () => ({
  __esModule: true,
  default: { create: jest.fn(), update: jest.fn(), findByPk: mockWidgetFindByPk },
}));

const mockContentSourceDestroy = jest.fn() as jest.Mock<any>;
jest.mock('../../../../src/db/models/ContentSource', () => ({
  __esModule: true,
  default: {
    create: jest.fn(),
    update: jest.fn(),
    destroy: mockContentSourceDestroy,
    findOne: jest.fn(),
  },
}));

const mockChannelFindByPk = jest.fn() as jest.Mock<any>;
jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: { findByPk: mockChannelFindByPk },
}));

const mockFolderFindByPk = jest.fn() as jest.Mock<any>;
jest.mock('../../../../src/db/models/Folder', () => ({
  __esModule: true,
  default: { findByPk: mockFolderFindByPk },
}));

jest.mock('../../../../src/services/processing/chunker', () => ({
  __esModule: true,
  chunkText: jest.fn(),
}));

jest.mock('../../../../src/services/guardrails/embeddingService', () => ({
  __esModule: true,
  embeddingService: { getEmbeddings: jest.fn() },
}));

jest.mock('../../../../src/services/transcription/transcriptionTrigger', () => ({
  __esModule: true,
  transcriptionTriggerService: { triggerTranscription: jest.fn() },
}));

jest.mock('../../../../src/api/middlewares/errorHandler', () => ({
  __esModule: true,
  AppError: class AppError extends Error {
    statusCode: number;
    constructor(message: string, statusCode: number) {
      super(message);
      this.statusCode = statusCode;
    }
  },
}));

const mockFetch = jest.fn() as jest.Mock<any>;
global.fetch = mockFetch as any;

import { cleanupExpiredWidget } from '../../../../src/services/demo/demoWidgetService';
import { logger } from '../../../../src/config/logger';

const WIDGET_ID = 'w-demo';
const DEMO_ACCOUNT_ID = process.env.DEMO_ACCOUNT_ID || '00000000-0000-0000-0000-000000000001';
const QDRANT = 'http://localhost:6333';

function demoWidgetRow(overrides: Record<string, any> = {}) {
  return {
    id: WIDGET_ID,
    userId: DEMO_ACCOUNT_ID,
    isDemo: true,
    channelId: null,
    slug: null,
    qdrantCollectionName: null,
    destroy: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
    ...overrides,
  };
}

/** Every fetch call made with method DELETE — the destructive ones. */
function deleteCalls() {
  return mockFetch.mock.calls.filter((c: any[]) => (c[1] as any)?.method === 'DELETE');
}

describe('demoWidgetService.cleanupExpiredWidget — KC-10 fallback + whole-collection-delete guard', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFetch.mockResolvedValue({ ok: true, status: 200 });
    mockContentSourceDestroy.mockResolvedValue(1 as never);
  });

  it('KC-10: a demo widget with a NULL stored name resolves the collection and DROPS it (was a silent skip)', async () => {
    const widget = demoWidgetRow({ qdrantCollectionName: null });
    mockWidgetFindByPk.mockResolvedValue(widget as never);

    await cleanupExpiredWidget(WIDGET_ID);

    const expected = `cc-${DEMO_ACCOUNT_ID}-${WIDGET_ID}-default`;
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch).toHaveBeenCalledWith(`${QDRANT}/collections/${expected}`, {
      method: 'DELETE',
    });
    expect(logger.info).toHaveBeenCalledWith(
      '[knowledge-context] demo collection resolved for cleanup (no stored name)',
      { widgetId: WIDGET_ID, target: expected },
    );
    expect(mockContentSourceDestroy).toHaveBeenCalledWith({ where: { widgetId: WIDGET_ID } });
    expect(widget.destroy).toHaveBeenCalledTimes(1);
  });

  it('a demo widget with a STORED name drops exactly that collection (unchanged behavior)', async () => {
    const stored = `cc-${DEMO_ACCOUNT_ID}-${WIDGET_ID}-default`;
    const widget = demoWidgetRow({ qdrantCollectionName: stored });
    mockWidgetFindByPk.mockResolvedValue(widget as never);

    await cleanupExpiredWidget(WIDGET_ID);

    expect(mockFetch).toHaveBeenCalledWith(`${QDRANT}/collections/${stored}`, { method: 'DELETE' });
    expect(logger.info).not.toHaveBeenCalledWith(
      '[knowledge-context] demo collection resolved for cleanup (no stored name)',
      expect.anything(),
    );
    expect(widget.destroy).toHaveBeenCalledTimes(1);
  });

  // ─── T-23-11: THE DATA-DESTRUCTION GUARD ──────────────────────────────────────────────────
  it('☢️ T-23-11 / D-07: a CHANNEL-BOUND widget NEVER triggers a whole-collection DELETE (null stored name)', async () => {
    const widget = demoWidgetRow({ channelId: 'chan-1', qdrantCollectionName: null });
    mockWidgetFindByPk.mockResolvedValue(widget as never);
    // The resolver WOULD have pointed at the channel's shared collection — dropping it would
    // vaporize the channel's entire knowledge base. It must never even be consulted.
    mockChannelFindByPk.mockResolvedValue({
      id: 'chan-1',
      userId: 'real-user',
      folderId: 'f1',
    } as never);
    mockFolderFindByPk.mockResolvedValue({ id: 'f1', slug: 'ai-news-daily' } as never);

    await cleanupExpiredWidget(WIDGET_ID);

    // THE assertion: no DELETE was issued. At all.
    expect(deleteCalls()).toHaveLength(0);
    expect(mockFetch).not.toHaveBeenCalled();

    expect(logger.error).toHaveBeenCalledWith(
      '[knowledge-context] refusing whole-collection delete for a channel-bound widget',
      { widgetId: WIDGET_ID, channelId: 'chan-1' },
    );

    // ...and the DB rows are STILL cleaned up.
    expect(mockContentSourceDestroy).toHaveBeenCalledWith({ where: { widgetId: WIDGET_ID } });
    expect(widget.destroy).toHaveBeenCalledTimes(1);
  });

  it('☢️ T-23-11 / D-07: a CHANNEL-BOUND widget with a STORED name is refused too', async () => {
    const widget = demoWidgetRow({
      channelId: 'chan-1',
      qdrantCollectionName: 'cc-real-user-ai-news-daily-default', // the channel's live collection
    });
    mockWidgetFindByPk.mockResolvedValue(widget as never);

    await cleanupExpiredWidget(WIDGET_ID);

    expect(deleteCalls()).toHaveLength(0);
    expect(mockFetch).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      '[knowledge-context] refusing whole-collection delete for a channel-bound widget',
      { widgetId: WIDGET_ID, channelId: 'chan-1' },
    );
    expect(widget.destroy).toHaveBeenCalledTimes(1);
  });
  // ──────────────────────────────────────────────────────────────────────────────────────────

  it('a NON-DEMO widget is untouched — no Qdrant call, no row deletion', async () => {
    const widget = demoWidgetRow({ isDemo: false });
    mockWidgetFindByPk.mockResolvedValue(widget as never);

    await cleanupExpiredWidget(WIDGET_ID);

    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockContentSourceDestroy).not.toHaveBeenCalled();
    expect(widget.destroy).not.toHaveBeenCalled();
  });

  it('a missing widget is a no-op', async () => {
    mockWidgetFindByPk.mockResolvedValue(null as never);

    await expect(cleanupExpiredWidget(WIDGET_ID)).resolves.toBeUndefined();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('a Qdrant failure (non-ok) is logged and the rows are STILL deleted', async () => {
    const widget = demoWidgetRow({ qdrantCollectionName: `cc-${DEMO_ACCOUNT_ID}-w-demo-default` });
    mockWidgetFindByPk.mockResolvedValue(widget as never);
    mockFetch.mockResolvedValue({ ok: false, status: 500 });

    await expect(cleanupExpiredWidget(WIDGET_ID)).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledWith(
      'Failed to delete Qdrant collection for demo widget',
      expect.objectContaining({ widgetId: WIDGET_ID, status: 500 }),
    );
    expect(mockContentSourceDestroy).toHaveBeenCalledTimes(1);
    expect(widget.destroy).toHaveBeenCalledTimes(1);
  });

  it('a Qdrant throw is logged and the rows are STILL deleted', async () => {
    const widget = demoWidgetRow({ qdrantCollectionName: `cc-${DEMO_ACCOUNT_ID}-w-demo-default` });
    mockWidgetFindByPk.mockResolvedValue(widget as never);
    mockFetch.mockRejectedValue(new Error('qdrant down') as never);

    await expect(cleanupExpiredWidget(WIDGET_ID)).resolves.toBeUndefined();

    expect(mockContentSourceDestroy).toHaveBeenCalledTimes(1);
    expect(widget.destroy).toHaveBeenCalledTimes(1);
  });

  it('T-23-15: a RESOLVER throw (standalone widget with no userId) does not block the row deletion', async () => {
    const widget = demoWidgetRow({ userId: null, qdrantCollectionName: null });
    mockWidgetFindByPk.mockResolvedValue(widget as never);

    await expect(cleanupExpiredWidget(WIDGET_ID)).resolves.toBeUndefined();

    expect(deleteCalls()).toHaveLength(0);
    expect(logger.warn).toHaveBeenCalledWith(
      'Error deleting Qdrant collection for demo widget',
      expect.objectContaining({ widgetId: WIDGET_ID }),
    );
    expect(mockContentSourceDestroy).toHaveBeenCalledTimes(1);
    expect(widget.destroy).toHaveBeenCalledTimes(1);
  });
});
