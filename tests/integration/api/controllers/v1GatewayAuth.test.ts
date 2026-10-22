import request from 'supertest';
import express from 'express';
import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';

/**
 * Integration tests for the M3 gateway relocation surface:
 *   - GET /internal/v1/authenticate (APISIX forward-auth endpoint): key auth,
 *     action scope, rate limit, and spend pre-gate at the edge, principal
 *     headers on success.
 *   - /v1 gateway trust mode (V1_TRUST_GATEWAY_AUTH): the app accepts
 *     principal headers ONLY with the shared gateway secret, skips re-auth,
 *     and still enforces fine-grained channel authorization.
 * DB/model layer mocked; real routers, middlewares, and problem+json
 * handling exercised end-to-end.
 */

const OWNER = 'user-1';
const BROKE_OWNER = 'user-3';

const channels: Record<string, object> = {
  'chan-a': {
    id: 'chan-a', userId: OWNER, name: 'Channel A', status: 'active',
    kernelStatus: 'created', qdrantCollectionStatus: 'created',
    createdAt: new Date('2026-06-01T00:00:00Z'), lastVideoRefresh: null
  },
  'chan-b': {
    id: 'chan-b', userId: OWNER, name: 'Channel B (owned, not allowlisted)', status: 'active',
    kernelStatus: 'created', qdrantCollectionStatus: 'created',
    createdAt: new Date('2026-06-02T00:00:00Z'), lastVideoRefresh: null
  }
};

const principals: Record<string, object> = {
  'valid-key': {
    keyId: 'key-a', publicKeyId: 'aaaaaaaaaaaaaaaa', ownerUserId: OWNER,
    scopes: ['query', 'read'], allChannels: false, allowedChannelIds: ['chan-a'],
    rateLimitPerMinute: 1000, budgetUsdMicrosPeriod: 50000
  },
  'read-only-key': {
    keyId: 'key-read', publicKeyId: 'bbbbbbbbbbbbbbbb', ownerUserId: OWNER,
    scopes: ['read'], allChannels: false, allowedChannelIds: ['chan-a'],
    rateLimitPerMinute: 1000, budgetUsdMicrosPeriod: null
  },
  'throttled-key': {
    keyId: 'key-throttled', publicKeyId: 'cccccccccccccccc', ownerUserId: OWNER,
    scopes: ['query', 'read'], allChannels: true, allowedChannelIds: [],
    rateLimitPerMinute: 1, budgetUsdMicrosPeriod: null
  },
  'broke-key': {
    keyId: 'key-broke', publicKeyId: 'dddddddddddddddd', ownerUserId: BROKE_OWNER,
    scopes: ['query', 'read', 'write'], allChannels: true, allowedChannelIds: [],
    rateLimitPerMinute: 1000, budgetUsdMicrosPeriod: null
  }
};

jest.mock('../../../../src/services/programmaticApiKey/programmaticApiKeyService', () => ({
  __esModule: true,
  VALID_SCOPES: ['query', 'read', 'write'],
  programmaticApiKeyService: {
    verifyKey: jest.fn().mockImplementation((...args: unknown[]) => {
      const presented = args[0] as string;
      const principal = principals[presented];
      return Promise.resolve(principal ? { principal } : { principal: null, failure: 'not_found' });
    }),
    getPeriodWindow: jest.fn().mockImplementation(() => ({
      start: new Date('2026-07-01T00:00:00Z'), end: new Date('2026-08-01T00:00:00Z')
    })),
    getPeriodConsumption: jest.fn().mockImplementation(() => Promise.resolve(0)),
    getPeriodQueryCount: jest.fn().mockImplementation(() => Promise.resolve(0))
  }
}));

jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: {
    findOne: jest.fn().mockImplementation((...args: unknown[]) => {
      const options = args[0] as { where: { id: string } };
      return Promise.resolve(channels[options.where.id] || null);
    }),
    findAll: jest.fn().mockImplementation(() => Promise.resolve([]))
  }
}));

jest.mock('../../../../src/db/models/User', () => ({
  __esModule: true,
  default: {
    findByPk: jest.fn().mockImplementation((...args: unknown[]) => {
      const id = args[0] as string;
      if (id === OWNER) {
        return Promise.resolve({ id, balanceUsdMicros: 31_600_000, subscriptionStatus: 'active' });
      }
      if (id === BROKE_OWNER) {
        return Promise.resolve({ id, balanceUsdMicros: 0, subscriptionStatus: 'payment_required' });
      }
      return Promise.resolve(null);
    })
  }
}));

jest.mock('../../../../src/db/models/Video', () => ({
  __esModule: true,
  default: {
    findByPk: jest.fn().mockImplementation(() => Promise.resolve(null)),
    findAll: jest.fn().mockImplementation(() => Promise.resolve([]))
  }
}));

import v1Routes from '../../../../src/api/routes/v1Routes';
import internalV1Routes from '../../../../src/api/routes/internalV1Routes';
import { setRedisClientForTests } from '../../../../src/config/redis';
import { FakeRedis } from '../../../helpers/fakeRedis';

const app = express();
app.use(express.json());
app.use('/v1', v1Routes);
app.use('/internal/v1', internalV1Routes);

const GATEWAY_SECRET = 'test-gateway-secret';

const forwardAuth = (headers: Record<string, string>) =>
  request(app).get('/internal/v1/authenticate').set(headers);

const asGateway = (key: string, method = 'GET', uri = '/v1/channels') => ({
  'X-Gateway-Secret': GATEWAY_SECRET,
  'X-API-Key': key,
  'X-Forwarded-Method': method,
  'X-Forwarded-Uri': uri
});

/** Principal headers as APISIX would inject them upstream after forward-auth */
const trustedHeaders = (overrides: Record<string, string> = {}) => ({
  'X-Gateway-Secret': GATEWAY_SECRET,
  'X-LLM-Key-Id': 'key-a',
  'X-LLM-Public-Key-Id': 'aaaaaaaaaaaaaaaa',
  'X-LLM-Owner': OWNER,
  'X-LLM-Scopes': 'query,read',
  'X-LLM-Channels': 'chan-a',
  'X-LLM-Rate-Limit': '1000',
  ...overrides
});

describe('M3 gateway relocation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setRedisClientForTests(new FakeRedis() as never);
    process.env.V1_GATEWAY_SHARED_SECRET = GATEWAY_SECRET;
    delete process.env.V1_TRUST_GATEWAY_AUTH;
  });

  afterEach(() => {
    delete process.env.V1_GATEWAY_SHARED_SECRET;
    delete process.env.V1_TRUST_GATEWAY_AUTH;
  });

  // -------------------------------------------------------------------------
  // Forward-auth endpoint
  // -------------------------------------------------------------------------

  describe('GET /internal/v1/authenticate', () => {
    it('401s without the gateway secret (endpoint is internal-only)', async () => {
      const res = await forwardAuth({ 'X-API-Key': 'valid-key' });
      expect(res.status).toBe(401);
      expect(res.headers['content-type']).toContain('application/problem+json');
      expect(res.body.detail).toBe('Missing or invalid gateway credentials.');
    });

    it('401s with a wrong gateway secret', async () => {
      const res = await forwardAuth({ ...asGateway('valid-key'), 'X-Gateway-Secret': 'wrong' });
      expect(res.status).toBe(401);
    });

    it('401s when the secret is unconfigured, even if the header matches', async () => {
      delete process.env.V1_GATEWAY_SHARED_SECRET;
      const res = await forwardAuth(asGateway('valid-key'));
      expect(res.status).toBe(401);
    });

    it('401s for a missing API key', async () => {
      const res = await forwardAuth({ 'X-Gateway-Secret': GATEWAY_SECRET });
      expect(res.status).toBe(401);
      expect(res.body.detail).toBe('Missing X-API-Key header.');
    });

    it('401s for an unknown API key', async () => {
      const res = await forwardAuth(asGateway('nope'));
      expect(res.status).toBe(401);
      expect(res.body.detail).toBe('Invalid API key.');
    });

    it('204s for a valid key with the principal headers APISIX forwards upstream', async () => {
      const res = await forwardAuth(asGateway('valid-key'));
      expect(res.status).toBe(204);
      expect(res.headers['x-llm-key-id']).toBe('key-a');
      expect(res.headers['x-llm-public-key-id']).toBe('aaaaaaaaaaaaaaaa');
      expect(res.headers['x-llm-owner']).toBe(OWNER);
      expect(res.headers['x-llm-scopes']).toBe('query,read');
      expect(res.headers['x-llm-channels']).toBe('chan-a');
      expect(res.headers['x-llm-rate-limit']).toBe('1000');
      expect(res.headers['x-llm-budget']).toBe('50000');
      expect(res.headers['x-ratelimit-remaining']).toBe('999');
    });

    it('marks all-channels keys with the * marker and omits the budget header when uncapped', async () => {
      const res = await forwardAuth(asGateway('throttled-key'));
      expect(res.status).toBe(204);
      expect(res.headers['x-llm-channels']).toBe('*');
      expect(res.headers['x-llm-budget']).toBeUndefined();
    });

    it('403s when the key lacks the action scope for the forwarded route', async () => {
      const res = await forwardAuth(asGateway('read-only-key', 'POST', '/v1/query'));
      expect(res.status).toBe(403);
      expect(res.body.detail).toContain("does not have the 'query' scope");
    });

    it('429s with Retry-After when over the per-key rate limit', async () => {
      await forwardAuth(asGateway('throttled-key'));
      const res = await forwardAuth(asGateway('throttled-key'));
      expect(res.status).toBe(429);
      expect(res.headers['retry-after']).toMatch(/^\d+$/);
      expect(res.headers['x-ratelimit-remaining']).toBe('0');
    });

    it('402s on spending routes for an exhausted owner', async () => {
      const res = await forwardAuth(asGateway('broke-key', 'POST', '/v1/query'));
      expect(res.status).toBe(402);
      expect(res.body).toMatchObject({ status: 402, title: 'Insufficient balance' }); // Issue #34 D1: a wallet problem
    });

    it('does NOT spend-gate read routes (an over-budget key can still read)', async () => {
      const res = await forwardAuth(asGateway('broke-key', 'GET', '/v1/channels'));
      expect(res.status).toBe(204);
    });

    it("treats POST /v1/chat as a 'query'-scoped route, not a write", async () => {
      // A read-only key is refused for the query scope (not the write scope) —
      // proving /v1/chat is classified as generative-read at the edge.
      const res = await forwardAuth(asGateway('read-only-key', 'POST', '/v1/chat'));
      expect(res.status).toBe(403);
      expect(res.body.detail).toContain("does not have the 'query' scope");
    });

    it('spend-gates POST /v1/chat (it burns tokens)', async () => {
      const res = await forwardAuth(asGateway('broke-key', 'POST', '/v1/chat'));
      expect(res.status).toBe(402);
      expect(res.body).toMatchObject({ status: 402, title: 'Insufficient balance' }); // Issue #34 D1: a wallet problem
    });

    it('spend-gates write routes, query-string intact', async () => {
      const res = await forwardAuth(asGateway('broke-key', 'POST', '/v1/channels/chan-a/sources?x=1'));
      expect(res.status).toBe(402);
    });
  });

  // -------------------------------------------------------------------------
  // Gateway trust mode on /v1
  // -------------------------------------------------------------------------

  describe('/v1 with V1_TRUST_GATEWAY_AUTH=true', () => {
    beforeEach(() => {
      process.env.V1_TRUST_GATEWAY_AUTH = 'true';
    });

    it('accepts gateway-injected principal headers and runs the controller', async () => {
      const res = await request(app).get('/v1/channels/chan-a').set(trustedHeaders());
      expect(res.status).toBe(200);
      expect(res.body.id).toBe('chan-a');
    });

    it('REJECTS forged principal headers without the shared secret (bypass attempt)', async () => {
      const { 'X-Gateway-Secret': _secret, ...forged } = trustedHeaders();
      const res = await request(app).get('/v1/channels/chan-a').set(forged);
      expect(res.status).toBe(401);
      expect(res.body.detail).toBe('Missing or invalid gateway credentials.');
    });

    it('REJECTS forged principal headers with a wrong secret', async () => {
      const res = await request(app).get('/v1/channels/chan-a')
        .set(trustedHeaders({ 'X-Gateway-Secret': 'guessed-wrong' }));
      expect(res.status).toBe(401);
    });

    it('does not fall back to direct X-API-Key auth in trust mode', async () => {
      const res = await request(app).get('/v1/channels/chan-a').set({ 'X-API-Key': 'valid-key' });
      expect(res.status).toBe(401);
    });

    it('401s on malformed principal headers (bad scope)', async () => {
      const res = await request(app).get('/v1/channels/chan-a')
        .set(trustedHeaders({ 'X-LLM-Scopes': 'query,admin' }));
      expect(res.status).toBe(401);
      expect(res.body.detail).toBe('Missing or malformed gateway principal headers.');
    });

    it('still enforces fine-grained channel authorization in the app', async () => {
      // chan-b is owned by the same user but NOT in the key's allowlist
      const res = await request(app).get('/v1/channels/chan-b').set(trustedHeaders());
      expect(res.status).toBe(403);
    });

    it('propagates the gateway correlation id into the problem instance', async () => {
      const res = await request(app).get('/v1/channels/chan-b')
        .set(trustedHeaders({ 'X-Request-Id': 'gw-abc-123' }));
      expect(res.status).toBe(403);
      expect(res.body.instance).toBe('gw-abc-123');
      expect(res.headers['x-request-id']).toBe('gw-abc-123');
    });

    it('generates a fresh id when the incoming X-Request-Id is malformed', async () => {
      const res = await request(app).get('/v1/channels/chan-b')
        .set(trustedHeaders({ 'X-Request-Id': 'bad id with spaces!!' }));
      expect(res.body.instance).toMatch(/^req_/);
    });
  });

  describe('/v1 with trust mode off (M1/M2 path preserved)', () => {
    it('authenticates via X-API-Key exactly as before', async () => {
      const res = await request(app).get('/v1/channels/chan-a').set({ 'X-API-Key': 'valid-key' });
      expect(res.status).toBe(200);
      expect(res.headers['x-ratelimit-remaining']).toBe('999');
    });

    it('ignores spoofed principal headers when trust mode is off', async () => {
      // Without the flag, headers alone must never authenticate anyone
      const { 'X-Gateway-Secret': _secret, ...forged } = trustedHeaders();
      const res = await request(app).get('/v1/channels/chan-a').set(forged);
      expect(res.status).toBe(401);
      expect(res.body.detail).toBe('Missing X-API-Key header.');
    });
  });
});
