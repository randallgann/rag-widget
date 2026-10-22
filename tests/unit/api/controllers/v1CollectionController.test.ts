import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { Request, Response, NextFunction } from 'express';

/**
 * T1-P3 /v1 collections façade. Controllers are called directly with fake req/res; the
 * models and the P2 services are mocked; the REAL authorization helper and REAL
 * knowledge-context resolver run, so naming and ownership rules are not stubbed away.
 */

type Row = Record<string, unknown> & { id: string; userId: string; kind: string };
const channels = new Map<string, Row>();
const kcRows: Array<Record<string, unknown>> = [];

const makeChannel = (o: Partial<Row> & { id: string }): Row => {
  const row: Row = {
    userId: 'user-1', kind: 'collection', name: o.id, status: 'active', kernelStatus: 'pending',
    qdrantCollectionStatus: 'pending', createdAt: new Date('2026-10-01T00:00:00Z'), lastVideoRefresh: null,
    folderId: null, knowledgeContextId: null, ...o,
  };
  row.update = (patch: Record<string, unknown>) => { Object.assign(row, patch); return Promise.resolve(row); };
  return row;
};

const mockChannelCreate = jest.fn((data: unknown) => {
  const row = makeChannel({ id: 'col-new', ...(data as Record<string, unknown>) } as Row);
  channels.set(row.id, row);
  return Promise.resolve(row);
});
const mockChannelDestroy = jest.fn((opts: unknown) => {
  channels.delete((opts as { where: { id: string } }).where.id);
  return Promise.resolve(1);
});
const mockChannelFindAll = jest.fn((opts: unknown) => {
  const where = (opts as { where: Record<string, unknown> }).where;
  return Promise.resolve([...channels.values()].filter(c => c.userId === where.userId && c.kind === where.kind));
});
jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: {
    create: (...a: unknown[]) => mockChannelCreate(a[0]),
    findOne: (opts: unknown) => Promise.resolve(channels.get((opts as { where: { id: string } }).where.id) || null),
    findAll: (...a: unknown[]) => mockChannelFindAll(a[0]),
    destroy: (...a: unknown[]) => mockChannelDestroy(a[0]),
  },
}));
const mockKcDestroy = jest.fn(() => Promise.resolve(1));
jest.mock('../../../../src/db/models/KnowledgeContext', () => ({
  __esModule: true,
  default: {
    bulkCreate: (rows: unknown) => { kcRows.push(...(rows as Array<Record<string, unknown>>)); return Promise.resolve(rows); },
    findOne: () => Promise.resolve({ id: 'kc-1', ...kcRows[kcRows.length - 1] }),
    destroy: (...a: unknown[]) => mockKcDestroy(...(a as [])),
  },
}));
const mockApiKeyChannelCreate = jest.fn(() => Promise.resolve({}));
jest.mock('../../../../src/db/models/ApiKeyChannel', () => ({
  __esModule: true,
  default: { create: (...a: unknown[]) => mockApiKeyChannelCreate(...(a as [])) },
}));
const mockVideoCount = jest.fn((): Promise<number> => Promise.resolve(0));
const mockJobCount = jest.fn((): Promise<number> => Promise.resolve(0));
jest.mock('../../../../src/db/models/Video', () => ({
  __esModule: true,
  default: { findAll: () => Promise.resolve([]), count: (...a: unknown[]) => mockVideoCount(...(a as [])) },
}));
jest.mock('../../../../src/db/models/IngestJob', () => ({
  __esModule: true,
  default: { count: (...a: unknown[]) => mockJobCount(...(a as [])) },
}));
jest.mock('../../../../src/db/models/Folder', () => ({ __esModule: true, default: { findByPk: jest.fn() } }));
jest.mock('../../../../src/db/models/Widget', () => ({ __esModule: true, default: {} }));
const TX = { id: 'tx', LOCK: { UPDATE: 'UPDATE' } };
jest.mock('../../../../src/config/db', () => ({
  __esModule: true,
  default: { transaction: (cb: (t: unknown) => unknown) => Promise.resolve(cb(TX)) },
}));
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../../../src/services/programmaticApiKey/programmaticApiKeyService', () => ({
  __esModule: true,
  programmaticApiKeyService: { recordUsage: () => Promise.resolve() },
}));
jest.mock('../../../../src/services/v1/v1IngestionService', () => ({ __esModule: true, v1IngestionService: {} }));

const mockQuote = jest.fn();
const mockAccept = jest.fn();
const mockGetJob = jest.fn();
const mockFindByIdem = jest.fn((): Promise<unknown> => Promise.resolve(null));
const mockJobCredits = jest.fn((): Promise<unknown[]> => Promise.resolve([]));
jest.mock('../../../../src/services/ingest/ingestJobService', () => ({
  __esModule: true,
  ingestJobService: {
    quote: (...a: unknown[]) => mockQuote(...a),
    accept: (...a: unknown[]) => mockAccept(...a),
    getJob: (...a: unknown[]) => mockGetJob(...a),
    findByIdempotencyKey: (...a: unknown[]) => mockFindByIdem(...(a as [])),
    jobCredits: (...a: unknown[]) => mockJobCredits(...(a as [])),
  },
}));
const mockQuery = jest.fn();
jest.mock('../../../../src/services/v1/v1QueryService', () => ({
  __esModule: true,
  v1QueryService: { query: (...a: unknown[]) => mockQuery(...a) },
}));

// T3: collections mint their first collection token in the creation transaction.
const mockMintToken = jest.fn();
jest.mock('../../../../src/services/x402/collectionTokenService', () => ({
  __esModule: true,
  collectionTokenService: { mint: (...a: unknown[]) => mockMintToken(...a) },
}));

import {
  createCollection, listCollections, getCollection, postQuote, addSources, transcribe, getJob, queryCollection, sourceInput,
} from '../../../../src/api/controllers/v1/v1CollectionController';
import { authorizeChannelAccess } from '../../../../src/services/programmaticApiKey/authorization';
import { problems } from '../../../../src/api/middlewares/problemDetails';
import type { ProgrammaticPrincipal } from '../../../../src/types/programmaticApi';

const principal = (o: Partial<ProgrammaticPrincipal> = {}): ProgrammaticPrincipal => ({
  keyId: 'key-1', publicKeyId: 'pub', ownerUserId: 'user-1', scopes: ['query', 'read', 'write'],
  allChannels: true, allowedChannelIds: [], rateLimitPerMinute: 60, budgetUsdMicrosPeriod: null, ...o,
});

const JOB = {
  id: 'job-1', channelId: 'col-1', status: 'processing', quality: 'standard', language: null,
  videosRequested: 2, videosAccepted: 2, videosRejected: 0, videosCompleted: 0, videosFailed: 0,
  billedMinutes: 12, priceUsdMicros: '1200000', creditedUsdMicros: '0', rejected: [], error: null,
  createdAt: new Date('2026-10-16T00:00:00Z'), updatedAt: new Date('2026-10-16T00:00:00Z'), completedAt: null,
};

async function call(
  handler: (req: Request, res: Response, next: NextFunction) => unknown,
  o: { body?: unknown; params?: Record<string, string>; headers?: Record<string, string>; principal?: unknown; query?: unknown } = {}
) {
  const req = {
    body: o.body ?? {}, params: o.params ?? {}, query: o.query ?? {}, ip: '1.2.3.4',
    principal: o.principal ?? principal(),
    header: (name: string) => (o.headers ?? {})[name],
  } as unknown as Request;
  const out: { status: number; body?: unknown; error?: unknown } = { status: 200 };
  const res = {
    status: (s: number) => { out.status = s; return res; },
    json: (b: unknown) => { out.body = b; return res; },
  } as unknown as Response;
  await handler(req, res, ((err: unknown) => { out.error = err; }) as NextFunction);
  return out;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockMintToken.mockImplementation(async () => ({ token: 'ct_test-token', id: 'tok-1' }));
  channels.clear();
  kcRows.length = 0;
  channels.set('col-1', makeChannel({ id: 'col-1', kind: 'collection', name: 'My collection' }));
  channels.set('chan-1', makeChannel({ id: 'chan-1', kind: 'channel', name: 'Plain channel' }));
  channels.set('col-foreign', makeChannel({ id: 'col-foreign', userId: 'user-2' }));
  // A real job belongs to the collection it was accepted into.
  mockAccept.mockImplementation((_p: unknown, channel: unknown) => Promise.resolve({ ...JOB, channelId: (channel as { id: string }).id }));
});

describe('createCollection', () => {
  it("201 with kind 'collection', a registry row with origin 'collection', and a resolver-built name", async () => {
    const out = await call(createCollection, { body: { title: '  Talks  ' } });

    expect(out.status).toBe(201);
    expect(out.body).toMatchObject({ id: 'col-new', title: 'Talks', kind: 'collection', source_count: 0 });
    expect(mockChannelCreate).toHaveBeenCalledWith(expect.objectContaining({ kind: 'collection', userId: 'user-1' }));
    expect(kcRows).toEqual([expect.objectContaining({ userId: 'user-1', contextId: 'col-new', origin: 'collection' })]);
    const row = channels.get('col-new');
    expect(row?.qdrantCollectionName).toBe('cc-user-1-col-new-default'); // built by the resolver
    expect(row?.knowledgeContextId).toBe('kc-1');
    expect(mockApiKeyChannelCreate).not.toHaveBeenCalled(); // all-channels key
  });

  it('adds the collection to an allowlist-scoped key', async () => {
    const p = principal({ allChannels: false, allowedChannelIds: ['col-1'] });
    await call(createCollection, { body: { title: 'x' }, principal: p });
    expect(mockApiKeyChannelCreate).toHaveBeenCalledWith({ apiKeyId: 'key-1', channelId: 'col-new' }, { transaction: TX });
    expect(p.allowedChannelIds).toContain('col-new');
  });

  it('403 without write scope; 400 without a title', async () => {
    expect((await call(createCollection, { body: { title: 'x' }, principal: principal({ scopes: ['read'] }) })).error).toMatchObject({ status: 403 });
    expect((await call(createCollection, { body: {} })).error).toMatchObject({ status: 400 });
    expect(mockChannelCreate).not.toHaveBeenCalled();
  });
});

describe('list / get', () => {
  it('GET /v1/collections lists kind=collection only', async () => {
    const out = await call(listCollections);
    expect(mockChannelFindAll).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ kind: 'collection', userId: 'user-1' }) }));
    expect((out.body as { data: Array<{ id: string; kind: string }> }).data.map(c => [c.id, c.kind])).toEqual([['col-1', 'collection']]);
  });

  it('GET /v1/collections/{id} returns a collection and 404s a plain channel and a foreign one', async () => {
    expect((await call(getCollection, { params: { collectionId: 'col-1' } })).body).toMatchObject({ id: 'col-1', kind: 'collection' });
    expect((await call(getCollection, { params: { collectionId: 'chan-1' } })).error).toMatchObject({ status: 404 });
    expect((await call(getCollection, { params: { collectionId: 'col-foreign' } })).error).toMatchObject({ status: 404 });
  });

  it('an allChannels principal reaches a kind=collection channel through authorizeChannelAccess (no kind filter)', async () => {
    const channel = await authorizeChannelAccess(principal(), 'col-1', 'write');
    expect(channel.id).toBe('col-1');
    expect(channel.kind).toBe('collection');
  });
});

describe('postQuote', () => {
  it('passes the body through with no collection, and returns the quote unchanged', async () => {
    const quote = { quote_id: 'qt_x', price_usd: '1.20' };
    mockQuote.mockImplementation(() => Promise.resolve(quote));
    const body = { url: 'https://youtu.be/aaaaaaaaaaa', channel_urls: ['https://www.youtube.com/@x'], max_videos_per_channel: 3, quality: 'whisper' };

    const out = await call(postQuote, { body, principal: principal({ scopes: ['read'] }) });

    expect(out.body).toBe(quote);
    expect(mockQuote).toHaveBeenCalledWith(expect.objectContaining({ keyId: 'key-1' }), null, body);
  });

  it('with collection_id: authorizes write and quotes against that collection', async () => {
    mockQuote.mockImplementation(() => Promise.resolve({}));
    await call(postQuote, { body: { collection_id: 'col-1', url: 'https://youtu.be/aaaaaaaaaaa' } });
    expect((mockQuote.mock.calls[0] as unknown[])[1]).toMatchObject({ id: 'col-1' });

    const readOnly = await call(postQuote, { body: { collection_id: 'col-1' }, principal: principal({ scopes: ['read'] }) });
    expect(readOnly.error).toMatchObject({ status: 403 });
    expect((await call(postQuote, { body: { collection_id: 'chan-1' } })).error).toMatchObject({ status: 404 });
  });

  it('400 for a non-string field', async () => {
    expect((await call(postQuote, { body: { urls: 'not-an-array' } })).error).toMatchObject({ status: 400 });
    expect(mockQuote).not.toHaveBeenCalled();
  });
});

describe('addSources', () => {
  it('forwards the Idempotency-Key and maps the job (202)', async () => {
    const out = await call(addSources, {
      params: { collectionId: 'col-1' }, headers: { 'Idempotency-Key': 'idem-9' },
      body: { quote_id: 'qt_x', language: 'en' },
    });

    expect(mockAccept).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: 'col-1' }), { quote_id: 'qt_x', language: 'en' }, 'idem-9');
    expect(out.status).toBe(202);
    expect(out.body).toEqual({
      job_id: 'job-1', collection_id: 'col-1', status: 'processing', quality: 'standard', language: null,
      videos: { requested: 2, accepted: 2, rejected: 0, completed: 0, failed: 0 },
      billed_minutes: 12, price_usd: '1.20', price_usd_micros: 1_200_000, credited_usd: '0.00', credited_usd_micros: 0,
      credits: [], // issue #25: a fresh 202 carries an empty credits list
      rejected: [], error: null, created_at: '2026-10-16T00:00:00.000Z', updated_at: '2026-10-16T00:00:00.000Z', completed_at: null,
    });
  });

  it('lets the service 402 (with quote extensions) propagate untouched', async () => {
    const problem = problems.insufficientBalance({ requiredUsdMicros: 1_200_000, balanceUsdMicros: 0 }, { quote_id: 'qt_x', price_usd_micros: 1_200_000, billed_minutes: 12 });
    mockAccept.mockImplementation(() => Promise.reject(problem));
    const out = await call(addSources, { params: { collectionId: 'col-1' }, body: { quote_id: 'qt_x' } });
    expect(out.error).toBe(problem);
  });

  it('404 for a plain channel, without calling the service', async () => {
    expect((await call(addSources, { params: { collectionId: 'chan-1' }, body: { url: 'x' } })).error).toMatchObject({ status: 404 });
    expect(mockAccept).not.toHaveBeenCalled();
  });
});

describe('transcribe', () => {
  // T3 inverts the T1 assertion here: the 202 now carries the collection token (once).
  it('creates a collection then accepts into it; 202 with collection_id and its collection_token', async () => {
    const out = await call(transcribe, { body: { url: 'https://youtu.be/aaaaaaaaaaa' }, headers: { 'Idempotency-Key': 'k1' } });

    expect(out.status).toBe(202);
    expect(out.body).toMatchObject({ collection_id: 'col-new', job_id: 'job-1' });
    expect(out.body).toHaveProperty('collection_token', 'ct_test-token');
    expect(mockMintToken).toHaveBeenCalledWith('col-new', TX);
    expect(channels.get('col-new')?.name).toMatch(/^Transcription \d{4}-\d{2}-\d{2}T/);
    expect(mockAccept).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: 'col-new' }), { url: 'https://youtu.be/aaaaaaaaaaa' }, 'k1');
  });

  it('deletes the empty collection (and its registry row) when accept throws, then rethrows', async () => {
    const problem = problems.insufficientBalance({ requiredUsdMicros: null, balanceUsdMicros: 0 }, { quote_id: null });
    mockAccept.mockImplementation(() => Promise.reject(problem));

    const out = await call(transcribe, { body: { title: 'Doomed', url: 'https://youtu.be/aaaaaaaaaaa' } });

    expect(out.error).toBe(problem);
    expect(out.error).toMatchObject({ status: 402, extensions: { quote_id: null } });
    expect(channels.has('col-new')).toBe(false);
    expect(mockChannelDestroy).toHaveBeenCalledWith({ where: { id: 'col-new' }, transaction: TX });
    expect(mockKcDestroy).toHaveBeenCalledWith({ where: { id: 'kc-1' }, transaction: TX });
  });

  it('keeps the new collection when accept threw but the collection is not empty (never infer a rollback)', async () => {
    mockAccept.mockImplementation(() => Promise.reject(new Error('connection reset')));
    mockJobCount.mockImplementationOnce(() => Promise.resolve(1));

    const out = await call(transcribe, { body: { url: 'https://youtu.be/aaaaaaaaaaa' } });

    expect(out.error).toMatchObject({ message: 'connection reset' });
    expect(mockChannelDestroy).not.toHaveBeenCalled();
    expect(channels.has('col-new')).toBe(true);
  });

  it('a known Idempotency-Key replays the original job and ITS collection, creating nothing', async () => {
    mockFindByIdem.mockImplementationOnce(() => Promise.resolve({ ...JOB, id: 'job-old', channelId: 'col-1' }));

    const out = await call(transcribe, { body: { url: 'https://youtu.be/aaaaaaaaaaa' }, headers: { 'Idempotency-Key': 'k1' } });

    expect(out.status).toBe(202);
    expect(out.body).toMatchObject({ job_id: 'job-old', collection_id: 'col-1' });
    expect(mockChannelCreate).not.toHaveBeenCalled();
    expect(mockAccept).not.toHaveBeenCalled();
  });

  it("a same-key race loser answers with the winner's job and collection and removes its own empty one", async () => {
    mockAccept.mockImplementationOnce(() => Promise.resolve({ ...JOB, id: 'job-winner', channelId: 'col-1' }));
    const p = principal({ allChannels: false, allowedChannelIds: ['col-1'] });

    const out = await call(transcribe, { body: { url: 'https://youtu.be/aaaaaaaaaaa' }, headers: { 'Idempotency-Key': 'k1' }, principal: p });

    expect(out.body).toMatchObject({ job_id: 'job-winner', collection_id: 'col-1' });
    expect(channels.has('col-new')).toBe(false);
    expect(channels.has('col-1')).toBe(true);
    expect(p.allowedChannelIds).not.toContain('col-new');
  });

  it('never deletes the collection when accept succeeded', async () => {
    await call(transcribe, { body: { url: 'https://youtu.be/aaaaaaaaaaa' } });
    expect(mockChannelDestroy).not.toHaveBeenCalled();
    expect(channels.has('col-new')).toBe(true);
  });
});

describe('collection tokens (T3)', () => {
  it('createCollection returns the token minted in the creation transaction', async () => {
    const out = await call(createCollection, { body: { title: 'Talks' } });
    expect(out.status).toBe(201);
    expect(out.body).toMatchObject({ id: 'col-new', collection_token: 'ct_test-token' });
    expect(mockMintToken).toHaveBeenCalledTimes(1);
    expect(mockMintToken).toHaveBeenCalledWith('col-new', TX);
  });

  it('a replayed Idempotency-Key answers without a token and mints none', async () => {
    mockFindByIdem.mockImplementationOnce(() => Promise.resolve({ ...JOB, id: 'job-old', channelId: 'col-1' }));
    const out = await call(transcribe, { body: { url: 'https://youtu.be/aaaaaaaaaaa' }, headers: { 'Idempotency-Key': 'k1' } });
    expect(out.body).not.toHaveProperty('collection_token');
    expect(mockMintToken).not.toHaveBeenCalled();
  });

  it("a same-key race loser answers with the winner's job and no token (its own token died with its collection)", async () => {
    mockAccept.mockImplementationOnce(() => Promise.resolve({ ...JOB, id: 'job-winner', channelId: 'col-1' }));
    const out = await call(transcribe, { body: { url: 'https://youtu.be/aaaaaaaaaaa' }, headers: { 'Idempotency-Key': 'k1' } });
    expect(out.body).toMatchObject({ job_id: 'job-winner' });
    expect(out.body).not.toHaveProperty('collection_token');
  });

  it('a 402 from accept returns no token (the empty collection, and its token, are removed)', async () => {
    mockAccept.mockImplementationOnce(() => Promise.reject(problems.insufficientBalance({ requiredUsdMicros: 100_000, balanceUsdMicros: 0 })));
    const out = await call(transcribe, { body: { url: 'https://youtu.be/aaaaaaaaaaa' } });
    expect(out.body).toBeUndefined();
    expect(channels.has('col-new')).toBe(false);
  });

  it('an x402 principal (R1) writes no allowlist row and stamps no key usage', async () => {
    const { programmaticApiKeyService } = jest.requireMock('../../../../src/services/programmaticApiKey/programmaticApiKeyService') as {
      programmaticApiKeyService: { recordUsage: (...a: unknown[]) => Promise<void> };
    };
    const recordUsage = jest.spyOn(programmaticApiKeyService, 'recordUsage');
    const payer = principal({ authMode: 'x402', keyId: 'x402', publicKeyId: 'x402', allChannels: false, allowedChannelIds: [] });

    const out = await call(transcribe, { body: { url: 'https://youtu.be/aaaaaaaaaaa' }, principal: payer });

    expect(out.status).toBe(202);
    expect(mockApiKeyChannelCreate).not.toHaveBeenCalled();
    expect(recordUsage).not.toHaveBeenCalled();
    recordUsage.mockRestore();
  });

  it('a key principal still writes its allowlist row and stamps usage', async () => {
    const { programmaticApiKeyService } = jest.requireMock('../../../../src/services/programmaticApiKey/programmaticApiKeyService') as {
      programmaticApiKeyService: { recordUsage: (...a: unknown[]) => Promise<void> };
    };
    const recordUsage = jest.spyOn(programmaticApiKeyService, 'recordUsage');
    await call(transcribe, { body: { url: 'https://youtu.be/aaaaaaaaaaa' }, principal: principal({ allChannels: false, allowedChannelIds: [] }) });
    expect(mockApiKeyChannelCreate).toHaveBeenCalledWith({ apiKeyId: 'key-1', channelId: 'col-new' }, { transaction: TX });
    expect(recordUsage).toHaveBeenCalledWith('key-1', '1.2.3.4');
    recordUsage.mockRestore();
  });
});

describe('getJob', () => {
  it("maps the owner's job and 404s anything else", async () => {
    mockGetJob.mockImplementationOnce(() => Promise.resolve(JOB));
    expect((await call(getJob, { params: { jobId: 'job-1' } })).body).toMatchObject({ job_id: 'job-1' });

    mockGetJob.mockImplementationOnce(() => Promise.resolve(null)); // another owner's, or none
    expect((await call(getJob, { params: { jobId: 'job-2' } })).error).toMatchObject({ status: 404 });

    mockGetJob.mockImplementationOnce(() => Promise.reject(new Error('invalid input syntax for type uuid')));
    expect((await call(getJob, { params: { jobId: 'not-a-uuid' } })).error).toMatchObject({ status: 404 });
  });
});

describe('queryCollection', () => {
  it("queries on the collection route and returns the service result", async () => {
    const result = { answer: 'a', citations: [], session_id: 's', usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0.05, fee_usd: '0.05' } };
    mockQuery.mockImplementation(() => Promise.resolve(result));

    const out = await call(queryCollection, { params: { collectionId: 'col-1' }, body: { query: 'what?', session_id: 's' } });

    expect(out.body).toBe(result);
    expect(mockQuery).toHaveBeenCalledWith(expect.objectContaining({ question: 'what?', sessionId: 's', route: 'collection', channel: expect.objectContaining({ id: 'col-1' }) }));
  });

  it('404s a plain channel; 403 without query scope; 400 without a query', async () => {
    expect((await call(queryCollection, { params: { collectionId: 'chan-1' }, body: { query: 'q' } })).error).toMatchObject({ status: 404 });
    expect((await call(queryCollection, { params: { collectionId: 'col-1' }, body: { query: 'q' }, principal: principal({ scopes: ['read'] }) })).error).toMatchObject({ status: 403 });
    expect((await call(queryCollection, { params: { collectionId: 'col-1' }, body: {} })).error).toMatchObject({ status: 400 });
    expect(mockQuery).not.toHaveBeenCalled();
  });
});

describe('queryCollection on a PUBLIC collection (TC1)', () => {
  const outsider = (o: Partial<ProgrammaticPrincipal> = {}) => principal({ ownerUserId: 'user-9', keyId: 'key-9', allChannels: false, allowedChannelIds: ['chan-9'], ...o });
  beforeEach(() => {
    channels.set('col-pub', makeChannel({ id: 'col-pub', userId: 'house', visibility: 'public' }));
    channels.set('col-house', makeChannel({ id: 'col-house', userId: 'house', visibility: 'private' }));
    mockQuery.mockImplementation(() => Promise.resolve({ answer: 'a' }));
  });

  it("a non-owner whose allowlist does not name it may query it; the caller is the key and its IP", async () => {
    const out = await call(queryCollection, { params: { collectionId: 'col-pub' }, body: { query: 'q' }, principal: outsider() });
    expect(out.error).toBeUndefined();
    expect(mockQuery).toHaveBeenCalledWith(expect.objectContaining({
      route: 'collection', channel: expect.objectContaining({ id: 'col-pub' }), caller: { kind: 'key', ip: '1.2.3.4' },
    }));
  });

  it("a non-owner on the owner's PRIVATE collection: still 404", async () => {
    expect((await call(queryCollection, { params: { collectionId: 'col-house' }, body: { query: 'q' }, principal: outsider() })).error)
      .toMatchObject({ status: 404 });
  });

  it('session_id on a public collection: 400 before the query', async () => {
    const out = await call(queryCollection, { params: { collectionId: 'col-pub' }, body: { query: 'q', session_id: 's' }, principal: outsider() });
    expect(out.error).toMatchObject({ status: 400, detail: 'session_id is not supported on public collections.' });
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('without the query scope: 403 even on a public collection', async () => {
    expect((await call(queryCollection, { params: { collectionId: 'col-pub' }, body: { query: 'q' }, principal: outsider({ scopes: ['read'] }) })).error)
      .toMatchObject({ status: 403 });
  });

  it('every other collection route stays owner-only for a non-owner (404)', async () => {
    expect((await call(getCollection, { params: { collectionId: 'col-pub' }, principal: outsider() })).error).toMatchObject({ status: 404 });
    expect((await call(addSources, { params: { collectionId: 'col-pub' }, body: { url: 'https://youtu.be/aaaaaaaaaaa' }, principal: outsider() })).error)
      .toMatchObject({ status: 404 });
    await expect(authorizeChannelAccess(outsider(), 'col-pub', 'query')).rejects.toMatchObject({ status: 404 });
    await expect(authorizeChannelAccess(outsider(), 'col-pub', 'read')).rejects.toMatchObject({ status: 404 });
  });
});

describe('issue #25: credits on job bodies', () => {
  const CREDITED = { ...JOB, status: 'partial', creditedUsdMicros: '200000' };
  const CREDITS = [{ source_id: 'vid-1', youtube_id: 'aaaaaaaaaaa', reason: 'timed_out', detail: 'Timed out after 30 minutes', usd: '0.20', usd_micros: 200_000 }];

  it('GET /v1/jobs/{id} lists the credits beside credited_usd', async () => {
    mockGetJob.mockImplementationOnce(() => Promise.resolve(CREDITED));
    mockJobCredits.mockImplementationOnce(() => Promise.resolve(CREDITS));
    const out = await call(getJob, { params: { jobId: 'job-1' } });
    expect(mockJobCredits).toHaveBeenCalledWith(CREDITED);
    expect(out.body).toMatchObject({ credited_usd: '0.20', credited_usd_micros: 200_000, credits: CREDITS });
  });

  it('the idempotent transcribe replay carries the prior job credits', async () => {
    mockFindByIdem.mockImplementationOnce(() => Promise.resolve(CREDITED));
    mockJobCredits.mockImplementationOnce(() => Promise.resolve(CREDITS));
    const out = await call(transcribe, { body: { url: 'https://youtu.be/aaaaaaaaaaa' }, headers: { 'Idempotency-Key': 'k1' } });
    expect(out.status).toBe(202);
    expect(out.body).toMatchObject({ job_id: 'job-1', credits: CREDITS });
    expect(mockAccept).not.toHaveBeenCalled();
  });

  it('an addSources replay (accept returned the earlier job) carries its credits', async () => {
    mockAccept.mockImplementationOnce(() => Promise.resolve(CREDITED));
    mockJobCredits.mockImplementationOnce(() => Promise.resolve(CREDITS));
    const out = await call(addSources, { params: { collectionId: 'col-1' }, headers: { 'Idempotency-Key': 'idem-9' }, body: { quote_id: 'qt_x' } });
    expect(out.status).toBe(202);
    expect(mockJobCredits).toHaveBeenCalledWith(CREDITED);
    expect(out.body).toMatchObject({ credited_usd_micros: 200_000, credits: CREDITS });
  });

  it('a transcribe that lost the same-key race answers with the winner job and its credits', async () => {
    mockAccept.mockImplementationOnce(() => Promise.resolve({ ...CREDITED, id: 'job-winner', channelId: 'col-1' }));
    mockJobCredits.mockImplementationOnce(() => Promise.resolve(CREDITS));
    const out = await call(transcribe, { body: { url: 'https://youtu.be/aaaaaaaaaaa' }, headers: { 'Idempotency-Key': 'k1' } });
    expect(out.body).toMatchObject({ job_id: 'job-winner', credits: CREDITS });
    expect(out.body).not.toHaveProperty('collection_token');
  });

  it('R4: a credits read error never fails a keyed 202 for charged work: credits [] and one warn naming the job', async () => {
    const { logger } = await import('../../../../src/config/logger');
    mockJobCredits.mockImplementation(() => Promise.reject(new Error('db down')));
    try {
      const out = await call(transcribe, { body: { url: 'https://youtu.be/aaaaaaaaaaa' } });
      expect(out.status).toBe(202);
      expect(out.body).toMatchObject({ job_id: 'job-1', credits: [], collection_token: 'ct_test-token' });
      expect(logger.warn).toHaveBeenCalledWith('v1: credits of job job-1 could not be read; answering with none: db down');

      const added = await call(addSources, { params: { collectionId: 'col-1' }, body: { quote_id: 'qt_x' } });
      expect(added.status).toBe(202);
      expect(added.body).toMatchObject({ credits: [] });

      mockGetJob.mockImplementationOnce(() => Promise.resolve(CREDITED));
      expect((await call(getJob, { params: { jobId: 'job-1' } })).error).toMatchObject({ message: 'db down' }); // GET keeps the error
    } finally {
      mockJobCredits.mockImplementation(() => Promise.resolve([]));
    }
  });

  it('a fresh transcribe 202 carries the new job credits too (accept refunds an unqueued video before returning)', async () => {
    const out = await call(transcribe, { body: { url: 'https://youtu.be/aaaaaaaaaaa' } });
    expect(out.body).toMatchObject({ credits: [], collection_token: 'ct_test-token' });

    mockAccept.mockImplementationOnce(() => Promise.resolve({ ...CREDITED, channelId: 'col-new' }));
    mockJobCredits.mockImplementationOnce(() => Promise.resolve(CREDITS));
    const refunded = await call(transcribe, { body: { url: 'https://youtu.be/aaaaaaaaaaa' } });
    expect(refunded.body).toMatchObject({ credits: CREDITS, collection_token: 'ct_test-token' });
  });
});

describe('issue #27: sourceInput carries the Shorts fields', () => {
  it('copies exclude_shorts false and min_duration_seconds; leaves the default true out so it hashes like an absent field', () => {
    const url = 'https://www.youtube.com/@x';
    expect(sourceInput({ channel_url: url, exclude_shorts: true })).toEqual(sourceInput({ channel_url: url }));
    expect(sourceInput({ channel_url: url, exclude_shorts: true })).not.toHaveProperty('exclude_shorts');
    expect(sourceInput({ channel_url: url, exclude_shorts: false, min_duration_seconds: 600 }))
      .toEqual({ channel_url: url, exclude_shorts: false, min_duration_seconds: 600 });
  });

  it('passes a wrongly typed value through for the service to reject (400 there)', () => {
    expect(sourceInput({ url: 'https://youtu.be/aaaaaaaaaaa', exclude_shorts: 'yes', min_duration_seconds: '1' }))
      .toEqual({ url: 'https://youtu.be/aaaaaaaaaaa', exclude_shorts: 'yes', min_duration_seconds: '1' });
  });
});
