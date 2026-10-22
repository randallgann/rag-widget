import { describe, it, expect, jest, beforeEach } from '@jest/globals';

type AsyncFn = (...a: unknown[]) => Promise<unknown>;

// ---------------------------------------------------------------------------
// Mocks (jest-mocked models, the style of tests/unit/services/programmaticApiKey/*)
// ---------------------------------------------------------------------------

const tx = { commit: jest.fn<AsyncFn>(), rollback: jest.fn<AsyncFn>(), LOCK: { UPDATE: 'UPDATE' } };
jest.mock('../../../../src/config/db', () => ({
  __esModule: true,
  default: { transaction: jest.fn(() => Promise.resolve(tx)) },
}));
jest.mock('../../../../src/config/environment', () => ({
  __esModule: true,
  config: { youtube: { apiKey: 'yt-key' } },
}));
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn<AsyncFn>(), debug: jest.fn<AsyncFn>(), warn: jest.fn<AsyncFn>(), error: jest.fn<AsyncFn>() },
}));

// An in-memory Redis with the two quote scripts (spend once / give back), keyed like the real store.
const store = new Map<string, string>();
const fakeRedis = {
  get: jest.fn((k: string) => Promise.resolve(store.get(k) ?? null)),
  set: jest.fn((k: string, v: string) => { store.set(k, v); return Promise.resolve('OK'); }),
  eval: jest.fn((script: string, _n: number, cacheKey: string, usedKey: string, claim: string) => {
    if (script.includes("redis.call('GET', KEYS[1])")) {
      const quote = store.get(cacheKey);
      if (!quote) return Promise.resolve(0);
      store.delete(cacheKey);
      store.set(usedKey, `${claim}|${quote}`);
      return Promise.resolve(1);
    }
    const marker = store.get(usedKey);
    if (!marker || !marker.startsWith(`${claim}|`)) return Promise.resolve(0);
    store.delete(usedKey);
    store.set(cacheKey, marker.slice(claim.length + 1));
    return Promise.resolve(1);
  }),
};
let mockRedis: typeof fakeRedis | null = fakeRedis;
jest.mock('../../../../src/config/redis', () => ({
  __esModule: true,
  getRedisClient: () => mockRedis,
}));

const IngestJobMock = { findOne: jest.fn<AsyncFn>(), create: jest.fn<AsyncFn>(), findByPk: jest.fn<AsyncFn>(), update: jest.fn<AsyncFn>() };
jest.mock('../../../../src/db/models/IngestJob', () => ({ __esModule: true, default: IngestJobMock }));
const VideoMock = { findAll: jest.fn<AsyncFn>(), bulkCreate: jest.fn<AsyncFn>(), update: jest.fn<AsyncFn>(), findByPk: jest.fn<AsyncFn>(), count: jest.fn<AsyncFn>() };
jest.mock('../../../../src/db/models/Video', () => ({ __esModule: true, default: VideoMock }));
jest.mock('../../../../src/db/models/Channel', () => ({ __esModule: true, default: {} }));
const UserMock = { findByPk: jest.fn<AsyncFn>() };
jest.mock('../../../../src/db/models/User', () => ({ __esModule: true, default: UserMock }));
const TokenTransactionMock = { findAll: jest.fn<AsyncFn>() };
jest.mock('../../../../src/db/models/TokenTransaction', () => ({ __esModule: true, default: TokenTransactionMock }));
// jobCredits reads the stale sweep's message prefixes; its own dependencies are not exercised here.
jest.mock('../../../../src/db/models/TranscriptCache', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/services/transcription/transcriptCacheService', () => ({ __esModule: true, transcriptCacheService: {}, WAITING_CACHE_STAGE: 'waiting_cache' }));

const mockDebitUsd = jest.fn<AsyncFn>();
const mockRefundIngest = jest.fn<AsyncFn>();
const mockBroadcast = jest.fn(() => Promise.resolve());
jest.mock('../../../../src/services/billing/tokenTrackingService', () => {
  class InsufficientBalanceError extends Error {
    public requiredUsdMicros: number;
    public balanceUsdMicros: number;
    public paymentRequired: boolean;
    constructor(d: { requiredUsdMicros: number; balanceUsdMicros: number; paymentRequired: boolean }) {
      super('insufficient');
      this.name = 'InsufficientBalanceError';
      this.requiredUsdMicros = d.requiredUsdMicros;
      this.balanceUsdMicros = d.balanceUsdMicros;
      this.paymentRequired = d.paymentRequired;
    }
  }
  return {
    __esModule: true,
    InsufficientBalanceError,
    tokenTrackingService: {
      debitUsd: (...a: unknown[]) => mockDebitUsd(...a),
      refundIngest: (...a: unknown[]) => mockRefundIngest(...a),
      broadcastBalanceUpdate: (...a: unknown[]) => mockBroadcast(...(a as [])),
    },
  };
});

const mockCheckIngestBudget = jest.fn<AsyncFn>();
const mockRecordSpend = jest.fn(() => Promise.resolve());
jest.mock('../../../../src/services/programmaticApiKey/costGovernance', () => ({
  __esModule: true,
  checkIngestBudget: (...a: unknown[]) => mockCheckIngestBudget(...a),
  recordSpendInRedis: (...a: unknown[]) => mockRecordSpend(...(a as [])),
  // Issue #34: the real 402 mapping (Insufficient balance / Spend cap exceeded).
  budgetDenialProblem: (r: { reason?: string; detail?: string; requiredUsdMicros?: number | null; balanceUsdMicros?: number }, ext?: Record<string, unknown>) => {
    const { problems } = jest.requireActual('../../../../src/api/middlewares/problemDetails') as typeof import('../../../../src/api/middlewares/problemDetails');
    return r.reason === 'key_budget_exhausted'
      ? problems.spendCapExceeded(r.detail || 'cap', ext)
      : problems.insufficientBalance({ requiredUsdMicros: r.requiredUsdMicros ?? null, balanceUsdMicros: r.balanceUsdMicros ?? 0 }, ext);
  },
}));

const mockQueue = jest.fn<AsyncFn>();
jest.mock('../../../../src/services/processing/videoProcessor', () => ({
  __esModule: true,
  videoProcessorService: { queueVideosForProcessing: (...a: unknown[]) => mockQueue(...a) },
}));

// The real parser and error class; only the YouTube-calling resolvers are mocked.
const mockResolveVideos = jest.fn<AsyncFn>();
const mockResolveChannel = jest.fn<AsyncFn>();
const mockResolvePlaylist = jest.fn<AsyncFn>();
jest.mock('../../../../src/services/youtube/urlResolver', () => {
  const actual = jest.requireActual('../../../../src/services/youtube/urlResolver') as Record<string, unknown>;
  return {
    __esModule: true,
    ...actual,
    resolveVideos: (...a: unknown[]) => mockResolveVideos(...a),
    resolveChannel: (...a: unknown[]) => mockResolveChannel(...a),
    resolvePlaylist: (...a: unknown[]) => mockResolvePlaylist(...a),
  };
});

import {
  ingestJobService,
  DashboardQuoteConflict,
  DashboardInsufficientBalance,
} from '../../../../src/services/ingest/ingestJobService';

/**
 * Issue #34 P3-R1..R3: dashboard ingest. A binding quote in the session namespace, processing
 * debits exactly the quote or answers 409 with a fresh one, only pending/failed rows, NULL
 * durations re-fetched (still NULL bills the minimum), live refused, reprocessing charged again.
 */

const OWNER = 'user-1';
const channel = { id: 'chan-1', userId: OWNER } as never;

type Row = { id: string; youtubeId: string; title: string; durationSeconds: number | null; processingStatus: string; processingStage?: string | null };
let rows: Row[];
const row = (id: string, durationSeconds: number | null, processingStatus = 'pending', processingStage: string | null = null): Row =>
  ({ id, youtubeId: `yt_${id}`, title: `Video ${id}`, durationSeconds, processingStatus, processingStage });

beforeEach(() => {
  jest.clearAllMocks();
  store.clear();
  mockRedis = fakeRedis;
  rows = [row('v1', 600), row('v2', 61, 'failed'), row('v3', 300, 'completed'), row('v4', 200, 'processing'), row('v5', 90, 'pending', 'waiting_cache')];
  VideoMock.findAll.mockImplementation((q: unknown) => {
    const ids = (q as { where: { id: string[] } }).where.id;
    return Promise.resolve(rows.filter(r => ids.includes(r.id)).map(r => ({ ...r })));
  });
  VideoMock.update.mockImplementation((patch: unknown, q: unknown) => {
    const where = (q as { where: { id: string | string[]; processingStatus?: string[] } }).where;
    const ids = Array.isArray(where.id) ? where.id : [where.id];
    const hit = rows.filter(r => ids.includes(r.id) && (!where.processingStatus || where.processingStatus.includes(r.processingStatus)));
    hit.forEach(r => Object.assign(r, patch as Partial<Row>));
    return Promise.resolve([hit.length]);
  });
  UserMock.findByPk.mockResolvedValue({ id: OWNER, balanceUsdMicros: 5_000_000, subscriptionStatus: 'none' });
  IngestJobMock.create.mockImplementation((data: unknown) => Promise.resolve({ id: 'job-1', ...(data as object) }));
  IngestJobMock.findByPk.mockImplementation((id: unknown) => Promise.resolve({ id, videosAccepted: 2 }));
  IngestJobMock.update.mockResolvedValue([1]);
  mockDebitUsd.mockResolvedValue({ usdMicros: 120_000, alreadyDebited: false, tokenTransactionId: 'tt' });
  mockQueue.mockResolvedValue(1);
});

describe('dashboardQuote', () => {
  it('prices pending and failed rows at standard, lists the rest as not processable', async () => {
    const quote = await ingestJobService.dashboardQuote(OWNER, channel, ['v1', 'v2', 'v3', 'v4', 'v5', 'missing']);

    expect(quote.quality).toBe('standard');
    expect(quote.lines.map(l => [l.video_id, l.billed_minutes])).toEqual([['v1', 10], ['v2', 2]]);
    expect(quote).toMatchObject({ videos: 2, billed_minutes: 12, price_usd_micros: 120_000, price_usd: '0.12', sufficient_funds: true });
    expect(quote.not_processable).toEqual([
      { video_id: 'missing', title: null, reason: 'not_found' },
      { video_id: 'v3', title: 'Video v3', reason: 'completed' },
      { video_id: 'v4', title: 'Video v4', reason: 'in_progress' },
      { video_id: 'v5', title: 'Video v5', reason: 'in_progress' },
    ]);
    expect(quote.quote_id).toMatch(/^qt_[A-Za-z0-9]{24}$/);
    expect(store.has(`dash:quote:${OWNER}:${quote.quote_id}`)).toBe(true);
  });

  it('re-fetches a NULL duration and stores it', async () => {
    rows = [row('v1', null)];
    mockResolveVideos.mockResolvedValue({ videos: [{ videoId: 'yt_v1', durationSeconds: 125 }], rejected: [] });

    const quote = await ingestJobService.dashboardQuote(OWNER, channel, ['v1']);

    expect(mockResolveVideos).toHaveBeenCalledWith(['yt_v1'], { apiKey: 'yt-key' });
    expect(VideoMock.update).toHaveBeenCalledWith({ durationSeconds: 125, duration: 'PT125S' }, { where: { id: 'v1' } });
    expect(quote).toMatchObject({ billed_minutes: 3, price_usd_micros: 30_000 });
  });

  it('a duration still NULL after the re-fetch bills the 1-minute minimum', async () => {
    rows = [row('v1', null)];
    mockResolveVideos.mockResolvedValue({ videos: [], rejected: [{ videoId: 'yt_v1', reason: 'not_found' }] });

    const quote = await ingestJobService.dashboardQuote(OWNER, channel, ['v1']);

    expect(quote).toMatchObject({ videos: 1, billed_minutes: 1, price_usd_micros: 10_000 });
  });

  it('a live or upcoming video (0 s) is refused as live', async () => {
    rows = [row('v1', 0), row('v2', 0)];
    mockResolveVideos.mockResolvedValue({ videos: [], rejected: [{ videoId: 'yt_v1', reason: 'live' }, { videoId: 'yt_v2', reason: 'upcoming' }] });

    const quote = await ingestJobService.dashboardQuote(OWNER, channel, ['v1', 'v2']);

    expect(quote.videos).toBe(0);
    expect(quote.quote_id).toBeNull();
    expect(quote.not_processable.map(n => n.reason)).toEqual(['live', 'live']);
  });

  it('a YouTube outage while re-fetching is a 503, never an under-quote', async () => {
    rows = [row('v1', null)];
    const { UrlResolveError } = jest.requireActual('../../../../src/services/youtube/urlResolver') as { UrlResolveError: new (c: string, m: string) => Error };
    mockResolveVideos.mockRejectedValue(new UrlResolveError('youtube_unavailable', 'down'));

    await expect(ingestJobService.dashboardQuote(OWNER, channel, ['v1'])).rejects.toMatchObject({ status: 503 });
  });

  it('reports a short balance', async () => {
    UserMock.findByPk.mockResolvedValue({ id: OWNER, balanceUsdMicros: 100_000, subscriptionStatus: 'none' });
    expect(await ingestJobService.dashboardQuote(OWNER, channel, ['v1', 'v2'])).toMatchObject({ sufficient_funds: false, balance_usd: '0.10' });
  });
});

describe('acceptExisting', () => {
  it('debits exactly the quoted amount, links the rows to the job, then queues them', async () => {
    const quote = await ingestJobService.dashboardQuote(OWNER, channel, ['v1', 'v2', 'v3']);

    const job = await ingestJobService.acceptExisting(OWNER, channel, ['v3', 'v2', 'v1'], quote.quote_id!);

    expect(IngestJobMock.create).toHaveBeenCalledWith(
      expect.objectContaining({ userId: OWNER, channelId: 'chan-1', quality: 'standard', priceUsdMicros: 120_000, billedMinutes: 12, videosAccepted: 2, apiKeyId: null, quoteId: quote.quote_id }),
      { transaction: tx }
    );
    expect(mockDebitUsd).toHaveBeenCalledWith(OWNER, 120_000, expect.stringContaining('dashboard'), null, 'job-1', tx);
    expect(rows.find(r => r.id === 'v2')).toMatchObject({ processingStatus: 'processing', processingStage: 'queued', ingestJobId: 'job-1' });
    expect(mockQueue.mock.calls.map(c => c[0])).toEqual([['v1'], ['v2']]);
    expect(tx.commit).toHaveBeenCalled();
    expect(job.id).toBe('job-1');
  });

  it('a changed selection is a 409 with a fresh quote, and nothing is charged', async () => {
    const quote = await ingestJobService.dashboardQuote(OWNER, channel, ['v1']);
    await expect(ingestJobService.acceptExisting(OWNER, channel, ['v1', 'v2'], quote.quote_id!)).rejects.toBeInstanceOf(DashboardQuoteConflict);
    expect(mockDebitUsd).not.toHaveBeenCalled();
  });

  it('an expired (or unknown) quote is a 409 with a fresh quote', async () => {
    const error = await ingestJobService.acceptExisting(OWNER, channel, ['v1'], 'qt_AAAAAAAAAAAAAAAAAAAAAAAA').catch(e => e);
    expect(error).toBeInstanceOf(DashboardQuoteConflict);
    expect((error as DashboardQuoteConflict).quote.price_usd_micros).toBe(100_000);
    expect(mockDebitUsd).not.toHaveBeenCalled();
  });

  it('a duration that changed since the quote is a 409', async () => {
    const quote = await ingestJobService.dashboardQuote(OWNER, channel, ['v1']);
    rows[0].durationSeconds = 700;
    await expect(ingestJobService.acceptExisting(OWNER, channel, ['v1'], quote.quote_id!)).rejects.toBeInstanceOf(DashboardQuoteConflict);
    expect(mockDebitUsd).not.toHaveBeenCalled();
  });

  it('a row that started processing after the quote is refused (409), never charged twice', async () => {
    const quote = await ingestJobService.dashboardQuote(OWNER, channel, ['v1']);
    rows[0].processingStatus = 'processing';
    await expect(ingestJobService.acceptExisting(OWNER, channel, ['v1'], quote.quote_id!)).rejects.toBeInstanceOf(DashboardQuoteConflict);
    expect(mockDebitUsd).not.toHaveBeenCalled();
  });

  it('R20: another quote claims the row between our read and our claim: 409, rolled back with no debit, quote given back', async () => {
    const quote = await ingestJobService.dashboardQuote(OWNER, channel, ['v1']);
    const reads = VideoMock.findAll.getMockImplementation()!;
    VideoMock.findAll.mockImplementation(async (q: unknown) => {
      const snapshot = await reads(q);
      rows[0].processingStatus = 'processing'; // the other acceptance commits after our read
      return snapshot;
    });

    await expect(ingestJobService.acceptExisting(OWNER, channel, ['v1'], quote.quote_id!)).rejects.toBeInstanceOf(DashboardQuoteConflict);
    expect(mockDebitUsd).not.toHaveBeenCalled();
    expect(tx.rollback).toHaveBeenCalled();
    expect(store.has(`dash:quote:${OWNER}:${quote.quote_id}`)).toBe(true);
    expect(mockQueue).not.toHaveBeenCalled();
  });

  it('a double click: the second use of the same quote is a 409 and charges nothing', async () => {
    const quote = await ingestJobService.dashboardQuote(OWNER, channel, ['v1']);
    await ingestJobService.acceptExisting(OWNER, channel, ['v1'], quote.quote_id!);
    rows[0].processingStatus = 'pending';
    await expect(ingestJobService.acceptExisting(OWNER, channel, ['v1'], quote.quote_id!)).rejects.toBeInstanceOf(DashboardQuoteConflict);
    expect(mockDebitUsd).toHaveBeenCalledTimes(1);
  });

  it('a short balance rolls back, gives the quote back, and is a 402 with the quote', async () => {
    const { InsufficientBalanceError } = jest.requireMock('../../../../src/services/billing/tokenTrackingService') as { InsufficientBalanceError: new (d: object) => Error };
    const quote = await ingestJobService.dashboardQuote(OWNER, channel, ['v1']);
    mockDebitUsd.mockRejectedValueOnce(new InsufficientBalanceError({ requiredUsdMicros: 100_000, balanceUsdMicros: 10_000, paymentRequired: false }));

    const error = await ingestJobService.acceptExisting(OWNER, channel, ['v1'], quote.quote_id!).catch(e => e);

    expect(error).toBeInstanceOf(DashboardInsufficientBalance);
    expect(error).toMatchObject({ requiredUsdMicros: 100_000, balanceUsdMicros: 10_000 });
    expect(tx.rollback).toHaveBeenCalled();
    expect(store.has(`dash:quote:${OWNER}:${quote.quote_id}`)).toBe(true);
    expect(mockQueue).not.toHaveBeenCalled();
  });

  it('reprocessing a failed video is a new job and a new charge', async () => {
    const first = await ingestJobService.dashboardQuote(OWNER, channel, ['v2']);
    await ingestJobService.acceptExisting(OWNER, channel, ['v2'], first.quote_id!);
    rows.find(r => r.id === 'v2')!.processingStatus = 'failed';
    IngestJobMock.create.mockImplementationOnce((data: unknown) => Promise.resolve({ id: 'job-2', ...(data as object) }));

    const second = await ingestJobService.dashboardQuote(OWNER, channel, ['v2']);
    await ingestJobService.acceptExisting(OWNER, channel, ['v2'], second.quote_id!);

    expect(mockDebitUsd).toHaveBeenCalledTimes(2);
    expect(mockDebitUsd.mock.calls[1][4]).toBe('job-2');
  });

  it('a video that fails to queue is failed and refunded through onVideoTerminal', async () => {
    const quote = await ingestJobService.dashboardQuote(OWNER, channel, ['v1']);
    mockQueue.mockResolvedValue(0);
    const terminal = jest.spyOn(ingestJobService, 'onVideoTerminal').mockResolvedValue(undefined);

    await ingestJobService.acceptExisting(OWNER, channel, ['v1'], quote.quote_id!);

    expect(terminal).toHaveBeenCalledWith('v1', 'failed', expect.stringContaining('Failed to queue'));
    terminal.mockRestore();
  });
});
