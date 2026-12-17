import request from 'supertest';
import express from 'express';
import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * Integration tests for the /v1 programmatic API surface.
 * The DB/model layer and the downstream RAG pathway are mocked; the real
 * middleware chain (auth -> rate limit -> idempotency), authorization helper,
 * controllers, and problem+json error handling are exercised end-to-end.
 */

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const OWNER = 'user-1';
const OTHER_OWNER = 'user-2';
const BROKE_OWNER = 'user-3';

const channels: Record<string, { id: string; userId: string; name: string; status: string; kind?: string; visibility?: string;
  kernelStatus: string; qdrantCollectionStatus: string; createdAt: Date; lastVideoRefresh: Date | null }> = {
  // T1: a collection is a channels row with kind='collection'; every other fixture is kind='channel'
  'col-a': {
    id: 'col-a', userId: OWNER, name: 'Collection A', status: 'active', kind: 'collection',
    kernelStatus: 'created', qdrantCollectionStatus: 'created',
    createdAt: new Date('2026-05-01T00:00:00Z'), lastVideoRefresh: null
  },
  'chan-a': {
    id: 'chan-a', userId: OWNER, name: 'Channel A', status: 'active',
    kernelStatus: 'created', qdrantCollectionStatus: 'created',
    createdAt: new Date('2026-06-01T00:00:00Z'), lastVideoRefresh: new Date('2026-06-20T00:00:00Z')
  },
  'chan-b': {
    id: 'chan-b', userId: OWNER, name: 'Channel B (owned, not allowlisted)', status: 'active',
    kernelStatus: 'created', qdrantCollectionStatus: 'creating',
    createdAt: new Date('2026-06-02T00:00:00Z'), lastVideoRefresh: null
  },
  'chan-foreign': {
    id: 'chan-foreign', userId: OTHER_OWNER, name: 'Foreign channel', status: 'active',
    kernelStatus: 'created', qdrantCollectionStatus: 'created',
    createdAt: new Date('2026-06-03T00:00:00Z'), lastVideoRefresh: null
  },
  // TC1: another owner's PUBLIC collection. Only POST /v1/collections/{id}/query opens to non-owners.
  'col-pub': {
    id: 'col-pub', userId: OTHER_OWNER, name: 'Public talks', status: 'active', kind: 'collection', visibility: 'public',
    kernelStatus: 'created', qdrantCollectionStatus: 'created',
    createdAt: new Date('2026-06-05T00:00:00Z'), lastVideoRefresh: null
  },
  'chan-broke': {
    id: 'chan-broke', userId: BROKE_OWNER, name: 'Broke channel', status: 'active',
    kernelStatus: 'created', qdrantCollectionStatus: 'created',
    createdAt: new Date('2026-06-04T00:00:00Z'), lastVideoRefresh: null
  }
};

const videos = [
  {
    id: 'vid-1', channelId: 'chan-a', youtubeId: 'yt111', title: 'First video',
    processingStatus: 'completed', processingProgress: 100, processingError: null,
    processingLastUpdated: new Date('2026-06-10T00:00:00Z'), durationSeconds: 300,
    createdAt: new Date('2026-06-05T00:00:00Z')
  },
  {
    id: 'vid-2', channelId: 'chan-a', youtubeId: 'yt222', title: 'Second video',
    processingStatus: 'pending', processingProgress: 0, processingError: null,
    processingLastUpdated: null, durationSeconds: null,
    createdAt: new Date('2026-06-06T00:00:00Z')
  },
  {
    id: 'vid-pub', channelId: 'col-pub', youtubeId: 'yt444', title: 'Public talk',
    processingStatus: 'completed', processingProgress: 100, processingError: null,
    processingLastUpdated: new Date('2026-06-10T00:00:00Z'), durationSeconds: 1800,
    createdAt: new Date('2026-06-08T00:00:00Z')
  },
  {
    id: 'vid-foreign', channelId: 'chan-foreign', youtubeId: 'yt333', title: 'Foreign video',
    processingStatus: 'completed', processingProgress: 100, processingError: null,
    processingLastUpdated: new Date('2026-06-10T00:00:00Z'), durationSeconds: 60,
    createdAt: new Date('2026-06-07T00:00:00Z')
  }
];

const principals: Record<string, object> = {
  'valid-key': {
    keyId: 'key-a', publicKeyId: 'aaaaaaaaaaaaaaaa', ownerUserId: OWNER,
    scopes: ['query', 'read'], allChannels: false, allowedChannelIds: ['chan-a'],
    rateLimitPerMinute: 1000, budgetUsdMicrosPeriod: null
  },
  'read-only-key': {
    keyId: 'key-read', publicKeyId: 'bbbbbbbbbbbbbbbb', ownerUserId: OWNER,
    scopes: ['read'], allChannels: false, allowedChannelIds: ['chan-a'],
    rateLimitPerMinute: 1000, budgetUsdMicrosPeriod: null
  },
  'over-budget-key': {
    keyId: 'key-budget', publicKeyId: 'cccccccccccccccc', ownerUserId: OWNER,
    scopes: ['query', 'read'], allChannels: false, allowedChannelIds: ['chan-a'],
    rateLimitPerMinute: 1000, budgetUsdMicrosPeriod: 5000
  },
  'broke-key': {
    keyId: 'key-broke', publicKeyId: 'dddddddddddddddd', ownerUserId: BROKE_OWNER,
    scopes: ['query', 'read'], allChannels: true, allowedChannelIds: [],
    rateLimitPerMinute: 1000, budgetUsdMicrosPeriod: null
  },
  // T1 developer key: query + read + write over all channels
  'developer-key': {
    keyId: 'key-dev', publicKeyId: '1111111111111111', ownerUserId: OWNER,
    scopes: ['query', 'read', 'write'], allChannels: true, allowedChannelIds: [],
    rateLimitPerMinute: 1000, budgetUsdMicrosPeriod: null
  },
  'throttled-key': {
    keyId: 'key-throttled', publicKeyId: 'eeeeeeeeeeeeeeee', ownerUserId: OWNER,
    scopes: ['query', 'read'], allChannels: true, allowedChannelIds: [],
    rateLimitPerMinute: 1, budgetUsdMicrosPeriod: null
  },
  'under-budget-key': {
    keyId: 'key-under-budget', publicKeyId: 'ffffffffffffffff', ownerUserId: OWNER,
    scopes: ['query', 'read'], allChannels: false, allowedChannelIds: ['chan-a'],
    rateLimitPerMinute: 1000, budgetUsdMicrosPeriod: 100000
  }
};

// Per-key consumption fixture (native tokens already spent this period)
const consumptionByKey: Record<string, number> = {
  'key-a': 750,
  'key-budget': 6000, // over its 5000 budget
  'key-broke': 0,
  'key-read': 0,
  'key-throttled': 0,
  'key-under-budget': 750,
  'key-dev': 0
};

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

jest.mock('../../../../src/services/programmaticApiKey/programmaticApiKeyService', () => ({
  __esModule: true,
  programmaticApiKeyService: {
    verifyKey: jest.fn().mockImplementation((...args: unknown[]) => {
      const presented = args[0] as string;
      const principal = principals[presented];
      return Promise.resolve(principal ? { principal } : { principal: null, failure: 'not_found' });
    }),
    recordUsage: jest.fn().mockImplementation(() => Promise.resolve()),
    getPeriodWindow: jest.fn().mockImplementation((...args: unknown[]) => {
      const period = (args[0] as string) || 'current';
      return period === 'previous'
        ? { start: new Date('2026-06-01T00:00:00Z'), end: new Date('2026-07-01T00:00:00Z') }
        : { start: new Date('2026-07-01T00:00:00Z'), end: new Date('2026-08-01T00:00:00Z') };
    }),
    getPeriodConsumption: jest.fn().mockImplementation((...args: unknown[]) =>
      Promise.resolve(consumptionByKey[args[0] as string] ?? 0)),
    getPeriodQueryCount: jest.fn().mockImplementation(() => Promise.resolve(3))
  }
}));

jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: {
    findOne: jest.fn().mockImplementation((...args: unknown[]) => {
      const options = args[0] as { where: { id: string } };
      return Promise.resolve(channels[options.where.id] || null);
    }),
    findAll: jest.fn().mockImplementation((...args: unknown[]) => {
      const options = (args[0] || {}) as { where?: { userId?: string; id?: unknown; kind?: string }; limit?: number };
      const where = options.where || {};
      let rows = Object.values(channels).filter(c => !where.userId || c.userId === where.userId);
      if (where.kind) rows = rows.filter(c => (c.kind || 'channel') === where.kind);
      // Op.in on id — symbols are invisible to Object.keys, so probe directly
      if (where.id && typeof where.id === 'object') {
        const inList = (Object.getOwnPropertySymbols(where.id)
          .map(s => (where.id as Record<symbol, unknown>)[s])
          .find(v => Array.isArray(v)) || []) as string[];
        rows = rows.filter(c => inList.includes(c.id));
      }
      rows = [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      if (options.limit) rows = rows.slice(0, options.limit);
      return Promise.resolve(rows);
    })
  }
}));

jest.mock('../../../../src/db/models/Video', () => ({
  __esModule: true,
  default: {
    findByPk: jest.fn().mockImplementation((...args: unknown[]) =>
      Promise.resolve(videos.find(v => v.id === args[0]) || null)),
    findAll: jest.fn().mockImplementation((...args: unknown[]) => {
      const options = (args[0] || {}) as {
        where?: { channelId?: unknown; processingStatus?: string };
        limit?: number; group?: unknown; attributes?: unknown;
      };
      const where = options.where || {};

      // Grouped count query (source_counts)
      if (options.group) {
        const inList = (typeof where.channelId === 'object' && where.channelId !== null
          ? (Object.getOwnPropertySymbols(where.channelId)
            .map(s => (where.channelId as Record<symbol, unknown>)[s])
            .find(v => Array.isArray(v)) || [])
          : [where.channelId]) as string[];
        const counts = new Map<string, number>();
        videos.filter(v => inList.includes(v.channelId))
          .forEach(v => counts.set(v.channelId, (counts.get(v.channelId) || 0) + 1));
        return Promise.resolve([...counts.entries()].map(([channelId, count]) => ({ channelId, count: String(count) })));
      }

      let rows = videos.filter(v => v.channelId === where.channelId);
      if (where.processingStatus) {
        rows = rows.filter(v => v.processingStatus === where.processingStatus);
      }
      rows = [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      if (options.limit) rows = rows.slice(0, options.limit);
      return Promise.resolve(rows);
    })
  }
}));

jest.mock('../../../../src/db/models/User', () => ({
  __esModule: true,
  default: {
    findByPk: jest.fn().mockImplementation((...args: unknown[]) => {
      const id = args[0] as string;
      if (id === OWNER) {
        // Issue #34: the wallet is USD micros ($31.60 = the old 100,000 tokens)
        return Promise.resolve({ id, balanceUsdMicros: 31_600_000, subscriptionStatus: 'active' });
      }
      if (id === BROKE_OWNER) {
        return Promise.resolve({ id, balanceUsdMicros: 0, subscriptionStatus: 'payment_required' });
      }
      return Promise.resolve(null);
    })
  }
}));

// T1 ingest jobs: /v1/usage aggregates them per key
jest.mock('../../../../src/db/models/IngestJob', () => ({
  __esModule: true,
  default: {
    findAll: jest.fn().mockImplementation((...args: unknown[]) => {
      const where = (args[0] as { where: { apiKeyId: string } }).where;
      return Promise.resolve(where.apiKeyId === 'key-dev'
        ? [{ jobs: '2', billedMinutes: '15', priceUsdMicros: '1500000', creditedUsdMicros: '200000' }]
        : [{ jobs: '0', billedMinutes: '0', priceUsdMicros: '0', creditedUsdMicros: '0' }]);
    })
  }
}));

// T1 ingest service (P2) is unit-tested on its own; here only the HTTP surface is under test
jest.mock('../../../../src/services/ingest/ingestJobService', () => ({
  __esModule: true,
  ingestJobService: {
    quote: jest.fn().mockImplementation(() => Promise.resolve({ quote_id: 'qt_test', price_usd: '0.10', lines: [] })),
    accept: jest.fn().mockImplementation((...args: unknown[]) => Promise.resolve({
      id: 'job-1', channelId: (args[1] as { id: string }).id, status: 'processing', quality: 'standard', language: null,
      videosRequested: 1, videosAccepted: 1, videosRejected: 0, videosCompleted: 0, videosFailed: 0,
      billedMinutes: 1, priceUsdMicros: '100000', creditedUsdMicros: '0', rejected: [], error: null,
      createdAt: new Date('2026-07-02T00:00:00Z'), updatedAt: new Date('2026-07-02T00:00:00Z'), completedAt: null
    })),
    getJob: jest.fn().mockImplementation(() => Promise.resolve(null)),
    jobCredits: jest.fn().mockImplementation(() => Promise.resolve([]))
  }
}));

jest.mock('../../../../src/db/models/Widget', () => ({
  __esModule: true,
  default: { findOne: jest.fn().mockImplementation(() => Promise.resolve(null)) }
}));

jest.mock('../../../../src/services/widget/widgetService', () => ({
  __esModule: true,
  widgetService: {
    createChannelSession: jest.fn().mockImplementation((...args: unknown[]) => {
      const channel = args[0] as { id: string };
      return Promise.resolve({
        id: 'sess-1', widgetId: `v1:${channel.id}`, apiKeyId: 'key-a',
        chatId: 'cc-chat-1', contextId: channel.id,
        expiresAt: new Date(Date.now() + 3600_000), createdAt: new Date(), sessionOrigin: 'api'
      });
    }),
    getCachedSession: jest.fn().mockImplementation(() => undefined),
    executeQuery: jest.fn().mockImplementation(() => Promise.resolve({
      answer: 'Lithium batteries should be stored at 50% charge.',
      sources: [{ documentId: 'vid-1', title: 'First video', relevanceScore: 0.92, snippet: 'store at half charge' }],
      usage: { promptTokens: 100, completionTokens: 50 }
    }))
  }
}));

jest.mock('../../../../src/services/billing/tokenTrackingService', () => ({
  __esModule: true,
  InsufficientBalanceError: class InsufficientBalanceError extends Error {},
  tokenTrackingService: {
    // The flat $0.02 query fee is exactly 20,000 micros (Issue #34: no token conversion).
    debitUsd: jest.fn().mockImplementation(() => Promise.resolve({ usdMicros: 20_000, alreadyDebited: false })),
    broadcastBalanceUpdate: jest.fn().mockImplementation(() => Promise.resolve())
  }
}));

import v1Routes from '../../../../src/api/routes/v1Routes';
import { setRedisClientForTests } from '../../../../src/config/redis';
import { FakeRedis } from '../../../helpers/fakeRedis';
import { widgetService } from '../../../../src/services/widget/widgetService';
import { tokenTrackingService } from '../../../../src/services/billing/tokenTrackingService';
import sequelize from '../../../../src/config/db';

// The flat-fee debit runs in its own transaction; never reach a database from this suite.
const tx = { id: 'tx' };

const app = express();
app.use(express.json());
app.use('/v1', v1Routes);

const asKey = (key: string) => ({ 'X-API-Key': key });

/**
 * TEST_FLAKES R4: a status assertion that says why. On a mismatch it fails with the status, the problem's title and
 * detail, and the request, so an intermittent 404 names its source (the router's "No such endpoint", an
 * authorization "does not exist", or a controller) in the failing run's output.
 */
function expectStatus(res: request.Response, code: number): void {
  if (res.status === code) return;
  const body = (res.body ?? {}) as { title?: string; detail?: string };
  const req = (res as unknown as { req?: { method?: string; path?: string } }).req;
  throw new Error(`expected HTTP ${code}, got ${res.status} for ${req?.method ?? '?'} ${req?.path ?? '?'}: `
    + `title=${JSON.stringify(body.title ?? null)} detail=${JSON.stringify(body.detail ?? null)} `
    + `body=${JSON.stringify(res.body ?? res.text).slice(0, 300)}`);
}

describe('/v1 programmatic API', () => {
  let fakeRedis: FakeRedis;

  beforeEach(() => {
    jest.clearAllMocks();
    // Fresh Redis per test: clears rate-limit windows, spend counters, and
    // the idempotency store (all Redis-backed since M2)
    fakeRedis = new FakeRedis();
    setRedisClientForTests(fakeRedis as never);
    jest.spyOn(sequelize, 'transaction').mockImplementation(((cb: (t: unknown) => unknown) => Promise.resolve(cb(tx))) as never);
  });

  // -------------------------------------------------------------------------
  // Authentication
  // -------------------------------------------------------------------------

  describe('authentication', () => {
    it('401s without an X-API-Key header, as problem+json', async () => {
      const res = await request(app).get('/v1/channels');
      expect(res.status).toBe(401);
      expect(res.headers['content-type']).toContain('application/problem+json');
      expect(res.body).toMatchObject({ status: 401, title: 'Unauthorized' });
      expect(res.body.instance).toMatch(/^req_/);
    });

    it('401s for an unknown key', async () => {
      const res = await request(app).get('/v1/channels').set(asKey('nope'));
      expect(res.status).toBe(401);
      expect(res.body.detail).toBe('Invalid API key.');
    });
  });

  // -------------------------------------------------------------------------
  // Channels
  // -------------------------------------------------------------------------

  describe('GET /v1/channels', () => {
    it('lists ONLY allowlisted channels, in the contract shape', async () => {
      const res = await request(app).get('/v1/channels').set(asKey('valid-key'));
      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0]).toMatchObject({
        id: 'chan-a',
        title: 'Channel A',
        status: 'ready',
        source_count: 2,
        source_counts: { video: 2, document: 0, website: 0 },
        last_sync: '2026-06-20T00:00:00.000Z'
      });
      expect(res.body.pagination).toEqual({ next_cursor: null, has_more: false });
      // chan-b is owned but NOT in the allowlist
      expect(res.body.data.map((c: { id: string }) => c.id)).not.toContain('chan-b');
    });

    it('400s on an invalid limit', async () => {
      const res = await request(app).get('/v1/channels?limit=0').set(asKey('valid-key'));
      expect(res.status).toBe(400);
      expect(res.body.errors[0].field).toBe('limit');
    });

    it('400s on a malformed cursor', async () => {
      const res = await request(app).get('/v1/channels?cursor=@@@').set(asKey('valid-key'));
      expect(res.status).toBe(400);
    });
  });

  describe('GET /v1/channels/{channelId}', () => {
    it('returns an allowlisted channel', async () => {
      const res = await request(app).get('/v1/channels/chan-a').set(asKey('valid-key'));
      expect(res.status).toBe(200);
      expect(res.body.id).toBe('chan-a');
    });

    it("404s for another user's channel (no existence leak)", async () => {
      const res = await request(app).get('/v1/channels/chan-foreign').set(asKey('valid-key'));
      expect(res.status).toBe(404);
      expect(res.headers['content-type']).toContain('application/problem+json');
    });

    it('403s for an owned channel outside the allowlist', async () => {
      const res = await request(app).get('/v1/channels/chan-b').set(asKey('valid-key'));
      expect(res.status).toBe(403);
      expect(res.body.detail).toContain('not scoped');
    });
  });

  // -------------------------------------------------------------------------
  // Sources
  // -------------------------------------------------------------------------

  describe('GET /v1/channels/{channelId}/sources', () => {
    it('lists video sources with type-specific fields', async () => {
      const res = await request(app).get('/v1/channels/chan-a/sources').set(asKey('valid-key'));
      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(2);
      const ready = res.body.data.find((s: { id: string }) => s.id === 'vid-1');
      expect(ready).toMatchObject({
        channel_id: 'chan-a',
        type: 'video',
        status: 'ready',
        progress_percent: 100,
        youtube_video_id: 'yt111',
        url: 'https://www.youtube.com/watch?v=yt111',
        duration_seconds: 300,
        error: null
      });
      const queued = res.body.data.find((s: { id: string }) => s.id === 'vid-2');
      expect(queued).toMatchObject({ status: 'queued', processed_at: null });
    });

    it('filters by status', async () => {
      const res = await request(app).get('/v1/channels/chan-a/sources?status=ready').set(asKey('valid-key'));
      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].id).toBe('vid-1');
    });

    it('returns an empty page for reserved source types', async () => {
      const res = await request(app).get('/v1/channels/chan-a/sources?type=document').set(asKey('valid-key'));
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([]);
    });

    it('400s on an unknown type', async () => {
      const res = await request(app).get('/v1/channels/chan-a/sources?type=podcast').set(asKey('valid-key'));
      expect(res.status).toBe(400);
    });
  });

  describe('GET /v1/sources/{sourceId}', () => {
    it('returns an accessible source', async () => {
      const res = await request(app).get('/v1/sources/vid-1').set(asKey('valid-key'));
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id: 'vid-1', type: 'video', channel_id: 'chan-a' });
    });

    it("404s for a source in another user's channel", async () => {
      const res = await request(app).get('/v1/sources/vid-foreign').set(asKey('valid-key'));
      expect(res.status).toBe(404);
      expect(res.body.detail).toContain('vid-foreign');
    });

    it('404s for a nonexistent source', async () => {
      const res = await request(app).get('/v1/sources/vid-missing').set(asKey('valid-key'));
      expect(res.status).toBe(404);
    });
  });

  describe('TC1 regression: a public collection stays owner-only outside its query route', () => {
    it.each([
      ['POST /v1/query', () => request(app).post('/v1/query').set(asKey('developer-key')).send({ channel_id: 'col-pub', query: 'q' })],
      ['GET /v1/channels/{id}', () => request(app).get('/v1/channels/col-pub').set(asKey('developer-key'))],
      ['GET /v1/channels/{id}/sources', () => request(app).get('/v1/channels/col-pub/sources').set(asKey('developer-key'))],
      ['GET /v1/sources/{id}', () => request(app).get('/v1/sources/vid-pub').set(asKey('developer-key'))],
      ['GET /v1/collections/{id}', () => request(app).get('/v1/collections/col-pub').set(asKey('developer-key'))],
    ])('%s by a non-owner → 404', async (_route, send) => {
      const res = await send();
      expect(res.status).toBe(404);
    });

    it('GET /v1/collections does not list it to a non-owner', async () => {
      const res = await request(app).get('/v1/collections').set(asKey('developer-key'));
      expect(res.status).toBe(200);
      expect(res.body.data.map((c: { id: string }) => c.id)).not.toContain('col-pub');
    });
  });

  // -------------------------------------------------------------------------
  // Query + cost governance
  // -------------------------------------------------------------------------

  describe('POST /v1/query', () => {
    const goodBody = { channel_id: 'chan-a', query: 'How should lithium batteries be stored?' };

    it('runs a query and returns answer, citations, and usage', async () => {
      const res = await request(app).post('/v1/query').set(asKey('valid-key')).send(goodBody);
      expect(res.status).toBe(200);
      expect(res.body.answer).toContain('50% charge');
      expect(res.body.session_id).toBe('sess-1');
      expect(res.body.citations).toEqual([
        expect.objectContaining({
          type: 'video',
          source_id: 'vid-1',
          title: 'First video',
          score: 0.92,
          locator: {}
        })
      ]);
      expect(res.body.usage).toEqual({ input_tokens: 100, output_tokens: 50, cost_usd: 0.02, fee_usd: '0.02' });
    });

    it('charges the flat $0.02 query fee to the channel owner with api_key_id attribution, never by tokens (Issue #16)', async () => {
      await request(app).post('/v1/query').set(asKey('valid-key')).send(goodBody);
      expect(tokenTrackingService.debitUsd).toHaveBeenCalledTimes(1);
      expect(tokenTrackingService.debitUsd).toHaveBeenCalledWith(
        OWNER,          // wallet owner
        20_000,         // $0.02 in USD micros
        'v1 channel query chan-a',
        'key-a',        // per-key attribution (B5)
        null,
        tx,
        'consumption'
      );
    });

    it('403s a read-only key (action scope enforcement)', async () => {
      const res = await request(app).post('/v1/query').set(asKey('read-only-key')).send(goodBody);
      expect(res.status).toBe(403);
      expect(res.body.detail).toContain("'query' scope");
      expect(widgetService.executeQuery).not.toHaveBeenCalled();
    });

    it('402s when the key is over its period token budget — before any LLM spend', async () => {
      const res = await request(app).post('/v1/query').set(asKey('over-budget-key')).send(goodBody);
      expect(res.status).toBe(402);
      expect(res.headers['content-type']).toContain('application/problem+json');
      expect(res.body.title).toBe('Spend cap exceeded');
      expect(widgetService.executeQuery).not.toHaveBeenCalled();
    });

    it('402s when the tenant wallet is in payment_required', async () => {
      const res = await request(app).post('/v1/query').set(asKey('broke-key'))
        .send({ channel_id: 'chan-broke', query: 'anything' });
      expect(res.status).toBe(402);
      // Issue #34 D1: a wallet problem is 'Insufficient balance', never 'Spend cap exceeded'
      expect(res.body.title).toBe('Insufficient balance');
      expect(res.body.balance_usd).toBe('0.00');
      expect(widgetService.executeQuery).not.toHaveBeenCalled();
    });

    it("404s a query against another user's channel", async () => {
      const res = await request(app).post('/v1/query').set(asKey('valid-key'))
        .send({ channel_id: 'chan-foreign', query: 'anything' });
      expect(res.status).toBe(404);
      expect(widgetService.executeQuery).not.toHaveBeenCalled();
    });

    it('400s on validation failures with field-level errors', async () => {
      const res = await request(app).post('/v1/query').set(asKey('valid-key'))
        .send({ channel_id: 'chan-a', query: 'x'.repeat(4001), top_k: 99 });
      expect(res.status).toBe(400);
      const fields = res.body.errors.map((e: { field: string }) => e.field);
      expect(fields).toContain('query');
      expect(fields).toContain('top_k');
    });

    it('reconciles the Redis spend counter after the post-consume capture (B5 two-phase)', async () => {
      const res = await request(app).post('/v1/query').set(asKey('under-budget-key')).send(goodBody);
      expect(res.status).toBe(200);
      // recordSpendInRedis is fire-and-forget; let its microtasks settle
      await new Promise(resolve => setImmediate(resolve));

      // The pre-gate cold-seeded 750 micros from Postgres, then the capture
      // (the flat fee's 20,000 micros) was INCRBY'd on top — next check needs no DB sum
      expect(await fakeRedis.get('v1:spendusd:key-under-budget:202607')).toBe('20750');
    });

    it('replays an identical Idempotency-Key without re-running the query', async () => {
      const headers = { ...asKey('valid-key'), 'Idempotency-Key': 'idem-123' };
      const first = await request(app).post('/v1/query').set(headers).send(goodBody);
      const second = await request(app).post('/v1/query').set(headers).send(goodBody);

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(second.headers['x-idempotency-replayed']).toBe('true');
      expect(second.body).toEqual(first.body);
      expect(widgetService.executeQuery).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------------------------------------------------------------
  // Chat (streaming-only SSE, ADR-0023)
  // -------------------------------------------------------------------------

  describe('POST /v1/chat', () => {
    const goodBody = { channel_id: 'chan-a', message: 'How should lithium batteries be stored?', stream: true };

    /** Parse an SSE body into its decoded `data:` event objects. */
    const parseSse = (text: string): Array<Record<string, unknown>> =>
      text
        .split('\n')
        .filter(line => line.startsWith('data:'))
        .map(line => JSON.parse(line.slice('data:'.length).trim()));

    it('streams chunk+done SSE in the client contract shape', async () => {
      // Drive the fake-chunk path: emit the answer as a single delta.
      (widgetService.executeQuery as jest.Mock).mockImplementationOnce((opts: unknown) => {
        const o = opts as { onChunk?: (c: string) => void };
        o.onChunk?.('Lithium batteries should be stored at 50% charge.');
        return Promise.resolve({
          answer: 'Lithium batteries should be stored at 50% charge.',
          sources: [],
          usage: { promptTokens: 100, completionTokens: 50 }
        });
      });

      const res = await request(app).post('/v1/chat').set(asKey('valid-key')).send(goodBody);

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/event-stream');

      const events = parseSse(res.text);
      const chunks = events.filter(e => e.type === 'chunk');
      const done = events.find(e => e.type === 'done');

      expect(chunks.length).toBeGreaterThanOrEqual(1);
      // Field is `delta`, not `content` (the client contract).
      expect(chunks.map(c => c.delta).join('')).toBe('Lithium batteries should be stored at 50% charge.');
      expect(done).toBeDefined();
      expect(done).toMatchObject({
        type: 'done',
        session_id: 'sess-1',
        usage: { input_tokens: 100, output_tokens: 50 }
      });
      // The terminal done event carries no cost_usd — that stays server-side.
      expect((done!.usage as Record<string, unknown>).cost_usd).toBeUndefined();
    });

    it('charges the flat $0.02 query fee once on the streaming path, never by tokens (Issue #16 D3)', async () => {
      await request(app).post('/v1/chat').set(asKey('valid-key')).send(goodBody);
      expect(tokenTrackingService.debitUsd).toHaveBeenCalledTimes(1);
      expect(tokenTrackingService.debitUsd).toHaveBeenCalledWith(OWNER, 20_000, 'v1 channel query chan-a', 'key-a', null, tx, 'consumption');
    });

    it('403s a read-only key as problem+json BEFORE any stream byte', async () => {
      const res = await request(app).post('/v1/chat').set(asKey('read-only-key')).send(goodBody);
      expect(res.status).toBe(403);
      expect(res.headers['content-type']).toContain('application/problem+json');
      expect(res.headers['content-type']).not.toContain('text/event-stream');
      expect(widgetService.executeQuery).not.toHaveBeenCalled();
    });

    it('402s an over-budget key before opening the stream', async () => {
      const res = await request(app).post('/v1/chat').set(asKey('over-budget-key')).send(goodBody);
      expect(res.status).toBe(402);
      expect(res.headers['content-type']).toContain('application/problem+json');
      expect(widgetService.executeQuery).not.toHaveBeenCalled();
    });

    it("404s another user's channel as problem+json", async () => {
      const res = await request(app).post('/v1/chat').set(asKey('valid-key'))
        .send({ channel_id: 'chan-foreign', message: 'anything' });
      expect(res.status).toBe(404);
      expect(res.headers['content-type']).toContain('application/problem+json');
      expect(widgetService.executeQuery).not.toHaveBeenCalled();
    });

    it('400s a missing message with a field-level error', async () => {
      const res = await request(app).post('/v1/chat').set(asKey('valid-key'))
        .send({ channel_id: 'chan-a' });
      expect(res.status).toBe(400);
      const fields = res.body.errors.map((e: { field: string }) => e.field);
      expect(fields).toContain('message');
    });
  });

  // -------------------------------------------------------------------------
  // Rate limiting
  // -------------------------------------------------------------------------

  describe('rate limiting', () => {
    it('429s past the per-key limit with Retry-After', async () => {
      // TEST_FLAKES R3: the per-key window is Math.floor(Date.now() / 60000); pin the minute so the two requests
      // can never straddle a boundary. Restored here, so no other test sees it.
      const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-07-15T12:00:30Z'));
      try {
        const first = await request(app).get('/v1/channels').set(asKey('throttled-key'));
        expectStatus(first, 200);
        expect(first.headers['x-ratelimit-remaining']).toBe('0');

        const second = await request(app).get('/v1/channels').set(asKey('throttled-key'));
        expectStatus(second, 429);
        expect(second.headers['content-type']).toContain('application/problem+json');
        expect(Number(second.headers['retry-after'])).toBeGreaterThan(0);
      } finally {
        clock.mockRestore();
      }
    });
  });

  // -------------------------------------------------------------------------
  // Usage
  // -------------------------------------------------------------------------

  describe('GET /v1/usage', () => {
    it('reports period usage and quota headroom', async () => {
      const res = await request(app).get('/v1/usage').set(asKey('valid-key'));
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        period_start: '2026-07-01T00:00:00.000Z',
        period_end: '2026-08-01T00:00:00.000Z',
        queries: 3,
        // Issue #34: exact dollars
        wallet_usd: '31.60',
        consumed_usd: '0.00075',
        quota: {
          budget_usd: null,
          remaining_usd: null,
          status: 'active',
          // deprecated token figures, at 316 micros per token, rounded down
          token_budget_period: null,
          tokens_remaining: null,
          wallet_tokens_remaining: 100000
        },
        tokens_consumed: 2
      });
      expect(res.body.cost_usd).toBe(0.00075);
      expect(res.headers['deprecation']).toBe('true');
      expect(res.headers['sunset']).toBe('Tue, 19 Jan 2027 00:00:00 GMT');
      expect(res.body.ingest).toEqual({ jobs: 0, billed_minutes: 0, price_usd: '0.00', credited_usd: '0.00' });
    });

    it('reports the key\'s Transcription API ingest totals (T1)', async () => {
      const res = await request(app).get('/v1/usage').set(asKey('developer-key'));
      expect(res.status).toBe(200);
      expect(res.body.ingest).toEqual({ jobs: 2, billed_minutes: 15, price_usd: '1.50', credited_usd: '0.20' });
    });

    it('reports payment_required when the key budget is exhausted', async () => {
      const res = await request(app).get('/v1/usage').set(asKey('over-budget-key'));
      expect(res.status).toBe(200);
      expect(res.body.quota.status).toBe('payment_required');
      expect(res.body.quota.tokens_remaining).toBe(0);
      expect(res.body.quota.remaining_usd).toBe(0);
      expect(res.body.quota.budget_usd).toBe('0.005');
    });

    it('400s on an invalid period', async () => {
      const res = await request(app).get('/v1/usage?period=lastyear').set(asKey('valid-key'));
      expect(res.status).toBe(400);
    });
  });

  // -------------------------------------------------------------------------
  // Contract edges
  // -------------------------------------------------------------------------

  describe('contract edges', () => {
    it('403s a write endpoint for a key without the write scope', async () => {
      // valid-key carries query+read only; the M2 write surface needs 'write'
      const res = await request(app).post('/v1/channels').set(asKey('valid-key')).send({ title: 'New' });
      expect(res.status).toBe(403);
      expect(res.headers['content-type']).toContain('application/problem+json');
      expect(res.body.detail).toContain("'write' scope");
    });

    it('404s unknown /v1 paths as problem+json (not the SPA fallback)', async () => {
      const res = await request(app).get('/v1/definitely-not-a-thing').set(asKey('valid-key'));
      expect(res.status).toBe(404);
      expect(res.headers['content-type']).toContain('application/problem+json');
    });
  });

  // -------------------------------------------------------------------------
  // Transcription API collections (T1-P3): auth, scope and 404 shapes
  // -------------------------------------------------------------------------

  describe('Transcription API routes (T1)', () => {
    it.each([
      ['post', '/v1/quote'],
      ['post', '/v1/transcribe'],
      ['get', '/v1/collections'],
      ['post', '/v1/collections'],
      ['get', '/v1/collections/col-a'],
      ['post', '/v1/collections/col-a/sources'],
      ['post', '/v1/collections/col-a/query'],
      ['get', '/v1/jobs/job-1'],
    ])('%s %s 401s without a key, as problem+json', async (method, path) => {
      const res = await (request(app) as unknown as Record<string, (p: string) => request.Test>)[method](path);
      expect(res.status).toBe(401);
      expect(res.headers['content-type']).toContain('application/problem+json');
    });

    it.each([
      ['post', '/v1/transcribe'],
      ['post', '/v1/collections'],
      ['post', '/v1/collections/col-a/sources'],
    ])('%s %s 403s a key without the write scope', async (method, path) => {
      const res = await (request(app) as unknown as Record<string, (p: string) => request.Test>)[method](path)
        .set(asKey('read-only-key')).send({ title: 'x', url: 'https://youtu.be/aaaaaaaaaaa' });
      expect(res.status).toBe(403);
      expect(res.body.detail).toContain("'write' scope");
    });

    it('GET /v1/collections lists collections only; GET /v1/channels no longer lists them', async () => {
      const cols = await request(app).get('/v1/collections').set(asKey('developer-key'));
      expect(cols.status).toBe(200);
      expect(cols.body.data.map((c: { id: string; kind: string }) => [c.id, c.kind])).toEqual([['col-a', 'collection']]);

      const chans = await request(app).get('/v1/channels').set(asKey('developer-key'));
      expect(chans.body.data.map((c: { id: string }) => c.id)).not.toContain('col-a');
      expect(chans.body.data.map((c: { id: string }) => c.id)).toEqual(['chan-b', 'chan-a']);
    });

    it('GET /v1/collections/{id} 404s a plain channel and a foreign id; GET /v1/channels/{id} still serves a collection', async () => {
      expect((await request(app).get('/v1/collections/chan-a').set(asKey('developer-key'))).status).toBe(404);
      expect((await request(app).get('/v1/collections/chan-foreign').set(asKey('developer-key'))).status).toBe(404);
      const asChannel = await request(app).get('/v1/channels/col-a').set(asKey('developer-key'));
      expect(asChannel.status).toBe(200);
      expect(asChannel.body.id).toBe('col-a');
    });

    it('POST /v1/quote is free and needs only read scope', async () => {
      const res = await request(app).post('/v1/quote').set(asKey('read-only-key')).send({ url: 'https://youtu.be/aaaaaaaaaaa' });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ quote_id: 'qt_test' });
    });

    it('POST /v1/collections/{id}/sources 202s with the job; 404s a plain channel', async () => {
      const ok = await request(app).post('/v1/collections/col-a/sources').set(asKey('developer-key'))
        .set('Idempotency-Key', 'idem-1').send({ url: 'https://youtu.be/aaaaaaaaaaa' });
      expect(ok.status).toBe(202);
      expect(ok.body).toMatchObject({ job_id: 'job-1', collection_id: 'col-a', price_usd: '0.10' });

      const plain = await request(app).post('/v1/collections/chan-a/sources').set(asKey('developer-key'))
        .send({ url: 'https://youtu.be/aaaaaaaaaaa' });
      expect(plain.status).toBe(404);
    });

    it('GET /v1/jobs/{id} 404s a job the key cannot see', async () => {
      const res = await request(app).get('/v1/jobs/job-unknown').set(asKey('developer-key'));
      expect(res.status).toBe(404);
      expect(res.headers['content-type']).toContain('application/problem+json');
    });

    it('POST /v1/collections/{id}/query by the owner\'s key: 200, the flat $0.02 to the owner (Issue #16)', async () => {
      const res = await request(app).post('/v1/collections/col-a/query').set(asKey('developer-key')).send({ query: 'q' });
      expectStatus(res, 200);
      expect(res.body.usage).toEqual({ input_tokens: 100, output_tokens: 50, cost_usd: 0.02, fee_usd: '0.02' });
      expect(tokenTrackingService.debitUsd).toHaveBeenCalledWith(OWNER, 20_000, 'v1 collection query col-a', 'key-dev', null, tx, 'consumption');
    });

    it('POST /v1/collections/{id}/query 404s a plain channel and 403s a key without query scope', async () => {
      expectStatus(await request(app).post('/v1/collections/chan-a/query').set(asKey('developer-key')).send({ query: 'q' }), 404);
      const noQuery = await request(app).post('/v1/collections/col-a/query').set(asKey('read-only-key')).send({ query: 'q' });
      expectStatus(noQuery, 403);
    });
  });
});
