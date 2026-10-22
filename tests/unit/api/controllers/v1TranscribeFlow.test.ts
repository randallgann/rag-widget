import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { Request, Response, NextFunction } from 'express';
import { UniqueConstraintError } from 'sequelize';

/**
 * POST /v1/transcribe with the REAL controller and the REAL ingestJobService.accept
 * (T1-P3 rework). Only the boundaries are faked: an in-memory store for the models, the
 * wallet, the budget check, the YouTube resolver and the pipeline publish.
 *
 *   - a failure AFTER accept committed (final job read, status write) must never delete
 *     the charged collection; the committed job is returned
 *   - a genuine pre-commit rejection (402) still removes the empty collection and keeps
 *     the problem's quote extensions
 *   - an Idempotency-Key replay (Redis down / cache miss) and a same-key race loser both
 *     answer with the ORIGINAL job and ITS collection, with one debit and one publish,
 *     and leave no extra channel, registry row or allowlist entry
 */

type R = Record<string, unknown>;
const store = { channels: new Map<string, R>(), kcs: new Map<string, R>(), allowlist: [] as R[], jobs: new Map<string, R>(), videos: new Map<string, R>() };
let seq = 0;
const nextId = (p: string) => `${p}-${++seq}`;
const matches = (row: R, where: R) => Object.entries(where).every(([k, v]) => row[k] === v);

const tx = { commit: jest.fn(() => Promise.resolve()), rollback: jest.fn(() => Promise.resolve()), LOCK: { UPDATE: 'UPDATE' } };
jest.mock('../../../../src/config/db', () => ({
  __esModule: true,
  default: { transaction: (cb?: (t: unknown) => unknown) => Promise.resolve(cb ? cb(tx) : tx) },
}));

const withUpdate = (row: R) => {
  row.update = (patch: R) => { Object.assign(row, patch); return Promise.resolve(row); };
  return row;
};
jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: {
    create: (data: unknown) => {
      const row = withUpdate({ id: nextId('col'), createdAt: new Date(), lastVideoRefresh: null, folderId: null, ...(data as R) });
      store.channels.set(row.id as string, row);
      return Promise.resolve(row);
    },
    findOne: (opts: unknown) => Promise.resolve(store.channels.get((opts as { where: { id: string } }).where.id) ?? null),
    destroy: (opts: unknown) => {
      const id = (opts as { where: { id: string } }).where.id;
      store.channels.delete(id);
      // ON DELETE CASCADE, as in the real schema
      store.allowlist = store.allowlist.filter(a => a.channelId !== id);
      [...store.jobs.values()].filter(j => j.channelId === id).forEach(j => store.jobs.delete(j.id as string));
      [...store.videos.values()].filter(v => v.channelId === id).forEach(v => store.videos.delete(v.id as string));
      return Promise.resolve(1);
    },
  },
}));
jest.mock('../../../../src/db/models/KnowledgeContext', () => ({
  __esModule: true,
  default: {
    bulkCreate: (rows: unknown) => {
      for (const r of rows as R[]) store.kcs.set(`kc-${r.contextId}`, { id: `kc-${r.contextId}`, ...r });
      return Promise.resolve(rows);
    },
    findOne: (opts: unknown) => Promise.resolve(store.kcs.get(`kc-${(opts as { where: R }).where.contextId}`) ?? null),
    destroy: (opts: unknown) => { store.kcs.delete((opts as { where: { id: string } }).where.id); return Promise.resolve(1); },
  },
}));
jest.mock('../../../../src/db/models/ApiKeyChannel', () => ({
  __esModule: true,
  default: { create: (row: unknown) => { store.allowlist.push(row as R); return Promise.resolve(row); } },
}));

let failFinalJobRead = false;
let failStatusWrite = false;
let raceWinner: R | null = null;
jest.mock('../../../../src/db/models/IngestJob', () => ({
  __esModule: true,
  default: {
    findOne: (opts: unknown) => Promise.resolve([...store.jobs.values()].find(j => matches(j, (opts as { where: R }).where)) ?? null),
    create: (data: unknown) => {
      if (raceWinner) {
        // A concurrent request with the same key commits first; ours hits the partial UNIQUE index.
        store.jobs.set(raceWinner.id as string, raceWinner);
        raceWinner = null;
        return Promise.reject(new UniqueConstraintError({ errors: [] } as never));
      }
      const row = { id: nextId('job'), createdAt: new Date(), updatedAt: new Date(), videosCompleted: 0, videosFailed: 0, creditedUsdMicros: 0, ...(data as R) };
      store.jobs.set(row.id, row);
      return Promise.resolve(row);
    },
    update: (patch: unknown, opts: unknown) => {
      if (failStatusWrite) return Promise.reject(new Error('DB connection dropped on status write'));
      const where = (opts as { where: R }).where;
      [...store.jobs.values()].filter(j => matches(j, where)).forEach(j => Object.assign(j, patch));
      return Promise.resolve([1]);
    },
    findByPk: (id: unknown) => failFinalJobRead
      ? Promise.reject(new Error('DB connection dropped on final post-commit job read'))
      : Promise.resolve(store.jobs.get(id as string) ?? null),
    count: (opts: unknown) => Promise.resolve([...store.jobs.values()].filter(j => matches(j, (opts as { where: R }).where)).length),
  },
}));
jest.mock('../../../../src/db/models/Video', () => ({
  __esModule: true,
  default: {
    findAll: () => Promise.resolve([]),
    bulkCreate: (rows: unknown) => Promise.resolve((rows as R[]).map(r => {
      const row = { id: nextId('vid'), ...r };
      store.videos.set(row.id, row);
      return row;
    })),
    update: () => Promise.resolve([1]),
    count: (opts: unknown) => Promise.resolve([...store.videos.values()].filter(v => matches(v, (opts as { where: R }).where)).length),
  },
}));
jest.mock('../../../../src/db/models/Folder', () => ({ __esModule: true, default: { findByPk: jest.fn() } }));
jest.mock('../../../../src/db/models/Widget', () => ({ __esModule: true, default: {} }));

const mockDebit = jest.fn(() => Promise.resolve({ usdMicros: 100_000, alreadyDebited: false }));
jest.mock('../../../../src/services/billing/tokenTrackingService', () => {
  class InsufficientBalanceError extends Error {}
  return {
    __esModule: true,
    InsufficientBalanceError,
    tokenTrackingService: {
      debitUsd: (...a: unknown[]) => mockDebit(...(a as [])),
      refundIngest: () => Promise.resolve(null),
      broadcastBalanceUpdate: () => Promise.resolve(),
    },
  };
});
const mockBudget = jest.fn((): Promise<R> => Promise.resolve({ allowed: true }));
jest.mock('../../../../src/services/programmaticApiKey/costGovernance', () => ({
  __esModule: true,
  checkIngestBudget: (...a: unknown[]) => mockBudget(...(a as [])),
  recordSpendInRedis: () => Promise.resolve(),
  // Issue #34: the real 402 mapping (Insufficient balance / Spend cap exceeded).
  budgetDenialProblem: (r: { reason?: string; detail?: string; requiredUsdMicros?: number | null; balanceUsdMicros?: number }, ext?: Record<string, unknown>) => {
    const { problems } = jest.requireActual('../../../../src/api/middlewares/problemDetails') as typeof import('../../../../src/api/middlewares/problemDetails');
    return r.reason === 'key_budget_exhausted'
      ? problems.spendCapExceeded(r.detail || 'cap', ext)
      : problems.insufficientBalance({ requiredUsdMicros: r.requiredUsdMicros ?? null, balanceUsdMicros: r.balanceUsdMicros ?? 0 }, ext);
  },
}));
const mockPublish = jest.fn(() => Promise.resolve(1));
jest.mock('../../../../src/services/processing/videoProcessor', () => ({
  __esModule: true,
  videoProcessorService: { queueVideosForProcessing: (...a: unknown[]) => mockPublish(...(a as [])) },
}));
jest.mock('../../../../src/services/youtube/urlResolver', () => {
  const actual = jest.requireActual('../../../../src/services/youtube/urlResolver') as R;
  return {
    __esModule: true,
    ...actual,
    resolveVideos: () => Promise.resolve({
      videos: [{ videoId: 'aaaaaaaaaaa', title: 'A', durationSeconds: 60, publishedAt: '2026-01-01T00:00:00Z', sourceChannelId: 'UCx', sourceChannelTitle: 'X' }],
      rejected: [],
    }),
  };
});
jest.mock('../../../../src/config/redis', () => ({ __esModule: true, getRedisClient: () => null })); // Redis down
jest.mock('../../../../src/config/environment', () => ({ __esModule: true, config: { youtube: { apiKey: 'k' } } }));
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../../../src/services/programmaticApiKey/programmaticApiKeyService', () => ({
  __esModule: true,
  programmaticApiKeyService: { recordUsage: () => Promise.resolve() },
}));
jest.mock('../../../../src/services/v1/v1IngestionService', () => ({ __esModule: true, v1IngestionService: {} }));
jest.mock('../../../../src/services/v1/v1QueryService', () => ({ __esModule: true, v1QueryService: {} }));

// T3: collections mint their first collection token in the creation transaction.
const mockMintToken = jest.fn();
jest.mock('../../../../src/services/x402/collectionTokenService', () => ({
  __esModule: true,
  collectionTokenService: { mint: (...a: unknown[]) => mockMintToken(...a) },
}));

import { transcribe } from '../../../../src/api/controllers/v1/v1CollectionController';
import { ProblemError } from '../../../../src/api/middlewares/problemDetails';
import type { ProgrammaticPrincipal } from '../../../../src/types/programmaticApi';

const principal = (): ProgrammaticPrincipal => ({
  keyId: 'key-1', publicKeyId: 'pub', ownerUserId: 'user-1', scopes: ['query', 'read', 'write'],
  allChannels: false, allowedChannelIds: [], rateLimitPerMinute: 60, budgetUsdMicrosPeriod: null,
});

async function post(headers: Record<string, string> = {}, p: ProgrammaticPrincipal = principal()) {
  const req = {
    body: { url: 'https://youtu.be/aaaaaaaaaaa' }, params: {}, query: {}, ip: '1.2.3.4', principal: p,
    header: (name: string) => headers[name],
  } as unknown as Request;
  const out: { status: number; body?: R; error?: unknown } = { status: 200 };
  const res = {
    status: (s: number) => { out.status = s; return res; },
    json: (b: R) => { out.body = b; return res; },
  } as unknown as Response;
  await transcribe(req, res, ((err: unknown) => { out.error = err; }) as NextFunction);
  return out;
}

beforeEach(() => {
  mockMintToken.mockImplementation(async () => ({ token: 'ct_test-token', id: 'tok-1' }));
  jest.clearAllMocks();
  store.channels.clear(); store.kcs.clear(); store.allowlist = []; store.jobs.clear(); store.videos.clear();
  seq = 0;
  failFinalJobRead = false;
  failStatusWrite = false;
  raceWinner = null;
});

describe('transcribe: committed work is never deleted', () => {
  it('final job read fails after a successful publish: 202 with the committed job, collection kept', async () => {
    failFinalJobRead = true;

    const out = await post();

    expect(out.error).toBeUndefined();
    expect(out.status).toBe(202);
    const [collectionId] = [...store.channels.keys()];
    expect(out.body).toMatchObject({ collection_id: collectionId, job_id: [...store.jobs.keys()][0] });
    expect(store.channels.size).toBe(1);
    expect(store.jobs.size).toBe(1);
    expect(store.videos.size).toBe(1);
    expect(mockDebit).toHaveBeenCalledTimes(1);
    expect(mockPublish).toHaveBeenCalledTimes(1);
  });

  it('status write fails after commit: the videos are STILL published and the collection kept', async () => {
    failStatusWrite = true;

    const out = await post();

    expect(out.status).toBe(202);
    expect(mockPublish).toHaveBeenCalledTimes(1);
    expect(store.channels.size).toBe(1);
    expect(store.jobs.size).toBe(1);
  });

  it('a genuine pre-commit 402 removes the empty collection and keeps the quote extensions', async () => {
    mockBudget.mockImplementationOnce(() => Promise.resolve({ allowed: false, reason: 'wallet_exhausted', requiredUsdMicros: 10_000, balanceUsdMicros: 0 }));

    const out = await post();

    expect(out.error).toBeInstanceOf(ProblemError);
    expect(out.error).toMatchObject({
      status: 402, title: 'Insufficient balance', detail: 'This costs $0.01; your balance is $0.00.',
      extensions: { quote_id: null, price_usd: '0.01', price_usd_micros: 10_000, billed_minutes: 1, balance_usd: '0.00' },
    });
    expect(store.channels.size).toBe(0);
    expect(store.kcs.size).toBe(0);
    expect(store.allowlist).toHaveLength(0);
    expect(mockDebit).not.toHaveBeenCalled();
  });
});

describe('transcribe: idempotent replays return the original job and collection', () => {
  it('replay with Redis down (no cached response): same job and collection, one debit, one publish, nothing extra', async () => {
    const first = await post({ 'Idempotency-Key': 'k1' });
    const second = await post({ 'Idempotency-Key': 'k1' });

    expect(second.status).toBe(202);
    expect(second.body).toMatchObject({ job_id: first.body?.job_id, collection_id: first.body?.collection_id });
    expect(store.channels.size).toBe(1);
    expect(store.kcs.size).toBe(1);
    expect(store.allowlist).toHaveLength(1);
    expect(mockDebit).toHaveBeenCalledTimes(1);
    expect(mockPublish).toHaveBeenCalledTimes(1);
  });

  it("same-key race loser: answers with the winner's job and collection and leaves no empty collection behind", async () => {
    store.channels.set('col-winner', withUpdate({ id: 'col-winner', userId: 'user-1', kind: 'collection' }));
    raceWinner = {
      id: 'job-winner', userId: 'user-1', channelId: 'col-winner', idempotencyKey: 'k1', status: 'processing',
      quality: 'standard', language: null, videosRequested: 1, videosAccepted: 1, videosRejected: 0, videosCompleted: 0,
      videosFailed: 0, billedMinutes: 1, priceUsdMicros: 100_000, creditedUsdMicros: 0, rejected: [], error: null,
      createdAt: new Date(), updatedAt: new Date(), completedAt: null,
    };
    const p = principal();

    const out = await post({ 'Idempotency-Key': 'k1' }, p);

    expect(out.status).toBe(202);
    expect(out.body).toMatchObject({ job_id: 'job-winner', collection_id: 'col-winner' });
    expect([...store.channels.keys()]).toEqual(['col-winner']); // ours was removed, the winner's untouched
    expect(store.kcs.size).toBe(0);
    expect(store.allowlist).toHaveLength(0);
    expect(store.jobs.get('job-winner')).toMatchObject({ channelId: 'col-winner' });
    expect(p.allowedChannelIds).toEqual([]);
    expect(mockDebit).not.toHaveBeenCalled();
    expect(mockPublish).not.toHaveBeenCalled();
  });
});
