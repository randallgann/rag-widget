/**
 * The reviewer's #34 P3 dashboard repro (docs/review/issue-34-p3/01-reviewer-dashboard.test.ts.txt),
 * with R20a's one-line edit named in the hand-off. The fixture's other cases are
 * dashboardIngest.test.ts's own and live there.
 */
import { it, expect, jest, beforeEach } from '@jest/globals';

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

it('review: two quotes must not relink and charge the same pending queued video',async()=>{
 rows=[row('v1',600)];
 let jobNo=0;IngestJobMock.create.mockImplementation(async(data:unknown)=>({id:`job-${++jobNo}`,...data as object}));
 const q1=await ingestJobService.dashboardQuote(OWNER,channel,['v1']);
 const q2=await ingestJobService.dashboardQuote(OWNER,channel,['v1']);
 let release:(()=>void)|undefined, entered:(()=>void)|undefined;
 const held=new Promise<void>(r=>release=r), queued=new Promise<void>(r=>entered=r);
 mockQueue.mockImplementationOnce(async()=>{entered!();await held;return 1;}).mockResolvedValue(1);
 const first=ingestJobService.acceptExisting(OWNER,channel,['v1'],q1.quote_id!);
 await queued;
 // R20a: the second acceptance is refused (was a bare await); the money assertion below is unchanged.
 await expect(ingestJobService.acceptExisting(OWNER,channel,['v1'],q2.quote_id!)).rejects.toBeInstanceOf(DashboardQuoteConflict);
 release!();await first;
 expect(mockDebitUsd).toHaveBeenCalledTimes(1);
});
