import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import rateLimit from 'express-rate-limit';

/**
 * #51 (ISSUE_51_PUBLIC_TALKS_SEARCH_PAGE.md §1.3): POST /api/public/search/:slug and GET …/meta,
 * through the real router, searchService, v1QueryService and allowance code. Edges are mocked:
 * Redis is a small fake that runs the allowance Lua's semantics (so the real keys and limits are
 * exercised), the models, Auth0, the wallet and chat-copilot are mocks, and every event row is
 * captured.
 */

const TALKS = '4282d397-a7f1-4e9f-bd3a-cdb4fc81887f';
const PUBLIC = { id: TALKS, userId: 'house-owner', kind: 'collection', visibility: 'public', name: 'Conference Talks 2026' };

// ---- Redis: the counters, with the consume/refund Lua's semantics ----
const counters = new Map<string, number>();
let redisUp = true;
jest.mock('../../../src/config/redis', () => ({
  __esModule: true,
  getRedisClient: () => (redisUp ? fakeRedis : null),
}));
const fakeRedis = {
  async eval(script: string, _n: number, k1: string, k2: string, l1?: string, l2?: string) {
    if (script.includes("redis.call('INCR'")) {
      const c = (counters.get(k1) ?? 0) + 1;
      const g = (counters.get(k2) ?? 0) + 1;
      counters.set(k1, c);
      counters.set(k2, g);
      if (c > Number(l1) || g > Number(l2)) {
        counters.set(k1, c - 1);
        counters.set(k2, g - 1);
        return 0;
      }
      return 1;
    }
    for (const k of [k1, k2]) if ((counters.get(k) ?? 0) > 0) counters.set(k, counters.get(k)! - 1);
    return 1;
  },
  async mget(...keys: string[]) {
    return keys.map(k => (counters.has(k) ? String(counters.get(k)) : null));
  },
};

// ---- models, auth, wallet, chat-copilot ----
const mockChannelFindOne = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: { findOne: (...a: unknown[]) => mockChannelFindOne(...a), update: () => Promise.resolve([0]) },
}));
jest.mock('../../../src/db/models/Widget', () => ({ __esModule: true, default: { findOne: () => Promise.resolve(null) } }));
jest.mock('../../../src/db/models/Video', () => ({ __esModule: true, default: { findAll: () => Promise.resolve([]) } }));
const mockUserFindOne = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../src/db/models/User', () => ({ __esModule: true, default: { findOne: (...a: unknown[]) => mockUserFindOne(...a) } }));
const mockVerify = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../src/services/auth/auth0Service', () => ({ __esModule: true, auth0Service: { verifyAccessToken: (...a: unknown[]) => mockVerify(...a) } }));
jest.mock('../../../src/config/db', () => ({
  __esModule: true,
  default: { transaction: (cb: (t: unknown) => unknown) => Promise.resolve(cb({ id: 'tx' })) },
}));
jest.mock('../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
const mockExecute = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../src/services/widget/widgetService', () => ({
  __esModule: true,
  widgetService: {
    getCachedSession: () => Promise.resolve(undefined),
    createChannelSession: () => Promise.resolve({ id: 'sess-1', widgetId: `v1:${TALKS}` }),
    executeQuery: (...a: unknown[]) => mockExecute(...a),
  },
}));
const mockDebitUsd = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../src/services/billing/tokenTrackingService', () => {
  class InsufficientBalanceError extends Error {}
  return {
    __esModule: true,
    InsufficientBalanceError,
    tokenTrackingService: { debitUsd: (...a: unknown[]) => mockDebitUsd(...a), broadcastBalanceUpdate: () => Promise.resolve() },
  };
});
const mockCheckBudget = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockRecordSpend = jest.fn<(...a: unknown[]) => Promise<void>>();
jest.mock('../../../src/services/programmaticApiKey/costGovernance', () => ({
  __esModule: true,
  checkQueryBudget: (...a: unknown[]) => mockCheckBudget(...a),
  recordSpendInRedis: (...a: unknown[]) => mockRecordSpend(...a),
  budgetDenialProblem: (result: { requiredUsdMicros?: number | null; balanceUsdMicros?: number }, extensions?: Record<string, unknown>) => {
    const { problems } = jest.requireActual('../../../src/api/middlewares/problemDetails') as typeof import('../../../src/api/middlewares/problemDetails');
    return problems.insufficientBalance({ requiredUsdMicros: result.requiredUsdMicros ?? null, balanceUsdMicros: result.balanceUsdMicros ?? 0 }, extensions);
  },
}));
const events: Array<Record<string, unknown>> = [];
jest.mock('../../../src/services/v1/publicQueryEvents', () => ({
  __esModule: true,
  recordPublicQueryEvent: async (e: Record<string, unknown>) => { events.push(e); },
}));
// The talks adapter's SQL is faked; its validation is the real one.
const mockResolve = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockSummary = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../src/services/search/adapters/talks', () => {
  const actual = jest.requireActual('../../../src/services/search/adapters/talks') as typeof import('../../../src/services/search/adapters/talks');
  return {
    __esModule: true,
    ...actual,
    talksAdapter: {
      ...actual.talksAdapter,
      // P1: the conference list comes from talk_metadata; here, a fake one with the seed's slugs
      validate: actual.createTalksAdapter(async () => actual.TALK_CONFERENCES.map(conference_slug => ({ conference_slug }))).validate,
      resolve: (...a: unknown[]) => mockResolve(...a),
      facets: async () => new Map([['aaaaaaaaaa1', { conference: 'PyCon US', conference_slug: 'pycon-us', year: 2026, speakers: ['Ada Lovelace'], event_label: null }]]),
      summary: (...a: unknown[]) => mockSummary(...a),
    },
  };
});
// The production limiter skips under NODE_ENV=test; the 429 test passes a real one.
jest.mock('../../../src/api/middlewares/widgetRateLimiter', () => ({
  __esModule: true,
  createCustomRateLimiter: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import { createPublicSearchRouter } from '../../../src/api/routes/publicSearchRoutes';
import { resetPublicSearchCacheForTests, youtubeIdOf } from '../../../src/api/controllers/publicSearchController';
import { ipHash, utcDay } from '../../../src/services/v1/publicAllowance';
import { expectStatus } from '../../helpers/expectStatus';

const ORIGINAL_ENV = { ...process.env };
const IP = '203.0.113.7';
const day = utcDay();

function app(limiter?: express.RequestHandler) {
  const a = express();
  a.set('trust proxy', 'loopback'); // supertest connects over loopback; X-Forwarded-For is then the client
  a.use(express.json());
  a.use('/api/public/search', createPublicSearchRouter(limiter ?? ((_req, _res, next) => next())));
  return a;
}
const anon = (a = app()) => ({
  search: (body: unknown) => request(a).post('/api/public/search/talks').set('X-Forwarded-For', IP).send(body as object),
  meta: () => request(a).get('/api/public/search/talks/meta').set('X-Forwarded-For', IP),
});
const signedIn = (a = app()) => ({
  search: (body: unknown) => request(a).post('/api/public/search/talks').set('X-Forwarded-For', IP).set('Authorization', 'Bearer good').send(body as object),
  meta: () => request(a).get('/api/public/search/talks/meta').set('X-Forwarded-For', IP).set('Authorization', 'Bearer good'),
});

const ANSWER = {
  answer: 'Evals first.',
  sources: [{
    documentId: 'content_aaaaaaaaaa1_003', title: 'Evals', relevanceScore: 0.9,
    snippet: 'Content: Evals in practice\nURL: https://www.youtube.com/watch?v=aaaaaaaaaa1\nType: youtube\nSegment: 61.2 - 90\n\nA passage long enough to be cited as a substantive snippet here.',
  }],
  usage: { promptTokens: 10, completionTokens: 5 },
};

beforeEach(() => {
  jest.clearAllMocks();
  counters.clear();
  events.length = 0;
  redisUp = true;
  resetPublicSearchCacheForTests();
  process.env = { ...ORIGINAL_ENV, TALKS_COLLECTION_ID: TALKS };
  for (const k of ['PUBLIC_FREE_QUERIES_WEB_PER_IP_DAY', 'PUBLIC_FREE_QUERIES_WEB_GLOBAL_DAY', 'PUBLIC_FREE_QUERIES_PER_USER_DAY', 'PUBLIC_FREE_QUERIES_PER_IP_DAY', 'PUBLIC_FREE_QUERIES_GLOBAL_DAY', 'PRICE_QUERY_USD', 'PRICE_PUBLIC_QUERY_USD']) delete process.env[k];
  mockChannelFindOne.mockResolvedValue(PUBLIC);
  mockExecute.mockResolvedValue(ANSWER);
  mockResolve.mockResolvedValue(null);
  mockSummary.mockResolvedValue({ count: 488, tagline: 'Ask the 2026 conference talks', conferences: [{ slug: 'pycon-us', label: 'PyCon US', count: 40 }], years: [2026] });
  mockVerify.mockImplementation(async (token: unknown) => {
    if (token !== 'good') throw new Error('jwt malformed');
    return { sub: 'auth0|u1', email: 'u1@example.invalid' };
  });
  mockUserFindOne.mockResolvedValue({ id: 'user-1' });
  mockDebitUsd.mockResolvedValue({ usdMicros: 20_000 });
  mockCheckBudget.mockResolvedValue({ allowed: true });
});
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe('anonymous search (the web allowance)', () => {
  it('is answered free on the web allowance: the /v1 answer shape, youtube_id and thumbnail, the allowance left, a web/anon/free event', async () => {
    const res = await anon().search({ question: 'What about evals?' });
    expectStatus(res, 200);
    expect(res.body).toMatchObject({ answer: 'Evals first.', matched: null, allowance: { kind: 'anon', limit: 10, remaining: 9 } });
    expect(res.body.citations[0]).toMatchObject({
      source_id: 'aaaaaaaaaa1',
      locator: { url: 'https://www.youtube.com/watch?v=aaaaaaaaaa1&t=61', start_seconds: 61.2 },
      facets: { conference: 'PyCon US' },
      youtube_id: 'aaaaaaaaaa1',
      thumbnail_url: 'https://i.ytimg.com/vi/aaaaaaaaaa1/mqdefault.jpg',
    });
    expect(events).toEqual([expect.objectContaining({ collectionId: TALKS, callerKind: 'anon', outcome: 'free', source: 'web', userId: null, apiKeyId: null })]);
    expect(counters.get(`v1:free:web:ip:${ipHash(IP)}:${day}`)).toBe(1);
    expect(counters.get(`v1:free:web:all:${day}`)).toBe(1);
    expect(mockDebitUsd).not.toHaveBeenCalled();
  });

  it('the 11th search is a 402 sign-in prompt: no PAYMENT-REQUIRED, no accepts, a refused event; the API allowance untouched', async () => {
    const client = anon();
    for (let i = 0; i < 10; i++) expectStatus((await client.search({ question: `q${i}` })), 200);
    const res = await client.search({ question: 'one more' });
    expectStatus(res, 402);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.headers['payment-required']).toBeUndefined();
    expect(res.body).not.toHaveProperty('accepts');
    expect(res.body).toMatchObject({
      type: expect.stringMatching(/\/web-allowance$/), code: 'web_allowance_reached', limit: 10,
      sign_in_url: '/api/auth/login?returnTo=%2Ftalks', resets_at: expect.stringMatching(/T00:00:00\.000Z$/),
    });
    expect(events.at(-1)).toMatchObject({ callerKind: 'anon', outcome: 'refused', source: 'web', feeUsdMicros: 0 });
    expect(mockExecute).toHaveBeenCalledTimes(10);
    // The /v1 keyless allowance (v1:free:ip / v1:free:all) is never touched by the page.
    expect([...counters.keys()].filter(k => k.startsWith('v1:free:ip:') || k.startsWith('v1:free:all:'))).toEqual([]);
  });

  it('the global web cap refuses every IP once reached', async () => {
    process.env.PUBLIC_FREE_QUERIES_WEB_GLOBAL_DAY = '2';
    const a = app();
    for (const ip of ['198.51.100.1', '198.51.100.2']) {
      expectStatus((await request(a).post('/api/public/search/talks').set('X-Forwarded-For', ip).send({ question: 'q' })), 200);
    }
    const third = await request(a).post('/api/public/search/talks').set('X-Forwarded-For', '198.51.100.3').send({ question: 'q' });
    expectStatus(third, 402);
    expect(third.body.code).toBe('web_allowance_reached');
  });

  it('#52: Redis unable to tell is a 503 with Retry-After, not the sign-in prompt: nothing asked, no event, no key', async () => {
    redisUp = false;
    const res = await anon().search({ question: 'q' });
    expectStatus(res, 503);
    expect(res.headers['retry-after']).toBe('10');
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.body).toMatchObject({
      type: expect.stringMatching(/\/web-allowance-unavailable$/), code: 'web_allowance_unavailable',
      title: 'Search is briefly unavailable', detail: 'Try again in a moment.',
    });
    expect(res.body).not.toHaveProperty('sign_in_url');
    expect(mockExecute).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    expect(counters.size).toBe(0);
  });

  it('#52: a Redis error on the consume is the same 503; a real 0 grant is still the 402', async () => {
    const original = fakeRedis.eval;
    fakeRedis.eval = async () => { throw new Error('connection is closed'); };
    try {
      const res = await anon().search({ question: 'q' });
      expectStatus(res, 503);
      expect(res.body.code).toBe('web_allowance_unavailable');
      expect(events).toEqual([]);
    } finally {
      fakeRedis.eval = original;
    }
    process.env.PUBLIC_FREE_QUERIES_WEB_PER_IP_DAY = '0';
    const exhausted = await anon().search({ question: 'q' });
    expectStatus(exhausted, 402);
    expect(exhausted.body.code).toBe('web_allowance_reached');
  });

  it('a failed answer gives the unit back', async () => {
    mockExecute.mockRejectedValueOnce(new Error('chat-copilot down'));
    expectStatus((await anon().search({ question: 'q' })), 500);
    expect(counters.get(`v1:free:web:ip:${ipHash(IP)}:${day}`)).toBe(0);
    expect(events.at(-1)).toMatchObject({ outcome: 'failed', source: 'web' });
  });

  it('a filter that matches nothing: 200 answer:null, matched 0, no unit and no event', async () => {
    mockResolve.mockResolvedValue({ videoIds: [], youtubeIds: [] });
    const res = await anon().search({ question: 'q', filters: { speaker: 'Nobody' } });
    expectStatus(res, 200);
    expect(res.body).toMatchObject({ answer: null, citations: [], matched: 0, allowance: { remaining: 10 } });
    expect(counters.size).toBe(0);
    expect(events).toEqual([]);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('a filtered search restricts the query and reports matched', async () => {
    mockResolve.mockResolvedValue({ videoIds: ['v-1'], youtubeIds: ['aaaaaaaaaa1'] });
    const res = await anon().search({ question: 'q', filters: { conference: 'pycon-us' } });
    expect(res.body.matched).toBe(1);
    expect(mockExecute).toHaveBeenCalledWith(expect.objectContaining({ contentIds: ['v-1', 'aaaaaaaaaa1'] }));
  });

  it('a private house collection: 403 for an anonymous visitor, nothing consumed', async () => {
    mockChannelFindOne.mockResolvedValue({ ...PUBLIC, visibility: 'private' });
    const res = await anon().search({ question: 'q' });
    expectStatus(res, 403);
    expect(counters.size).toBe(0);
  });
});

describe('signed-in search (the account)', () => {
  it('uses the account allowance first: free, a web/key/free event with the user, never a key spend', async () => {
    const res = await signedIn().search({ question: 'q' });
    expectStatus(res, 200);
    expect(res.body.allowance).toEqual({ kind: 'account', limit: 20, remaining: 19 });
    expect(events).toEqual([expect.objectContaining({ callerKind: 'key', userId: 'user-1', outcome: 'free', source: 'web', apiKeyId: null })]);
    expect(counters.get(`v1:free:u:user-1:${day}`)).toBe(1);
    expect(mockDebitUsd).not.toHaveBeenCalled();
    expect(mockCheckBudget).not.toHaveBeenCalled(); // the free unit was there: no wallet check
  });

  it('after the account allowance, $0.02 from the wallet: web/key/paid, no api_key_id, no Redis key spend', async () => {
    process.env.PUBLIC_FREE_QUERIES_PER_USER_DAY = '0';
    const res = await signedIn().search({ question: 'q' });
    expectStatus(res, 200);
    expect(mockCheckBudget).toHaveBeenCalledWith(expect.objectContaining({ authMode: 'web', ownerUserId: 'user-1', keyId: 'web' }), 20_000);
    expect(mockDebitUsd).toHaveBeenCalledTimes(1);
    expect(mockDebitUsd.mock.calls[0][0]).toBe('user-1');
    expect(mockDebitUsd.mock.calls[0][1]).toBe(20_000);
    expect(mockDebitUsd.mock.calls[0][3]).toBeNull(); // attributedKeyId: no key row
    expect(mockRecordSpend).not.toHaveBeenCalled();
    expect(events).toEqual([expect.objectContaining({ callerKind: 'key', outcome: 'paid', feeUsdMicros: 20_000, source: 'web' })]);
    expect(res.body.usage.fee_usd).toBe('0.02');
  });

  it('an empty wallet: 402 insufficient balance with the top-up link, nothing debited or asked, a refused event', async () => {
    process.env.PUBLIC_FREE_QUERIES_PER_USER_DAY = '0';
    mockCheckBudget.mockResolvedValue({ allowed: false, reason: 'wallet_exhausted', requiredUsdMicros: 20_000, balanceUsdMicros: 0 });
    const res = await signedIn().search({ question: 'q' });
    expectStatus(res, 402);
    expect(res.body).toMatchObject({ title: 'Insufficient balance', balance_usd: '0.00', top_up_url: '/settings/billing' });
    expect(res.headers['payment-required']).toBeUndefined();
    expect(mockDebitUsd).not.toHaveBeenCalled();
    expect(mockExecute).not.toHaveBeenCalled();
    expect(events).toEqual([expect.objectContaining({ callerKind: 'key', userId: 'user-1', outcome: 'refused', source: 'web' })]);
  });

  it('an invalid or expired Bearer is 401, never answered as anonymous', async () => {
    for (const header of ['Bearer bad', 'Basic abc', 'Bearer ']) {
      const res = await request(app()).post('/api/public/search/talks').set('Authorization', header).send({ question: 'q' });
      expectStatus(res, 401);
      expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    }
    mockUserFindOne.mockResolvedValue(null);
    expectStatus((await signedIn().search({ question: 'q' })), 401);
    expect(mockExecute).not.toHaveBeenCalled();
    expect(counters.size).toBe(0);
  });
});

describe('validation and routing', () => {
  it.each([
    ['an unknown slug', '/api/public/search/nope', { question: 'q' }, 404],
    ['an unknown top-level field', '/api/public/search/talks', { question: 'q', conference: 'pycon-us' }, 400],
    ['no question', '/api/public/search/talks', {}, 400],
    ['an unknown conference', '/api/public/search/talks', { question: 'q', filters: { conference: 'nope' } }, 400],
    ['session_id', '/api/public/search/talks', { question: 'q', session_id: 's' }, 400],
  ])('%s → %i, before any allowance is spent', async (_label, path, body, status) => {
    const res = await request(app()).post(path).set('X-Forwarded-For', IP).send(body);
    expectStatus(res, status);
    expect(counters.size).toBe(0);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('an unconfigured search is 503', async () => {
    delete process.env.TALKS_COLLECTION_ID;
    expectStatus((await anon().search({ question: 'q' })), 503);
  });

  it('the per-IP rate limiter runs first: 429 before any work', async () => {
    const limited = app(rateLimit({ windowMs: 60_000, max: 1, standardHeaders: true, legacyHeaders: false }));
    expectStatus((await anon(limited).search({ question: 'q' })), 200);
    const res = await anon(limited).search({ question: 'q' });
    expectStatus(res, 429);
    expect(mockExecute).toHaveBeenCalledTimes(1);
  });

  it('an unknown path under the route is a problem+json 404', async () => {
    const res = await request(app()).get('/api/public/search/talks/other');
    expectStatus(res, 404);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
  });
});

describe('GET /:slug/meta', () => {
  it('the summary, example questions, filters and the visitor\'s allowance; no cache for the allowance', async () => {
    const res = await anon().meta();
    expectStatus(res, 200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({
      slug: 'talks', title: 'Conference Talks 2026', count: 488, tagline: 'Ask the 2026 conference talks',
      conferences: [{ slug: 'pycon-us', label: 'PyCon US', count: 40 }], years: [2026],
      allowance: { kind: 'anon', limit: 10, remaining: 10 }, sign_in_url: '/api/auth/login?returnTo=%2Ftalks', signed_in: false,
    });
    expect(res.body.example_questions).toHaveLength(4);
    expect(res.body.filters.map((f: { name: string }) => f.name)).toEqual(['conference', 'year', 'speaker']);
    expect(mockSummary).toHaveBeenCalledWith(TALKS);
  });

  it('signed in: the account allowance', async () => {
    const res = await signedIn().meta();
    expect(res.body).toMatchObject({ allowance: { kind: 'account', limit: 20, remaining: 20 }, signed_in: true });
  });

  it('the summary is cached for a minute (one adapter query for many visitors)', async () => {
    await anon().meta();
    await anon().meta();
    await signedIn().meta();
    expect(mockSummary).toHaveBeenCalledTimes(1);
  });

  it('#52: with Redis unable to tell, the allowance is remaining null ("unknown"), not 0', async () => {
    redisUp = false;
    expect((await anon().meta()).body.allowance).toEqual({ kind: 'anon', limit: 10, remaining: null });
    expect((await signedIn().meta()).body.allowance).toEqual({ kind: 'account', limit: 20, remaining: null });
  });

  it('a summary failure is 503; an unknown slug 404', async () => {
    mockSummary.mockRejectedValue(new Error('db down'));
    expectStatus((await anon().meta()), 503);
    expectStatus((await request(app()).get('/api/public/search/nope/meta')), 404);
  });
});

describe('youtubeIdOf', () => {
  it.each([
    ['https://www.youtube.com/watch?v=aaaaaaaaaa1&t=61', 'aaaaaaaaaa1'],
    ['https://youtu.be/aaaaaaaaaa1', 'aaaaaaaaaa1'],
    ['https://www.youtube.com/watch?v=short', null],
    ['not a url', null],
    [undefined, null],
  ])('%s → %s', (url, id) => {
    expect(youtubeIdOf(url)).toBe(id);
  });
});
