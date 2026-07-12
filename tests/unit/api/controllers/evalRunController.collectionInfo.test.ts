import { describe, it, expect, beforeEach, jest } from '@jest/globals';

/**
 * KC-10 — `getCollectionInfo` no longer reports a FALSE ZERO.
 *
 * The endpoint used to early-return `{documentCount: 0}` whenever `widget.qdrantCollectionName`
 * was null. The stored column is a CACHE, not a precondition, so that reported "0 documents" for
 * widgets that actually had content. It now falls back to the resolver.
 *
 * The site is READ-ONLY (Qdrant getCollection), so the fallback carries no destructive risk — but
 * it must never 500 a dashboard render, hence the two degradation cases below.
 *
 * The RESOLVER IS REAL here (pure logic over mocked models): the trap is that `Widget.findByPk`
 * must return a FULL row, or a missing `channelId` misclassifies a channel-bound widget as
 * standalone and reports the count of the wrong collection (F-02).
 */

const mockAuthenticateAndVerifyOwnership = jest.fn<any>();
const mockGetCollection = jest.fn<any>();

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

jest.mock('@/config/db', () => ({
  __esModule: true,
  default: { define: jest.fn().mockReturnValue({}), sync: jest.fn(), authenticate: jest.fn(), models: {} },
}));

jest.mock('@/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock('@qdrant/js-client-rest', () => ({
  __esModule: true,
  QdrantClient: jest.fn().mockImplementation(() => ({ getCollection: mockGetCollection })),
}));

jest.mock('@/services/eval/evalRunService', () => ({
  __esModule: true,
  evalRunService: { createRun: jest.fn() },
}));

jest.mock('@/services/eval/evalRunnerService', () => ({
  __esModule: true,
  evalRunnerService: { canStartRun: jest.fn(), executeRun: jest.fn(), checkChatServiceHealth: jest.fn() },
}));

jest.mock('@/services/eval/evalRunResultService', () => ({
  __esModule: true,
  evalRunResultService: { countCompletedByRunId: jest.fn() },
}));

jest.mock('@/api/controllers/evalController', () => ({
  __esModule: true,
  authenticateAndVerifyOwnership: mockAuthenticateAndVerifyOwnership,
}));

jest.mock('@/db/models/Widget', () => ({
  __esModule: true,
  default: { findByPk: jest.fn() },
}));

jest.mock('@/db/models/Channel', () => ({
  __esModule: true,
  default: { findByPk: jest.fn() },
}));

jest.mock('@/db/models/Folder', () => ({
  __esModule: true,
  default: { findByPk: jest.fn() },
}));

import { getCollectionInfo } from '@/api/controllers/evalRunController';
import Widget from '@/db/models/Widget';
import Channel from '@/db/models/Channel';
import Folder from '@/db/models/Folder';
import { logger } from '@/config/logger';

type MockFn = jest.Mock<any>;

const mockWidgetFindByPk = Widget.findByPk as unknown as MockFn;
const mockChannelFindByPk = Channel.findByPk as unknown as MockFn;
const mockFolderFindByPk = Folder.findByPk as unknown as MockFn;

const WIDGET_ID = 'w1';
const USER_ID = 'u2';

function mockRes() {
  const res: any = {};
  res.status = jest.fn<any>().mockReturnValue(res);
  res.json = jest.fn<any>().mockReturnValue(res);
  return res;
}

const req = () => ({ params: { widgetId: WIDGET_ID } }) as any;
const next = jest.fn();

/** A full (unprojected) Widget row, as `Widget.findByPk(widgetId)` returns. */
function widgetRow(overrides: Record<string, any> = {}) {
  return {
    id: WIDGET_ID,
    userId: USER_ID,
    channelId: null,
    slug: null,
    qdrantCollectionName: null,
    qdrantCollectionLastUpdated: null,
    ...overrides,
  };
}

function respondedData(res: any) {
  expect(res.json).toHaveBeenCalledTimes(1);
  return (res.json.mock.calls[0][0] as any).data;
}

describe('evalRunController.getCollectionInfo — KC-10 resolver fallback', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAuthenticateAndVerifyOwnership.mockResolvedValue({ userId: USER_ID });
    mockGetCollection.mockResolvedValue({ points_count: 42 });
  });

  it('KC-10: a NULL stored name reports the REAL count from the resolver-derived collection — not a hardcoded 0', async () => {
    mockWidgetFindByPk.mockResolvedValue(widgetRow({ slug: 'my-bot' }) as never);
    const res = mockRes();

    await getCollectionInfo(req(), res, next);

    expect(mockGetCollection).toHaveBeenCalledWith('cc-u2-my-bot-default');
    expect(respondedData(res).documentCount).toBe(42);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('logs that the collection was RESOLVED when no name was stored', async () => {
    mockWidgetFindByPk.mockResolvedValue(widgetRow({ slug: 'my-bot' }) as never);

    await getCollectionInfo(req(), mockRes(), next);

    expect(logger.info).toHaveBeenCalledWith(
      '[knowledge-context] eval collection resolved (no stored name)',
      { widgetId: WIDGET_ID, target: 'cc-u2-my-bot-default' },
    );
  });

  it('F-02: a CHANNEL-BOUND widget queries the CHANNEL collection, even with a stale stored name', async () => {
    mockWidgetFindByPk.mockResolvedValue(
      widgetRow({
        channelId: 'chan-1',
        slug: 'my-bot',
        qdrantCollectionName: 'cc-u2-my-bot-default', // the stale F-05 name
      }) as never,
    );
    mockChannelFindByPk.mockResolvedValue({ id: 'chan-1', userId: USER_ID, folderId: 'f1' } as never);
    mockFolderFindByPk.mockResolvedValue({ id: 'f1', slug: 'ai-news-daily' } as never);

    await getCollectionInfo(req(), mockRes(), next);

    expect(mockGetCollection).toHaveBeenCalledWith('cc-u2-ai-news-daily-default');
  });

  it('D-07: a STANDALONE widget with a stored name still queries the STORED collection', async () => {
    mockWidgetFindByPk.mockResolvedValue(
      widgetRow({ qdrantCollectionName: 'cc-demo-acct-w1-default' }) as never,
    );

    await getCollectionInfo(req(), mockRes(), next);

    expect(mockGetCollection).toHaveBeenCalledWith('cc-demo-acct-w1-default');
  });

  it('degrades to {0, null} — never a 500 — when the collection does not exist in Qdrant', async () => {
    mockWidgetFindByPk.mockResolvedValue(widgetRow({ slug: 'my-bot' }) as never);
    mockGetCollection.mockRejectedValue(new Error('Not found') as never);
    const res = mockRes();

    await getCollectionInfo(req(), res, next);

    expect(respondedData(res)).toEqual({ documentCount: 0, lastModified: null });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(next).not.toHaveBeenCalled();
  });

  it('degrades to {0, null} — never a 500 — when the RESOLVER throws (channel row gone)', async () => {
    mockWidgetFindByPk.mockResolvedValue(widgetRow({ channelId: 'chan-gone' }) as never);
    mockChannelFindByPk.mockResolvedValue(null as never); // resolver throws
    const res = mockRes();

    await getCollectionInfo(req(), res, next);

    expect(respondedData(res)).toEqual({ documentCount: 0, lastModified: null });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(next).not.toHaveBeenCalled();
    expect(mockGetCollection).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  it('T-23-13: ownership is verified BEFORE any resolution or Qdrant query', async () => {
    mockAuthenticateAndVerifyOwnership.mockResolvedValue(null as never); // denied; helper sent the response
    const res = mockRes();

    await getCollectionInfo(req(), res, next);

    expect(mockWidgetFindByPk).not.toHaveBeenCalled();
    expect(mockGetCollection).not.toHaveBeenCalled();
  });
});
