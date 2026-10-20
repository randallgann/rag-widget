import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { Op } from 'sequelize';

/** T2-P3 stale sweep: both buckets, guards, batch cap, singleton timer, test-env no-op.
 *  Issue #8: the 30-minute import sub-bucket (1a) and the advisory lock. */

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

// The sweep's lock transaction: the callback runs with a fake transaction, and the lock
// query answers mockLocked (true unless a test says another instance holds the lock).
const mockLocked = jest.fn<() => boolean>();
const mockQuery = jest.fn<(...args: unknown[]) => Promise<unknown[]>>();
const mockTransaction = jest.fn<(cb: (t: unknown) => Promise<unknown>) => Promise<unknown>>();
jest.mock('../../../../src/config/db', () => ({
  __esModule: true,
  default: {
    transaction: (cb: (t: unknown) => Promise<unknown>) => mockTransaction(cb),
    query: (...a: unknown[]) => mockQuery(...a),
  },
}));

import { staleVideoSweep, SWEEP_LOCK_KEY } from '../../../../src/services/transcription/staleVideoSweep';

const NOW = new Date('2026-10-17T12:00:00Z');
const CUTOFF = new Date(NOW.getTime() - 180 * 60 * 1000);
const IMPORT_CUTOFF = new Date(NOW.getTime() - 30 * 60 * 1000);
const IMPORT_STAGES = ['transcription_completed', 'memory_import', 'generating_embeddings'];
type FindOpts = { where: Record<string | symbol, unknown>; limit?: number };

/** findAll calls: 1a (import stages), 1b (any stage), waiters, then failed-row siblings. */
function buckets(stuck: unknown[], waiters: unknown[], siblings: unknown[] = [], importStuck: unknown[] = []) {
  mockFindAll.mockImplementation((opts: unknown) => {
    const where = (opts as FindOpts).where;
    if (where.processingStatus === 'processing' && Op.and in where) return Promise.resolve(importStuck);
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
  delete process.env.STALE_IMPORT_TIMEOUT_MINUTES;
  mockLocked.mockReturnValue(true);
  mockQuery.mockImplementation(() => Promise.resolve([{ locked: mockLocked() }]));
  mockTransaction.mockImplementation((cb) => cb({ id: 'tx' }));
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
    const opts = mockFindAll.mock.calls[1][0] as FindOpts;
    expect(opts.where).toEqual({
      processingStatus: 'processing',
      [Op.or]: [{ processingLastUpdated: { [Op.lt]: CUTOFF } }, { processingLastUpdated: null, updatedAt: { [Op.lt]: CUTOFF } }],
    });
    expect(opts.limit).toBe(7);
    expect((mockFindAll.mock.calls[0][0] as FindOpts).limit).toBe(7);
    expect((mockFindAll.mock.calls[2][0] as FindOpts).limit).toBe(7);
  });

  it('fails each stuck video (guarded), refunds it and releases a stuck creator', async () => {
    buckets([{ id: 'v-1' }, { id: 'v-2' }], []);
    const counts = await staleVideoSweep.runOnce(NOW);
    expect(counts.stuckFailed).toBe(2);
    const message = 'Timed out after 180 minutes without a status update';
    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ processingStatus: 'failed', processingError: message }),
      { where: {
        id: 'v-1',
        processingStatus: 'processing',
        [Op.or]: [{ processingLastUpdated: { [Op.lt]: CUTOFF } }, { processingLastUpdated: null, updatedAt: { [Op.lt]: CUTOFF } }],
      } });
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
    const where = (mockFindAll.mock.calls[1][0] as FindOpts).where;
    const ors = where[Op.or as unknown as string] as Array<{ processingLastUpdated: Record<symbol, Date> }>;
    expect(ors[0].processingLastUpdated[Op.lt]).toEqual(new Date(NOW.getTime() - 360 * 60 * 1000));
  });
});

describe('bucket 2: orphaned waiters', () => {
  it('queries pending waiting_cache videos', async () => {
    await staleVideoSweep.runOnce(NOW);
    expect((mockFindAll.mock.calls[2][0] as FindOpts).where).toEqual({ processingStatus: 'pending', processingStage: 'waiting_cache' });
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
      expect(mockFindAll).toHaveBeenCalledTimes(3);  // one run = 1a + 1b + waiters queries
      staleVideoSweep.stop();
      await jest.advanceTimersByTimeAsync(60 * 60 * 1000);
      expect(mockFindAll).toHaveBeenCalledTimes(3);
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

describe('bucket 1a: transcribed, not imported (issue #8)', () => {
  const importMessage = 'Transcribed but not imported within 30 minutes';
  const importWhere = (cutoff: Date) => ({
    processingStatus: 'processing',
    [Op.and]: [{
      [Op.or]: [
        { processingStage: { [Op.in]: IMPORT_STAGES } },
        { processingStage: 'captions', processingProgress: { [Op.gte]: 90 } },
      ],
    }],
    [Op.or]: [{ processingLastUpdated: { [Op.lt]: cutoff } }, { processingLastUpdated: null, updatedAt: { [Op.lt]: cutoff } }],
  });

  it('queries the three import stages and finished captions with no update for 30 minutes, before the 180-minute bucket', async () => {
    await staleVideoSweep.runOnce(NOW);
    expect((mockFindAll.mock.calls[0][0] as FindOpts).where).toEqual(importWhere(IMPORT_CUTOFF));
    expect(Op.and in (mockFindAll.mock.calls[1][0] as FindOpts).where).toBe(false);
  });

  it('a transcription_completed row silent for 31 minutes is failed (guarded), refunded once, counted as importStale', async () => {
    buckets([], [], [], [{ id: 'v-imp' }]);
    const counts = await staleVideoSweep.runOnce(NOW);
    expect(counts).toEqual(expect.objectContaining({ importStale: 1, stuckFailed: 0 }));
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ processingStatus: 'failed', processingError: importMessage }),
      { where: { ...importWhere(IMPORT_CUTOFF), id: 'v-imp' } });
    expect(mockIngestTerminal).toHaveBeenCalledTimes(1);
    expect(mockIngestTerminal).toHaveBeenCalledWith('v-imp', 'failed', importMessage);
    expect(cache.onVideoTerminal).toHaveBeenCalledWith('v-imp', 'failed', importMessage);
    expect(mockInfo).toHaveBeenCalledWith('Stale video sweep', expect.objectContaining({ importStale: 1 }));
  });

  // The predicates against real rows: what each query would select at NOW. A small evaluator
  // for the operators the sweep uses (eq, in, gte, lt, and, or).
  type Row = Record<string, unknown>;
  const matches = (where: Record<string | symbol, unknown>, row: Row): boolean => {
    const ands = (where as Record<symbol, unknown>)[Op.and] as Array<Record<string | symbol, unknown>> | undefined;
    const ors = (where as Record<symbol, unknown>)[Op.or] as Array<Record<string | symbol, unknown>> | undefined;
    if (ands && !ands.every((w) => matches(w, row))) return false;
    if (ors && !ors.some((w) => matches(w, row))) return false;
    return Object.entries(where).every(([k, cond]) => {
      const value = row[k];
      if (cond !== null && typeof cond === 'object') {
        const ops = cond as Record<symbol, unknown>;
        if (Op.in in ops) return (ops[Op.in] as unknown[]).includes(value);
        if (Op.gte in ops) return (value as number) >= (ops[Op.gte] as number);
        if (Op.lt in ops) return value instanceof Date && value < (ops[Op.lt] as Date);
        throw new Error(`unsupported operator for ${k}`);
      }
      return value === cond;
    });
  };
  const ago = (min: number) => new Date(NOW.getTime() - min * 60 * 1000);

  it.each([
    ['transcription_completed 90%, 31 min', 'transcription_completed', 90, 31, true, false],
    ['memory_import 90%, 31 min', 'memory_import', 90, 31, true, false],
    ['generating_embeddings 95%, 31 min', 'generating_embeddings', 95, 31, true, false],
    ['captions 90% (uploaded), 31 min', 'captions', 90, 31, true, false],
    ['captions 50% (fetching), 40 min: left to 1b', 'captions', 50, 40, false, false],
    ['captions 50% (fetching), 181 min', 'captions', 50, 181, false, true],
    ['transcription_completed 90%, 20 min (inside the window)', 'transcription_completed', 90, 20, false, false],
    ['transcription 60%, 40 min (still transcribing)', 'transcription', 60, 40, false, false],
    ['cache_import 0%, 40 min (queued; left to 1b)', 'cache_import', 0, 40, false, false],
    ['transcription 60%, 181 min (dead worker)', 'transcription', 60, 181, false, true],
  ])('%s: 1a %s, 1b %s', async (_name, stage, progress, min, in1a, in1b) => {
    await staleVideoSweep.runOnce(NOW);
    const row = { processingStatus: 'processing', processingStage: stage, processingProgress: progress, processingLastUpdated: ago(min) };
    expect(matches((mockFindAll.mock.calls[0][0] as FindOpts).where, row)).toBe(in1a);
    expect(matches((mockFindAll.mock.calls[1][0] as FindOpts).where, row)).toBe(in1b);
  });

  it('a row silent past both windows is failed once, by 1a', async () => {
    buckets([{ id: 'v-old' }], [], [], [{ id: 'v-old' }]);
    mockUpdate.mockResolvedValueOnce([1]).mockResolvedValue([0]);  // 1b's guard then matches nothing
    const counts = await staleVideoSweep.runOnce(NOW);
    expect(counts).toEqual(expect.objectContaining({ importStale: 1, stuckFailed: 0 }));
    expect(mockIngestTerminal).toHaveBeenCalledTimes(1);
  });

  it('honours STALE_IMPORT_TIMEOUT_MINUTES', async () => {
    process.env.STALE_IMPORT_TIMEOUT_MINUTES = '45';
    buckets([], [], [], [{ id: 'v-imp' }]);
    await staleVideoSweep.runOnce(NOW);
    expect((mockFindAll.mock.calls[0][0] as FindOpts).where).toEqual(importWhere(new Date(NOW.getTime() - 45 * 60 * 1000)));
    expect(mockIngestTerminal).toHaveBeenCalledWith('v-imp', 'failed', 'Transcribed but not imported within 45 minutes');
  });
});

describe('one run across replicas: the advisory lock (issue #8 D2)', () => {
  it('takes the transaction-scoped lock with the fixed key before any query', async () => {
    await staleVideoSweep.runOnce(NOW);
    expect(mockTransaction).toHaveBeenCalledTimes(1);
    expect(mockQuery).toHaveBeenCalledWith('SELECT pg_try_advisory_xact_lock(:key) AS locked',
      expect.objectContaining({ replacements: { key: SWEEP_LOCK_KEY }, transaction: { id: 'tx' } }));
    expect(SWEEP_LOCK_KEY).toBe(7210019);
    expect(mockQuery.mock.invocationCallOrder[0]).toBeLessThan(mockFindAll.mock.invocationCallOrder[0]);
  });

  it('two sweeps concurrently: the one that cannot take the lock does nothing and reports zero', async () => {
    buckets([{ id: 'v-1' }], [{ id: 'w-1', transcriptCacheId: null }], [], [{ id: 'v-imp' }]);
    mockLocked.mockReturnValue(false);
    const counts = await staleVideoSweep.runOnce(NOW);
    expect(counts).toEqual({ importStale: 0, stuckFailed: 0, waitersReleased: 0, waitersFailed: 0, rowsAbandoned: 0 });
    expect(mockFindAll).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockIngestTerminal).not.toHaveBeenCalled();
  });

  it('with the lock, the run proceeds as before', async () => {
    buckets([{ id: 'v-1' }], []);
    expect((await staleVideoSweep.runOnce(NOW)).stuckFailed).toBe(1);
  });

  it('a lock or transaction failure is logged and reports zero', async () => {
    mockTransaction.mockImplementation(() => Promise.reject(new Error('db down')));
    const counts = await staleVideoSweep.runOnce(NOW);
    expect(counts.stuckFailed + counts.importStale).toBe(0);
    expect(mockFindAll).not.toHaveBeenCalled();
  });
});
