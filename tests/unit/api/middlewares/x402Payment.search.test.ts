import { describe, it, expect, jest, beforeEach, afterEach, afterAll } from '@jest/globals';
import type { Request, Response, NextFunction } from 'express';
import { decodePaymentRequiredHeader } from '@x402/core/http';
import { validateDiscoveryExtension, validateDiscoveryExtensionSpec } from '@x402/extensions/bazaar';

/**
 * TC3 (TALKS_COLLECTION_PLAN.md §11.2.7): an unsigned keyless POST /v1/search/{slug}. The slug,
 * body and filters are checked first (404 / 503 / 400, never a 402); on a PUBLIC house collection
 * a filter that matches nothing is 200 answer:null, free, with no unit used; otherwise the search
 * is answered free while the client IP's allowance lasts, then the 402 at the public fee, whose
 * PAYMENT-REQUIRED header stays under 3 KiB with Bazaar. A PRIVATE house collection is a 402 at
 * once (the paid half then refuses a non-owner, x402PaidRequest.test).
 */

jest.mock('../../../../src/config/redis', () => ({ __esModule: true, getRedisClient: () => null }));
const mockChannelFindOne = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/db/models/Channel', () => ({ __esModule: true, default: { findOne: (...a: unknown[]) => mockChannelFindOne(...a) } }));
const mockVideoCount = jest.fn<(...a: unknown[]) => Promise<number>>();
jest.mock('../../../../src/db/models/Video', () => ({ __esModule: true, default: { count: (...a: unknown[]) => mockVideoCount(...a) } }));
const mockQuery = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/services/v1/v1QueryService', () => ({ __esModule: true, v1QueryService: { query: (...a: unknown[]) => mockQuery(...a) } }));
const UNIT = { callerKey: 'v1:free:ip:h:20261023', globalKey: 'v1:free:all:20261023' };
const mockConsumeFree = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/services/v1/publicAllowance', () => ({ __esModule: true, consumeFree: (...a: unknown[]) => mockConsumeFree(...a) }));
const mockResolve = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/services/search/adapters/talks', () => {
  const actual = jest.requireActual('../../../../src/services/search/adapters/talks') as typeof import('../../../../src/services/search/adapters/talks');
  return {
    __esModule: true,
    ...actual,
    talksAdapter: { ...actual.talksAdapter,
      // P1: the conference list comes from talk_metadata; here, a fake one with the seed's slugs
      validate: actual.createTalksAdapter(async () => actual.TALK_CONFERENCES.map(conference_slug => ({ conference_slug }))).validate, resolve: (...a: unknown[]) => mockResolve(...a), facets: async () => new Map() },
  };
});
jest.mock('../../../../src/api/middlewares/v1Auth', () => ({ __esModule: true, v1ApiKeyAuth: jest.fn() }));
jest.mock('../../../../src/api/middlewares/v1RateLimiter', () => ({ __esModule: true, v1RateLimiter: jest.fn() }));
jest.mock('../../../../src/api/middlewares/v1SpendPreGate', () => ({ __esModule: true, v1SpendPreGate: jest.fn() }));
jest.mock('../../../../src/services/programmaticApiKey/programmaticApiKeyService', () => ({ __esModule: true, VALID_SCOPES: ['read', 'write', 'query'] }));
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

import { x402Payment, resetX402PaymentForTests } from '../../../../src/api/middlewares/x402Payment';
import { resetX402ProtocolForTests } from '../../../../src/services/x402/x402Protocol';
import { x402Env, stubFacilitatorFetch, FetchCall, GATEWAY_SECRET } from '../../../helpers/x402Fixtures';

const TALKS = '4282d397-a7f1-4e9f-bd3a-cdb4fc81887f';
const ORIGINAL_ENV = { ...process.env };
const realFetch = globalThis.fetch;
afterAll(() => { globalThis.fetch = realFetch; });

const PUBLIC = { id: TALKS, userId: 'house', kind: 'collection', visibility: 'public' };
const ANSWER = { answer: 'a', citations: [], session_id: 'sess-1', usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0, fee_usd: '0.00', free: true } };
const RESTRICTION = { videoIds: ['v-1'], youtubeIds: ['aaaaaaaaaa1'] };

interface Out { status: number; body?: unknown; headers: Record<string, string>; next: boolean; nextError?: unknown }

async function run(path: string, body: unknown): Promise<Out> {
  const lower: Record<string, string> = { 'x-gateway-secret': GATEWAY_SECRET, 'x-llm-auth-mode': 'x402' };
  const req = {
    method: 'POST', path, originalUrl: `/v1${path}`, body, headers: lower, ip: '203.0.113.7', header: (n: string) => lower[n.toLowerCase()],
  } as unknown as Request;
  const out: Out = { status: 200, headers: {}, next: false };
  const res = {
    locals: {},
    setHeader: (k: string, v: string) => { out.headers[k] = v; },
    status(s: number) { out.status = s; return res; },
    type() { return res; },
    json(b: unknown) { out.body = b; return res; },
  } as unknown as Response;
  const next: NextFunction = (err?: unknown) => { out.next = true; out.nextError = err; };
  await x402Payment(req, res, next);
  return out;
}

let collection: Record<string, unknown>;
let calls: FetchCall[];
beforeEach(() => {
  jest.clearAllMocks();
  resetX402PaymentForTests();
  resetX402ProtocolForTests();
  process.env = { ...ORIGINAL_ENV, ...x402Env(), TALKS_COLLECTION_ID: TALKS };
  delete process.env.PRICE_PUBLIC_QUERY_USD;
  delete process.env.PRICE_QUERY_USD;
  calls = stubFacilitatorFetch();
  collection = { ...PUBLIC };
  mockChannelFindOne.mockImplementation(async () => collection);
  mockVideoCount.mockResolvedValue(488);
  mockConsumeFree.mockResolvedValue(UNIT);
  mockQuery.mockResolvedValue(ANSWER);
  mockResolve.mockResolvedValue(RESTRICTION);
});
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe('an unsigned search, before any price', () => {
  it('an unknown slug is 404, an unconfigured one 503: no 402, no unit', async () => {
    expect((await run('/search/nope', { question: 'q' })).nextError).toMatchObject({ status: 404 });
    delete process.env.TALKS_COLLECTION_ID;
    expect((await run('/search/talks', { question: 'q' })).nextError).toMatchObject({ status: 503 });
    expect(mockConsumeFree).not.toHaveBeenCalled();
  });

  it.each([
    ['an invalid filter (the 400 lists the conferences)', { question: 'q', filters: { conference: 'nope' } }],
    ['no question', { filters: { year: 2026 } }],
    ['session_id', { question: 'q', session_id: 's' }],
    ['a filter beside filters, not inside (R-a)', { question: 'q', conference: 'pycon-us' }],
    ['an unknown top-level field (R-a)', { question: 'q', colour: 'red' }],
  ])('%s is a 400 before any 402, public or private', async (_label, body) => {
    for (const visibility of ['public', 'private']) {
      collection = { ...PUBLIC, visibility };
      const out = await run('/search/talks', body);
      expect(out.nextError).toMatchObject({ status: 400 });
      expect(out.headers['PAYMENT-REQUIRED']).toBeUndefined();
    }
    expect(mockConsumeFree).not.toHaveBeenCalled();
    expect(mockQuery).not.toHaveBeenCalled();
  });
});

describe('an unsigned search of the PUBLIC house collection', () => {
  it('a filter that matches nothing: 200 answer:null, matched 0, free, no unit, no query, no payment headers', async () => {
    mockResolve.mockResolvedValue({ videoIds: [], youtubeIds: [] });
    const out = await run('/search/talks', { question: 'q', filters: { speaker: 'Nobody At All' } });
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ answer: null, citations: [], matched: 0, usage: { fee_usd: '0.00' } });
    expect(out.headers).toEqual({});
    expect(mockConsumeFree).not.toHaveBeenCalled();
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('within the IP allowance: answered free on the restricted collection query, no payment headers, no facilitator call', async () => {
    const out = await run('/search/talks', { question: 'What about evals?', filters: { conference: 'pycon-us' } });
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ answer: 'a', matched: 1 });
    expect(out.headers).toEqual({});
    expect(calls).toEqual([]);
    expect(mockConsumeFree).toHaveBeenCalledWith({ kind: 'ip', ip: '203.0.113.7' });
    expect(mockQuery).toHaveBeenCalledWith(expect.objectContaining({
      channel: PUBLIC, question: 'What about evals?', route: 'collection', restrictContentIds: ['v-1', 'aaaaaaaaaa1'],
      caller: { kind: 'anon', ip: '203.0.113.7', freeUnit: UNIT },
      principal: expect.objectContaining({ authMode: 'x402', keyId: 'x402', scopes: ['query'] }),
    }));
  });

  it('the allowance spent: the 402 at the public fee, with Bazaar, PAYMENT-REQUIRED under 3 KiB', async () => {
    mockConsumeFree.mockResolvedValue(null);
    const out = await run('/search/talks', { question: 'q' });
    expect(out.status).toBe(402);
    expect((out.body as { accepts: Record<string, unknown>[] }).accepts[0].amount).toBe('20000');
    const header = out.headers['PAYMENT-REQUIRED'];
    expect(header.length).toBeLessThan(3 * 1024);
    const decoded = decodePaymentRequiredHeader(header) as unknown as { resource: { url: string; description: string }; extensions: Record<string, { info: { input: Record<string, unknown> } }> };
    expect(decoded.resource.url).toBe('https://llmexpert.test/v1/search/talks');
    expect(decoded.resource.description).toContain('conference talks');
    expect(decoded).toEqual(out.body);
    const bazaar = decoded.extensions.bazaar as never;
    expect(validateDiscoveryExtension(bazaar)).toEqual({ valid: true });
    expect(validateDiscoveryExtensionSpec(bazaar)).toMatchObject({ valid: true });
    expect(decoded.extensions.bazaar.info.input).toMatchObject({ type: 'http', method: 'POST', bodyType: 'json' });
    expect(JSON.stringify(decoded.extensions.bazaar.info.input)).toContain('question');
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('not ready (no completed video): the 402, no unit consumed', async () => {
    mockVideoCount.mockResolvedValue(0);
    expect((await run('/search/talks', { question: 'q' })).status).toBe(402);
    expect(mockConsumeFree).not.toHaveBeenCalled();
  });
});

describe('an unsigned search of a PRIVATE house collection (§11.5)', () => {
  it('a 402 at the private fee; no unit, no query, not even for an empty match', async () => {
    collection = { ...PUBLIC, visibility: 'private' };
    process.env.PRICE_QUERY_USD = '0.05';
    mockResolve.mockResolvedValue({ videoIds: [], youtubeIds: [] });
    const out = await run('/search/talks', { question: 'q', filters: { year: 2026 } });
    expect(out.status).toBe(402);
    expect((out.body as { accepts: Record<string, unknown>[] }).accepts[0].amount).toBe('50000');
    expect(mockResolve).not.toHaveBeenCalled();
    expect(mockConsumeFree).not.toHaveBeenCalled();
    expect(mockQuery).not.toHaveBeenCalled();
  });
});
