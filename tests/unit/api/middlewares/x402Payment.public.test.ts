import { describe, it, expect, jest, beforeEach, afterEach, afterAll } from '@jest/globals';
import type { Request, Response, NextFunction } from 'express';

/**
 * TC1 §8.4: the keyless free branch of x402Payment. An unsigned query on a PUBLIC collection
 * with a completed video is answered free while the client IP's allowance lasts (no payment
 * headers); then the 402 is priced at the public fee. Private collections are unchanged.
 */

jest.mock('../../../../src/config/redis', () => ({ __esModule: true, getRedisClient: () => null }));
const mockChannelFindOne = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: { findOne: (...a: unknown[]) => mockChannelFindOne(...a) },
}));
const mockVideoCount = jest.fn<(...a: unknown[]) => Promise<number>>();
jest.mock('../../../../src/db/models/Video', () => ({
  __esModule: true,
  default: { count: (...a: unknown[]) => mockVideoCount(...a) },
}));
jest.mock('../../../../src/api/controllers/v1/v1CollectionController', () => ({
  __esModule: true,
  // The real validator is covered by the collection controller tests; this one keeps its contract.
  validateCollectionQueryBody: (body: Record<string, unknown>) => {
    if (typeof body?.query !== 'string' || !body.query) {
      const { problems } = jest.requireActual('../../../../src/api/middlewares/problemDetails') as typeof import('../../../../src/api/middlewares/problemDetails');
      throw problems.badRequest('Request body failed validation.', [{ field: 'query', message: 'query is required' }]);
    }
    return { query: body.query, ...(body.session_id !== undefined && { session_id: body.session_id }) };
  },
}));
const mockQuery = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/services/v1/v1QueryService', () => ({ __esModule: true, v1QueryService: { query: (...a: unknown[]) => mockQuery(...a) } }));
const UNIT = { callerKey: 'v1:free:ip:h:20261021', globalKey: 'v1:free:all:20261021' };
const mockConsumeFree = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/services/v1/publicAllowance', () => ({ __esModule: true, consumeFree: (...a: unknown[]) => mockConsumeFree(...a) }));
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

const ORIGINAL_ENV = { ...process.env };
const realFetch = globalThis.fetch;
afterAll(() => { globalThis.fetch = realFetch; });

const PUBLIC = { id: 'col-pub', userId: 'house', kind: 'collection', visibility: 'public' };
const PRIVATE = { id: 'col-priv', userId: 'house', kind: 'collection', visibility: 'private' };
const ANSWER = { answer: 'a', citations: [], session_id: 'sess-1', usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0, fee_usd: '0.00', free: true } };

interface Out { status: number; body?: unknown; headers: Record<string, string>; next: boolean; nextError?: unknown }

async function run(path: string, body: unknown, extra: Record<string, string> = {}): Promise<Out> {
  const lower: Record<string, string> = { 'x-gateway-secret': GATEWAY_SECRET, 'x-llm-auth-mode': 'x402', ...extra };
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

let calls: FetchCall[];
beforeEach(() => {
  jest.clearAllMocks();
  resetX402PaymentForTests();
  resetX402ProtocolForTests();
  process.env = { ...ORIGINAL_ENV, ...x402Env() };
  delete process.env.PRICE_PUBLIC_QUERY_USD;
  delete process.env.PRICE_QUERY_USD;
  calls = stubFacilitatorFetch();
  mockChannelFindOne.mockImplementation(async (opts: unknown) => ((opts as { where: { id: string } }).where.id === 'col-pub' ? PUBLIC : PRIVATE));
  mockVideoCount.mockResolvedValue(4);
  mockConsumeFree.mockResolvedValue(UNIT);
  mockQuery.mockResolvedValue(ANSWER);
});
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe('an unsigned query on a public collection', () => {
  it('is answered free while the IP allowance lasts: 200, no PAYMENT-REQUIRED, no PAYMENT-RESPONSE, no facilitator call', async () => {
    const out = await run('/collections/col-pub/query', { query: 'q' });
    expect(out.status).toBe(200);
    expect(out.body).toEqual(ANSWER);
    expect(out.headers).toEqual({});
    expect(calls).toEqual([]);
    expect(mockConsumeFree).toHaveBeenCalledWith({ kind: 'ip', ip: '203.0.113.7' });
    expect(mockQuery).toHaveBeenCalledWith(expect.objectContaining({
      channel: PUBLIC, question: 'q', route: 'collection', caller: { kind: 'anon', ip: '203.0.113.7', freeUnit: UNIT },
      principal: expect.objectContaining({ authMode: 'x402', keyId: 'x402', scopes: ['query'] }),
    }));
    expect(mockQuery.mock.calls[0][0]).not.toHaveProperty('sessionId');
  });

  it('allowance exhausted (or Redis down): the 402 at the public price, 20_000', async () => {
    mockConsumeFree.mockResolvedValue(null);
    const out = await run('/collections/col-pub/query', { query: 'q' });
    expect(out.status).toBe(402);
    expect((out.body as { accepts: Record<string, unknown>[] }).accepts[0].amount).toBe('20000');
    expect(out.headers['PAYMENT-REQUIRED']).toBeDefined();
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('the public 402 follows PRICE_PUBLIC_QUERY_USD', async () => {
    mockConsumeFree.mockResolvedValue(null);
    process.env.PRICE_PUBLIC_QUERY_USD = '0.03';
    const out = await run('/collections/col-pub/query', { query: 'q' });
    expect((out.body as { accepts: Record<string, unknown>[] }).accepts[0].amount).toBe('30000');
  });

  it('not ready (no completed video): today\'s 402, no unit consumed', async () => {
    mockVideoCount.mockResolvedValue(0);
    const out = await run('/collections/col-pub/query', { query: 'q' });
    expect(out.status).toBe(402);
    expect(mockConsumeFree).not.toHaveBeenCalled();
  });

  it('a bad body is a 400; session_id is a 400; neither consumes a unit', async () => {
    const bad = await run('/collections/col-pub/query', {});
    expect((bad.nextError as { status?: number }).status).toBe(400);
    const session = await run('/collections/col-pub/query', { query: 'q', session_id: 's' });
    expect(session.nextError).toMatchObject({ status: 400, detail: 'session_id is not supported on public collections.' });
    expect(mockConsumeFree).not.toHaveBeenCalled();
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('a failed query goes to the error handler (the service refunded the unit)', async () => {
    mockQuery.mockRejectedValue(new Error('kernel down'));
    const out = await run('/collections/col-pub/query', { query: 'q' });
    expect(out.nextError).toEqual(new Error('kernel down'));
  });
});

describe('private collections are unchanged', () => {
  it('the 402 at the private fee ($0.02 since Issue #16), no allowance consulted, no body validation', async () => {
    const out = await run('/collections/col-priv/query', {});
    expect(out.status).toBe(402);
    expect((out.body as { accepts: Record<string, unknown>[] }).accepts[0].amount).toBe('20000');
    expect(mockConsumeFree).not.toHaveBeenCalled();
    expect(mockVideoCount).not.toHaveBeenCalled();
  });
});
