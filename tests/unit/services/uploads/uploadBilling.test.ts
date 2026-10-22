import { Op } from 'sequelize';
import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * Issue #34 P3-R6: media uploads are charged by their probed length (fast = standard $0.01/min,
 * accurate = Whisper $0.03/min) from a binding quote, debited before publishing, refunded once per
 * failed attempt. Documents are never charged; an unreadable length is refused.
 */

type AsyncFn = (...a: unknown[]) => Promise<unknown>;

const tx = { commit: jest.fn(), rollback: jest.fn(), LOCK: { UPDATE: 'UPDATE' } };
jest.mock('../../../../src/config/db', () => ({ __esModule: true, default: { transaction: jest.fn(() => Promise.resolve(tx)) } }));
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
const mockUploadFindByPk = jest.fn<AsyncFn>();
jest.mock('../../../../src/db/models/Upload', () => ({ __esModule: true, default: { findByPk: (...a: unknown[]) => mockUploadFindByPk(...a) } }));
const mockTtFindOne = jest.fn<AsyncFn>();
jest.mock('../../../../src/db/models/TokenTransaction', () => ({ __esModule: true, default: { findOne: (...a: unknown[]) => mockTtFindOne(...a) } }));

const mockDebit = jest.fn<AsyncFn>();
const mockCredit = jest.fn<AsyncFn>();
jest.mock('../../../../src/services/billing/tokenTrackingService', () => {
  class InsufficientBalanceError extends Error {
    constructor(public d: { requiredUsdMicros: number; balanceUsdMicros: number; paymentRequired: boolean }) { super('insufficient'); }
    get requiredUsdMicros() { return this.d.requiredUsdMicros; }
    get balanceUsdMicros() { return this.d.balanceUsdMicros; }
    get paymentRequired() { return this.d.paymentRequired; }
  }
  return {
    __esModule: true,
    InsufficientBalanceError,
    tokenTrackingService: {
      debitUsd: (...a: unknown[]) => mockDebit(...a),
      creditBalance: (...a: unknown[]) => mockCredit(...a),
      broadcastBalanceUpdate: () => Promise.resolve(),
    },
  };
});

import {
  chargeUploadAttempt,
  quoteUpload,
  refundUploadAttempt,
  UploadDurationUnreadable,
  UploadInsufficientBalance,
  UploadQuoteConflict,
  UNREADABLE_DURATION_MESSAGE,
} from '../../../../src/services/uploads/uploadBilling';

const USER = 'user-1';
const media = (durationSeconds: number | null = 600, format = 'mp3') => ({ id: 'up-1', userId: USER, format, durationSeconds }) as never;

beforeEach(() => {
  jest.clearAllMocks();
  store.clear();
  mockUserFindByPk.mockResolvedValue({ id: USER, balanceUsdMicros: 5_000_000, subscriptionStatus: 'none' });
  mockDebit.mockResolvedValue({ usdMicros: 100_000, alreadyDebited: false, tokenTransactionId: 'tt' });
});

describe('quoteUpload', () => {
  it.each([
    ['fast', 'standard', 100_000],
    ['accurate', 'whisper', 300_000],
    [undefined, 'standard', 100_000],
  ])('modelType %p prices %s: 10 min = %p micros', async (modelType, quality, micros) => {
    const quote = await quoteUpload(USER, media(600), modelType);
    expect(quote).toMatchObject({ free: false, quality, billed_minutes: 10, price_usd_micros: micros, sufficient_funds: true });
    expect(quote.quote_id).toMatch(/^qt_/);
  });

  it.each(['pdf', 'docx', 'txt'])('a %s document is free and gets no quote', async format => {
    expect(await quoteUpload(USER, media(null, format), 'fast')).toMatchObject({ free: true, quote_id: null, price_usd_micros: 0 });
  });

  it('an unreadable length refuses with the owner-approved line', async () => {
    await expect(quoteUpload(USER, media(null), 'fast')).rejects.toBeInstanceOf(UploadDurationUnreadable);
    expect(UNREADABLE_DURATION_MESSAGE).toBe("We couldn't read this file's length. Try MP3, M4A, MP4 or MOV.");
  });
});

describe('chargeUploadAttempt', () => {
  it('debits exactly the quote, keyed upload:<id>:<quote>, before anything is published', async () => {
    const quote = await quoteUpload(USER, media(600), 'accurate');
    const key = await chargeUploadAttempt(USER, media(600), 'accurate', quote.quote_id);

    expect(key).toBe(`upload:up-1:${quote.quote_id}`);
    expect(mockDebit).toHaveBeenCalledWith(USER, 300_000, 'upload:up-1 (10 min, whisper)', null, null, tx, 'ingest', key);
    expect(tx.commit).toHaveBeenCalled();
  });

  it('a changed model is a 409 with a fresh quote; nothing is charged', async () => {
    const quote = await quoteUpload(USER, media(600), 'fast');
    await expect(chargeUploadAttempt(USER, media(600), 'accurate', quote.quote_id)).rejects.toBeInstanceOf(UploadQuoteConflict);
    expect(mockDebit).not.toHaveBeenCalled();
  });

  it('no quote, or a spent one, is a 409; a quote is used once', async () => {
    await expect(chargeUploadAttempt(USER, media(600), 'fast', undefined)).rejects.toBeInstanceOf(UploadQuoteConflict);
    const quote = await quoteUpload(USER, media(600), 'fast');
    await chargeUploadAttempt(USER, media(600), 'fast', quote.quote_id);
    await expect(chargeUploadAttempt(USER, media(600), 'fast', quote.quote_id)).rejects.toBeInstanceOf(UploadQuoteConflict);
    expect(mockDebit).toHaveBeenCalledTimes(1);
  });

  it('a short balance is a 402; the quote is given back', async () => {
    const { InsufficientBalanceError } = jest.requireMock('../../../../src/services/billing/tokenTrackingService') as { InsufficientBalanceError: new (d: object) => Error };
    const quote = await quoteUpload(USER, media(600), 'fast');
    mockDebit.mockRejectedValueOnce(new InsufficientBalanceError({ requiredUsdMicros: 100_000, balanceUsdMicros: 5_000, paymentRequired: false }));

    await expect(chargeUploadAttempt(USER, media(600), 'fast', quote.quote_id)).rejects.toBeInstanceOf(UploadInsufficientBalance);
    expect(tx.rollback).toHaveBeenCalled();
    expect(store.has(`dash:upload-quote:${USER}:${quote.quote_id}`)).toBe(true);
  });
});

describe('refundUploadAttempt (#34 R22: exactly the current attempt)', () => {
  const STARTED = new Date('2026-10-22T15:00:00Z');

  it("without a key: the one debit at or after the row's processing_started_at, refunded once under its key", async () => {
    mockUploadFindByPk.mockResolvedValue({ id: 'up-1', processingStartedAt: STARTED });
    mockTtFindOne.mockResolvedValue({ userId: USER, amountUsdMicros: -300_000, idempotencyKey: 'upload:up-1:qt_X' });
    mockCredit.mockResolvedValueOnce({ alreadyCredited: false }).mockResolvedValueOnce({ alreadyCredited: true });

    expect(await refundUploadAttempt('up-1', 'transcription failed')).toBe(true);
    expect(await refundUploadAttempt('up-1', 'transcription failed again')).toBe(false);

    expect(mockCredit).toHaveBeenCalledWith(USER, 300_000, 'refund', expect.stringContaining('upload processing failed'), { idempotencyKey: 'upload:up-1:qt_X' });
    const where = (mockTtFindOne.mock.calls[0][0] as { where: Record<string, unknown> }).where;
    expect(where).toMatchObject({ transactionType: 'ingest', createdAt: { [Op.gte]: STARTED } });
  });

  it('with the key: that debit only', async () => {
    mockTtFindOne.mockResolvedValue({ userId: USER, amountUsdMicros: -300_000, idempotencyKey: 'upload:up-1:qt_A' });
    mockCredit.mockResolvedValue({ alreadyCredited: false });
    expect(await refundUploadAttempt('up-1', 'publish failed', 'upload:up-1:qt_A')).toBe(true);
    expect(mockTtFindOne).toHaveBeenCalledWith({ where: { transactionType: 'ingest', idempotencyKey: 'upload:up-1:qt_A' }, order: [['createdAt', 'ASC']] });
    expect(mockUploadFindByPk).not.toHaveBeenCalled();
  });

  it("another upload's key refunds nothing", async () => {
    expect(await refundUploadAttempt('up-1', 'x', 'upload:up-2:qt_A')).toBe(false);
    expect(mockCredit).not.toHaveBeenCalled();
  });

  it('no recorded attempt start: nothing is guessed, nothing refunded', async () => {
    mockUploadFindByPk.mockResolvedValue({ id: 'up-1', processingStartedAt: null });
    expect(await refundUploadAttempt('up-1', 'failed')).toBe(false);
    expect(mockTtFindOne).not.toHaveBeenCalled();
    expect(mockCredit).not.toHaveBeenCalled();
  });

  it('an unpaid upload (a document) refunds nothing', async () => {
    mockUploadFindByPk.mockResolvedValue({ id: 'doc-1', processingStartedAt: STARTED });
    mockTtFindOne.mockResolvedValue(null);
    expect(await refundUploadAttempt('doc-1', 'failed')).toBe(false);
    expect(mockCredit).not.toHaveBeenCalled();
  });
});
