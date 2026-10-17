import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { Op } from 'sequelize';

/** T2-P3 stale sweep: both buckets, guards, batch cap, singleton timer, test-env no-op. */

const mockInfo = jest.fn();
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: (...a: unknown[]) => mockInfo(...a), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
const mockFindAll = jest.fn<(...args: unknown[]) => Promise<unknown[]>>();
const mockUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockCount = jest.fn<(...args: unknown[]) => Promise<number>>();
jest.mock('../../../../src/db/models/Video', () => ({
  __esModule: true,
  default: {
    findAll: (...a: unknown[]) => mockFindAll(...a),
    update: (...a: unknown[]) => mockUpdate(...a),
    count: (...a: unknown[]) => mockCount(...a),
  },
}));
const mockRowFindByPk = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/db/models/TranscriptCache', () => ({
  __esModule: true,
  default: { findByPk: (...a: unknown[]) => mockRowFindByPk(...a) },
}));
const cache = {
  onVideoTerminal: jest.fn<(...args: unknown[]) => Promise<void>>(),
  fanOut: jest.fn<(...args: unknown[]) => Promise<number>>(),
  failWaiter: jest.fn<(...args: unknown[]) => Promise<boolean>>(),
  failRowAndWaiters: jest.fn<(...args: unknown[]) => Promise<number>>(),
};
jest.mock('../../../../src/services/transcription/transcriptCacheService', () => ({
  __esModule: true,
  WAITING_CACHE_STAGE: 'waiting_cache',
  transcriptCacheService: {
    onVideoTerminal: (...a: unknown[]) => cache.onVideoTerminal(...a),
    fanOut: (...a: unknown[]) => cache.fanOut(...a),
    failWaiter: (...a: unknown[]) => cache.failWaiter(...a),
    failRowAndWaiters: (...a: unknown[]) => cache.failRowAndWaiters(...a),
  },
}));
const mockIngestTerminal = jest.fn<(...args: unknown[]) => Promise<void>>();
jest.mock('../../../../src/services/ingest/ingestJobService', () => ({
  __esModule: true,
  ingestJobService: { onVideoTerminal: (...a: unknown[]) => mockIngestTerminal(...a) },
}));

import { staleVideoSweep } from '../../../../src/services/transcription/staleVideoSweep';

const NOW = new Date('2026-10-17T12:00:00Z');
const CUTOFF = new Date(NOW.getTime() - 180 * 60 * 1000);
type FindOpts = { where: Record<string | symbol, unknown>; limit?: number };

/** First findAll = stuck bucket, second = waiters, later = failed-row siblings. */
function buckets(stuck: unknown[], waiters: unknown[], siblings: unknown[] = []) {
  mockFindAll.mockImplementation((opts: unknown) => {
    const where = (opts as FindOpts).where;
    if (where.processingStatus === 'processing') return Promise.resolve(stuck);
    if (where.transcriptCacheId) return Promise.resolve(siblings);
    return Promise.resolve(waiters);
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  staleVideoSweep.stop();
  delete process.env.STALE_VIDEO_TIMEOUT_MINUTES;
  delete process.env.STALE_SWEEP_BATCH;
  mockUpdate.mockResolvedValue([1]);
  mockCount.mockResolvedValue(0);
  cache.fanOut.mockResolvedValue(0);
  cache.failWaiter.mockResolvedValue(true);
  cache.failRowAndWaiters.mockResolvedValue(0);
  buckets([], []);
});
afterEach(() => { staleVideoSweep.stop(); jest.useRealTimers(); });

describe('bucket 1: stuck processing', () => {
  it('queries by last update (or updated_at when never updated) before the cutoff, capped by the batch', async () => {
    process.env.STALE_SWEEP_BATCH = '7';
    await staleVideoSweep.runOnce(NOW);
    const opts = mockFindAll.mock.calls[0][0] as FindOpts;
    expect(opts.where).toEqual({
      processingStatus: 'processing',
      [Op.or]: [{ processingLastUpdated: { [Op.lt]: CUTOFF } }, { processingLastUpdated: null, updatedAt: { [Op.lt]: CUTOFF } }],
    });
    expect(opts.limit).toBe(7);
    expect((mockFindAll.mock.calls[1][0] as FindOpts).limit).toBe(7);
  });

  it('fails each stuck video (guarded), refunds it and releases a stuck creator', async () => {
    buckets([{ id: 'v-1' }, { id: 'v-2' }], []);
    const counts = await staleVideoSweep.runOnce(NOW);
    expect(counts.stuckFailed).toBe(2);
    const message = 'Timed out after 180 minutes without a status update';
    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ processingStatus: 'failed', processingError: message }),
      { where: { id: 'v-1', processingStatus: 'processing' } });
    expect(mockIngestTerminal).toHaveBeenCalledWith('v-1', 'failed', message);
    expect(cache.onVideoTerminal).toHaveBeenCalledWith('v-2', 'failed', message);
  });

  it('a video that moved on meanwhile (guard matched nothing) is not refunded', async () => {
    buckets([{ id: 'v-1' }], []);
    mockUpdate.mockResolvedValue([0]);
    expect((await staleVideoSweep.runOnce(NOW)).stuckFailed).toBe(0);
    expect(mockIngestTerminal).not.toHaveBeenCalled();
  });

  it('honours STALE_VIDEO_TIMEOUT_MINUTES', async () => {
    process.env.STALE_VIDEO_TIMEOUT_MINUTES = '360';
    await staleVideoSweep.runOnce(NOW);
    const where = (mockFindAll.mock.calls[0][0] as FindOpts).where;
    const ors = where[Op.or as unknown as string] as Array<{ processingLastUpdated: Record<symbol, Date> }>;
    expect(ors[0].processingLastUpdated[Op.lt]).toEqual(new Date(NOW.getTime() - 360 * 60 * 1000));
  });
});

describe('bucket 2: orphaned waiters', () => {
  it('queries pending waiting_cache videos', async () => {
    await staleVideoSweep.runOnce(NOW);
    expect((mockFindAll.mock.calls[1][0] as FindOpts).where).toEqual({ processingStatus: 'pending', processingStage: 'waiting_cache' });
  });

  it('a completed row (missed fan-out) is released once per row', async () => {
    buckets([], [{ id: 'w-1', transcriptCacheId: 'c-1' }, { id: 'w-2', transcriptCacheId: 'c-1' }]);
    mockRowFindByPk.mockResolvedValue({ id: 'c-1', status: 'completed', updatedAt: NOW });
    cache.fanOut.mockResolvedValue(2);
    expect((await staleVideoSweep.runOnce(NOW)).waitersReleased).toBe(2);
    expect(cache.fanOut).toHaveBeenCalledTimes(1);
  });

  it('a failed row fails and refunds its waiters', async () => {
    buckets([], [{ id: 'w-1', transcriptCacheId: 'c-1' }], [{ id: 'w-1' }, { id: 'w-2' }]);
    mockRowFindByPk.mockResolvedValue({ id: 'c-1', status: 'failed', error: 'boom', updatedAt: NOW });
    expect((await staleVideoSweep.runOnce(NOW)).waitersFailed).toBe(2);
    expect(cache.failWaiter).toHaveBeenCalledWith('w-2', 'Shared transcription failed: boom');
  });

  it('a missing row (or none) fails the waiter', async () => {
    buckets([], [{ id: 'w-1', transcriptCacheId: 'gone' }, { id: 'w-2', transcriptCacheId: null }]);
    mockRowFindByPk.mockResolvedValue(null);
    expect((await staleVideoSweep.runOnce(NOW)).waitersFailed).toBe(2);
  });

  it('an abandoned processing row (old, no processing creator) is failed with its waiters', async () => {
    buckets([], [{ id: 'w-1', transcriptCacheId: 'c-1' }]);
    mockRowFindByPk.mockResolvedValue({ id: 'c-1', status: 'processing', updatedAt: new Date(CUTOFF.getTime() - 1) });
    cache.failRowAndWaiters.mockResolvedValue(1);
    const counts = await staleVideoSweep.runOnce(NOW);
    expect(mockCount).toHaveBeenCalledWith({ where: { transcriptCacheId: 'c-1', processingStatus: 'processing' } });
    expect(counts).toMatchObject({ rowsAbandoned: 1, waitersFailed: 1 });
  });

  it('a processing row with a live creator, or a recent row, is left alone', async () => {
    buckets([], [{ id: 'w-1', transcriptCacheId: 'c-1' }]);
    mockRowFindByPk.mockResolvedValue({ id: 'c-1', status: 'processing', updatedAt: new Date(CUTOFF.getTime() - 1) });
    mockCount.mockResolvedValue(1);
    await staleVideoSweep.runOnce(NOW);
    mockRowFindByPk.mockResolvedValue({ id: 'c-1', status: 'processing', updatedAt: NOW });
    await staleVideoSweep.runOnce(NOW);
    expect(cache.failRowAndWaiters).not.toHaveBeenCalled();
    expect(cache.failWaiter).not.toHaveBeenCalled();
  });
});

describe('scheduling', () => {
  it('start() is a no-op under NODE_ENV=test', () => {
    jest.useFakeTimers();
    staleVideoSweep.start();
    jest.advanceTimersByTime(60 * 60 * 1000);
    expect(mockFindAll).not.toHaveBeenCalled();
  });

  it('outside test: one timer however often start() is called; stop() clears it', async () => {
    jest.useFakeTimers();
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      staleVideoSweep.start();
      staleVideoSweep.start();
      await jest.advanceTimersByTimeAsync(10 * 60 * 1000);
      expect(mockFindAll).toHaveBeenCalledTimes(2);  // one run = stuck + waiters queries
      staleVideoSweep.stop();
      await jest.advanceTimersByTimeAsync(60 * 60 * 1000);
      expect(mockFindAll).toHaveBeenCalledTimes(2);
    } finally {
      process.env.NODE_ENV = env;
    }
  });

  it('logs counts at info only when there was work', async () => {
    await staleVideoSweep.runOnce(NOW);
    expect(mockInfo).not.toHaveBeenCalledWith('Stale video sweep', expect.anything());
    buckets([{ id: 'v-1' }], []);
    await staleVideoSweep.runOnce(NOW);
    expect(mockInfo).toHaveBeenCalledWith('Stale video sweep', expect.objectContaining({ stuckFailed: 1 }));
  });
});
