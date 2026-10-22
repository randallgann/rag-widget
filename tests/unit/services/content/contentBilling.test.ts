import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * Issue #34 P3-R13: widget content charging. YouTube is priced from YouTube's own duration (never
 * the client's), media from the length probed at upload (refused when unreadable); a live video
 * can't be priced; the debit is keyed content:<id>:<quote> and refunded once; documents and URLs
 * are free.
 */

type AsyncFn = (...a: unknown[]) => Promise<unknown>;

const tx = { commit: jest.fn(), rollback: jest.fn(), LOCK: { UPDATE: 'UPDATE' } };
jest.mock('../../../../src/config/db', () => ({ __esModule: true, default: { transaction: jest.fn(() => Promise.resolve(tx)) } }));
jest.mock('../../../../src/config/environment', () => ({ __esModule: true, config: { youtube: { apiKey: 'yt-key' } } }));
jest.mock('../../../../src/config/logger', () => ({ __esModule: true, logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const store = new Map<string, string>();
jest.mock('../../../../src/config/redis', () => ({
  __esModule: true,
  getRedisClient: () => ({
    get: (k: string) => Promise.resolve(store.get(k) ?? null),
    set: (k: string, v: string) => { store.set(k, v); return Promise.resolve('OK'); },
    eval: (script: string, _n: number, cacheKey: string, usedKey: string, claim: string) => {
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
    },
  }),
}));

const mockUserFindByPk = jest.fn<AsyncFn>();
jest.mock('../../../../src/db/models/User', () => ({ __esModule: true, default: { findByPk: (...a: unknown[]) => mockUserFindByPk(...a) } }));
const mockUploadFindOne = jest.fn<AsyncFn>();
jest.mock('../../../../src/db/models/Upload', () => ({ __esModule: true, default: { findOne: (...a: unknown[]) => mockUploadFindOne(...a) } }));
// R20: the source is locked and claimed in the debit's transaction.
const mockSourceFindByPk = jest.fn<AsyncFn>();
jest.mock('../../../../src/db/models/ContentSource', () => ({ __esModule: true, default: { findByPk: (...a: unknown[]) => mockSourceFindByPk(...a) } }));
const sourceRow = (processingStatus: string) => {
  const row: Record<string, unknown> & { update: jest.Mock } = {
    id: 'cs-1', processingStatus, metadata: { youtubeVideoId: 'dQw4w9WgXcQ' }, processingStartedAt: null,
    update: jest.fn((patch: unknown) => { Object.assign(row, patch); return Promise.resolve(row); }),
  };
  return row;
};
const mockTtFindOne = jest.fn<AsyncFn>();
jest.mock('../../../../src/db/models/TokenTransaction', () => ({ __esModule: true, default: { findOne: (...a: unknown[]) => mockTtFindOne(...a) } }));
const mockDebit = jest.fn<AsyncFn>();
const mockCredit = jest.fn<AsyncFn>();
jest.mock('../../../../src/services/billing/tokenTrackingService', () => ({
  __esModule: true,
  InsufficientBalanceError: class extends Error {},
  tokenTrackingService: {
    debitUsd: (...a: unknown[]) => mockDebit(...a),
    creditBalance: (...a: unknown[]) => mockCredit(...a),
    broadcastBalanceUpdate: () => Promise.resolve(),
  },
}));
const mockResolveVideos = jest.fn<AsyncFn>();
jest.mock('../../../../src/services/youtube/urlResolver', () => {
  const actual = jest.requireActual('../../../../src/services/youtube/urlResolver') as Record<string, unknown>;
  return { __esModule: true, ...actual, resolveVideos: (...a: unknown[]) => mockResolveVideos(...a) };
});

import {
  chargeContentAttempt,
  ContentAlreadyProcessing,
  ContentNotPriceable,
  ContentQuoteConflict,
  contentTarget,
  quoteContent,
  refundContentAttempt,
} from '../../../../src/services/content/contentBilling';

const USER = 'user-1';
const YT = { kind: 'youtube' as const, youtubeVideoId: 'dQw4w9WgXcQ' };

beforeEach(() => {
  jest.clearAllMocks();
  store.clear();
  mockUserFindByPk.mockResolvedValue({ id: USER, balanceUsdMicros: 5_000_000, subscriptionStatus: 'none' });
  mockResolveVideos.mockResolvedValue({ videos: [{ videoId: YT.youtubeVideoId, durationSeconds: 754 }], rejected: [] });
  mockDebit.mockResolvedValue({ usdMicros: 130_000, alreadyDebited: false });
  mockSourceFindByPk.mockResolvedValue(sourceRow('pending'));
});

describe('quoteContent', () => {
  it("a YouTube video is priced from YouTube's own duration at standard (13 min = $0.13)", async () => {
    const quote = await quoteContent(USER, 'w1', YT);
    expect(mockResolveVideos).toHaveBeenCalledWith(['dQw4w9WgXcQ'], { apiKey: 'yt-key' });
    expect(quote).toMatchObject({ free: false, duration_seconds: 754, billed_minutes: 13, price_usd_micros: 130_000, sufficient_funds: true });
    expect(quote.quote_id).toMatch(/^qt_/);
  });

  it('a live or upcoming video cannot be priced (400)', async () => {
    mockResolveVideos.mockResolvedValue({ videos: [], rejected: [{ videoId: YT.youtubeVideoId, reason: 'live' }] });
    await expect(quoteContent(USER, 'w1', YT)).rejects.toMatchObject({ status: 400 });
  });

  it("media is priced from the caller's own probed upload; unknown or unreadable is refused (422)", async () => {
    mockUploadFindOne.mockResolvedValueOnce({ id: 'up-1', durationSeconds: 125 });
    const quote = await quoteContent(USER, 'w1', { kind: 'upload', gcsPath: 'gs://b/u/1.mp3' });
    expect(mockUploadFindOne).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: USER, filePath: 'gs://b/u/1.mp3' } }));
    expect(quote.billed_minutes).toBe(3);

    mockUploadFindOne.mockResolvedValueOnce({ id: 'up-2', durationSeconds: null });
    const error = await quoteContent(USER, 'w1', { kind: 'upload', gcsPath: 'gs://b/u/2.webm' }).catch(e => e);
    expect(error).toBeInstanceOf(ContentNotPriceable);
    expect(error).toMatchObject({ status: 422, message: "We couldn't read this file's length. Try MP3, M4A, MP4 or MOV." });
  });

  it('documents and URLs are free', async () => {
    expect(contentTarget({ sourceType: 'upload', metadata: { gcsPath: 'gs://b/d.pdf', format: 'pdf' } } as never)).toBeNull();
    expect(contentTarget({ sourceType: 'url', metadata: { url: 'https://x' } } as never)).toBeNull();
    expect(await quoteContent(USER, 'w1', null)).toMatchObject({ free: true, quote_id: null, price_usd_micros: 0 });
  });
});

describe('chargeContentAttempt', () => {
  it('debits the quote under content:<id>:<quote> and claims the source in the same transaction (R20/R22)', async () => {
    const row = sourceRow('pending');
    mockSourceFindByPk.mockResolvedValue(row);
    const quote = await quoteContent(USER, 'w1', YT);
    const key = await chargeContentAttempt(USER, 'w1', 'cs-1', YT, quote.quote_id);
    expect(key).toBe(`content:cs-1:${quote.quote_id}`);
    expect(mockSourceFindByPk).toHaveBeenCalledWith('cs-1', expect.objectContaining({ transaction: tx, lock: expect.anything() }));
    expect(mockDebit).toHaveBeenCalledWith(USER, 130_000, expect.stringContaining('widget content cs-1'), null, null, tx, 'ingest', key);
    expect(row.update).toHaveBeenCalledWith(expect.objectContaining({
      processingStatus: 'pending', processingStartedAt: expect.any(Date), metadata: expect.objectContaining({ youtubeVideoId: 'dQw4w9WgXcQ', currentAttemptKey: key }),
    }), { transaction: tx });
  });

  it('R20: a source not in the expected state (already being processed) is a 409; nothing is charged and the quote comes back', async () => {
    mockSourceFindByPk.mockResolvedValue(sourceRow('processing'));
    const quote = await quoteContent(USER, 'w1', YT);
    await expect(chargeContentAttempt(USER, 'w1', 'cs-1', YT, quote.quote_id, 'failed')).rejects.toBeInstanceOf(ContentAlreadyProcessing);
    expect(mockDebit).not.toHaveBeenCalled();
    expect(tx.rollback).toHaveBeenCalled();
    // the quote was given back: the same quote can pay once the source is retryable
    mockSourceFindByPk.mockResolvedValue(sourceRow('failed'));
    await expect(chargeContentAttempt(USER, 'w1', 'cs-1', YT, quote.quote_id, 'failed')).resolves.toBe(`content:cs-1:${quote.quote_id}`);
  });

  it('a quote for another video or widget is a 409; nothing is charged', async () => {
    const quote = await quoteContent(USER, 'w1', YT);
    await expect(chargeContentAttempt(USER, 'w1', 'cs-1', { kind: 'youtube', youtubeVideoId: 'AAAAAAAAAAA' }, quote.quote_id)).rejects.toBeInstanceOf(ContentQuoteConflict);
    await expect(chargeContentAttempt(USER, 'w2', 'cs-1', YT, quote.quote_id)).rejects.toBeInstanceOf(ContentQuoteConflict);
    expect(mockDebit).not.toHaveBeenCalled();
  });
});

describe('refundContentAttempt (#34 R22: exactly the attempt named by its key)', () => {
  it('refunds that attempt once; a free source refunds nothing', async () => {
    mockTtFindOne.mockResolvedValueOnce({ userId: USER, amountUsdMicros: -130_000, idempotencyKey: 'content:cs-1:qt_X' });
    mockCredit.mockResolvedValueOnce({ alreadyCredited: false });
    expect(await refundContentAttempt('cs-1', 'transcription failed', 'content:cs-1:qt_X')).toBe(true);
    expect(mockTtFindOne).toHaveBeenCalledWith({ where: { transactionType: 'ingest', idempotencyKey: 'content:cs-1:qt_X' } });
    expect(mockCredit).toHaveBeenCalledWith(USER, 130_000, 'refund', expect.any(String), { idempotencyKey: 'content:cs-1:qt_X' });

    mockTtFindOne.mockResolvedValueOnce(null);
    expect(await refundContentAttempt('cs-url', 'failed', 'content:cs-url:qt_Y')).toBe(false);
  });

  it('no key, or another source\'s key: nothing is guessed, nothing refunded', async () => {
    expect(await refundContentAttempt('cs-1', 'failed', undefined)).toBe(false);
    expect(await refundContentAttempt('cs-1', 'failed', 'content:cs-2:qt_X')).toBe(false);
    expect(mockTtFindOne).not.toHaveBeenCalled();
    expect(mockCredit).not.toHaveBeenCalled();
  });
});
