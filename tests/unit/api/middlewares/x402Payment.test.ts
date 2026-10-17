import { describe, it, expect, jest, beforeEach, afterEach, afterAll } from '@jest/globals';
import type { Request, Response, NextFunction } from 'express';
import { decodePaymentRequiredHeader } from '@x402/core/http';

/**
 * T3-P2: the x402Payment middleware, offline. The facilitator is a fetch stub that only
 * answers /supported; any verify or settle call would throw ("unexpected outbound call"),
 * and the call log is asserted. Payments are signed by a throwaway in-memory account.
 */

const mockQuote = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockChannelFindOne = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockWarn = jest.fn();
jest.mock('../../../../src/services/ingest/ingestJobService', () => ({
  __esModule: true,
  ingestJobService: { quote: (...a: unknown[]) => mockQuote(...a) },
}));
jest.mock('../../../../src/api/controllers/v1/v1CollectionController', () => ({
  __esModule: true,
  // The real sourceInput is covered by the collection controller tests.
  sourceInput: (body: unknown) => ({ ...(body as object) }),
}));
jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: { findOne: (...a: unknown[]) => mockChannelFindOne(...a) },
}));
jest.mock('../../../../src/api/middlewares/v1Auth', () => ({ __esModule: true, v1ApiKeyAuth: jest.fn() }));
jest.mock('../../../../src/api/middlewares/v1RateLimiter', () => ({ __esModule: true, v1RateLimiter: jest.fn() }));
jest.mock('../../../../src/api/middlewares/v1SpendPreGate', () => ({ __esModule: true, v1SpendPreGate: jest.fn() }));
jest.mock('../../../../src/services/programmaticApiKey/programmaticApiKeyService', () => ({
  __esModule: true,
  VALID_SCOPES: ['read', 'write', 'query'],
}));
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: (...a: unknown[]) => mockWarn(...a), error: jest.fn() },
}));

import { x402Payment, resetX402PaymentForTests, X402_QUOTE_PRINCIPAL } from '../../../../src/api/middlewares/x402Payment';
import { resetX402ProtocolForTests } from '../../../../src/services/x402/x402Protocol';
import { x402Env, stubFacilitatorFetch, signedPayment, FetchCall, GATEWAY_SECRET, PAY_TO } from '../../../helpers/x402Fixtures';

const QUOTE = {
  quote_id: 'qt_AbCdEfGhIjKlMnOpQrStUvWx', videos_accepted: 2, videos_already_in_collection: 0, videos_rejected: 0,
  billed_minutes: 12, price_usd_micros: 316_000, price_usd: '0.316', lines: [], rejected: [], expires_at: '2026-10-17T20:15:00.000Z',
};
const ORIGINAL_ENV = { ...process.env };
const realFetch = globalThis.fetch;
afterAll(() => { globalThis.fetch = realFetch; });

interface Out { status: number; body?: unknown; headers: Record<string, string>; type?: string; next: boolean; nextError?: unknown; req: Request }

function x402Headers(extra: Record<string, string> = {}): Record<string, string> {
  return { 'x-gateway-secret': GATEWAY_SECRET, 'x-llm-auth-mode': 'x402', ...extra };
}

async function run(method: string, path: string, headers: Record<string, string>, body: unknown = {}): Promise<Out> {
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;
  const req = { method, path, originalUrl: `/v1${path}`, body, headers: lower, header: (n: string) => lower[n.toLowerCase()] } as unknown as Request;
  const out: Out = { status: 200, headers: {}, next: false, req };
  const res = {
    locals: {},
    setHeader: (k: string, v: string) => { out.headers[k] = v; },
    status(s: number) { out.status = s; return res; },
    type(t: string) { out.type = t; return res; },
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
  calls = stubFacilitatorFetch();
  mockQuote.mockImplementation(async () => ({ ...QUOTE }));
  mockChannelFindOne.mockImplementation(async () => ({ id: 'col-1', kind: 'collection' }));
});
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe('inert unless the x402 route sent it', () => {
  it.each([
    ['flag off', { X402_ENABLED: 'false' }, x402Headers()],
    ['no gateway secret', {}, { 'x-llm-auth-mode': 'x402' }],
    ['wrong gateway secret', {}, x402Headers({ 'x-gateway-secret': 'nope' })],
    ['no auth-mode header (the keyed route)', {}, { 'x-gateway-secret': GATEWAY_SECRET, 'x-api-key': 'llm_live_x_y' }],
    ['another auth mode', {}, x402Headers({ 'x-llm-auth-mode': 'api_key' })],
  ] as [string, Record<string, string>, Record<string, string>][])('%s -> next(), no pricing, no outbound call', async (_label, env, headers) => {
    Object.assign(process.env, env);
    const out = await run('POST', '/transcribe', headers, { url: 'https://youtu.be/aaaaaaaaaaa' });
    expect(out.next).toBe(true);
    expect(out.nextError).toBeUndefined();
    expect(mockQuote).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });
});

describe('configuration problems', () => {
  it('503 with fixed text before any outbound call; logged once per cause', async () => {
    delete process.env.X402_PAY_TO;
    const first = await run('POST', '/transcribe', x402Headers(), {});
    const second = await run('POST', '/transcribe', x402Headers(), {});
    expect(first.status).toBe(503);
    expect(first.type).toBe('application/problem+json');
    expect(first.body).toMatchObject({ detail: 'x402 is not configured: X402_PAY_TO is missing or not a 0x address' });
    expect(second.status).toBe(503);
    expect(calls).toHaveLength(0);
    expect(mockQuote).not.toHaveBeenCalled();
    const lines = mockWarn.mock.calls.map(c => String(c[0])).filter(l => l.includes('x402-not-configured'));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({ event: 'x402-not-configured', cause: 'config', category: 'no-pay-to' });
  });

  it('a /supported failure is a 503, not a 402 without requirements', async () => {
    const consoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      calls = stubFacilitatorFetch({ supported: () => ({ status: 500, body: { error: 'SYNTHETIC_PRIVATE_DIAGNOSTIC' } }) });
      const out = await run('POST', '/transcribe', x402Headers(), { url: 'https://youtu.be/aaaaaaaaaaa' });
      expect(out.status).toBe(503);
      expect(out.body).toMatchObject({ detail: 'x402 facilitator unavailable; retry shortly' });
      expect(JSON.stringify([consoleWarn.mock.calls, mockWarn.mock.calls, out.body])).not.toContain('SYNTHETIC_PRIVATE_DIAGNOSTIC');
    } finally {
      consoleWarn.mockRestore();
    }
  });
});

describe('the unpaid 402 (price discovery)', () => {
  it('transcribe: 402 with the quote micros, extra.quote_id and PAYMENT-REQUIRED == the body', async () => {
    const out = await run('POST', '/transcribe', x402Headers(), { url: 'https://youtu.be/aaaaaaaaaaa' });

    expect(out.status).toBe(402);
    expect(mockQuote).toHaveBeenCalledWith(expect.objectContaining({ authMode: 'x402', keyId: 'x402', ownerUserId: '' }), null, { url: 'https://youtu.be/aaaaaaaaaaa' });
    const body = out.body as { x402Version: number; resource: { url: string }; accepts: Record<string, unknown>[] };
    expect(body.x402Version).toBe(2);
    expect(body.resource.url).toBe('https://llmexpert.test/v1/transcribe'); // origin from config + the path hit
    expect(body.accepts).toEqual([expect.objectContaining({
      scheme: 'exact', network: 'eip155:84532', amount: '316000', payTo: PAY_TO, maxTimeoutSeconds: 120,
      extra: { name: 'USDC', version: '2', quote_id: QUOTE.quote_id, quote_expires_at: QUOTE.expires_at },
    })]);
    expect(decodePaymentRequiredHeader(out.headers['PAYMENT-REQUIRED'])).toEqual(out.body);
    // price discovery is not logged; the only outbound call is the one-time /supported
    expect(mockWarn).not.toHaveBeenCalled();
    expect(calls.map(c => c.url)).toEqual(['https://x402.org/facilitator/supported']);
  });

  it('collection query: 402 with the flat fee, no quote fields; nothing priced by YouTube', async () => {
    const out = await run('POST', '/collections/col-1/query', x402Headers(), { query: 'q' });
    expect(out.status).toBe(402);
    const accept = (out.body as { accepts: Record<string, unknown>[] }).accepts[0];
    expect(accept.amount).toBe('50000'); // pricingService default query fee: $0.05
    expect(accept.extra).toEqual({ name: 'USDC', version: '2' });
    expect(mockQuote).not.toHaveBeenCalled();
  });

  it('collection query: 404 for a missing collection, a plain channel, or a malformed id', async () => {
    // Pricing errors go to the v1 problem handler (next(err)), like any controller's.
    mockChannelFindOne.mockImplementationOnce(async () => null);
    expect(((await run('POST', '/collections/nope/query', x402Headers(), {})).nextError as { status?: number }).status).toBe(404);
    mockChannelFindOne.mockImplementationOnce(async () => ({ id: 'ch-1', kind: 'channel' }));
    expect(((await run('POST', '/collections/ch-1/query', x402Headers(), {})).nextError as { status?: number }).status).toBe(404);
    mockChannelFindOne.mockImplementationOnce(async () => { throw new Error('invalid input syntax for type uuid'); });
    const out = await run('POST', '/collections/x/query', x402Headers(), {});
    expect(out.next).toBe(true);
    expect((out.nextError as { status?: number }).status).toBe(404);
  });

  it('a quote validation error is the normal 400 problem (passed to the v1 error handler)', async () => {
    const problem = Object.assign(new Error('bad'), { name: 'ProblemError', status: 400 });
    mockQuote.mockImplementationOnce(async () => { throw problem; });
    const out = await run('POST', '/transcribe', x402Headers(), {});
    expect(out.nextError).toBe(problem);
  });

  it('nothing billable -> 400; quote cache down (no quote_id) -> 503, never an unbound 402', async () => {
    mockQuote.mockImplementationOnce(async () => ({ ...QUOTE, price_usd_micros: 0 }));
    const zero = await run('POST', '/transcribe', x402Headers(), {});
    expect((zero.nextError as { status?: number }).status).toBe(400);
    mockQuote.mockImplementationOnce(async () => ({ ...QUOTE, quote_id: null }));
    const unbound = await run('POST', '/transcribe', x402Headers(), {});
    expect((unbound.nextError as { status?: number }).status).toBe(503);
  });
});

describe('ineligible paths (R11)', () => {
  it.each([['GET', '/jobs/job-1'], ['GET', '/videos/abcdefghijk/transcript'], ['POST', '/collections'], ['POST', '/query'], ['GET', '/usage'],
    ['GET', '/transcribe'], ['GET', '/collections/col-1/query'], ['POST', '/collections/col-1/sources']])(
    '%s %s: 401 without a token',
    async (method, path) => {
      const out = await run(method, path, x402Headers());
      expect(out.status).toBe(401);
      expect(out.body).toMatchObject({ detail: 'This endpoint needs an API key or a collection token.' });
      expect(out.next).toBe(false);
    }
  );

  it('with a bearer ct_ token: passes to v1EdgeAuth (free reads)', async () => {
    const out = await run('GET', '/jobs/job-1', x402Headers({ authorization: `Bearer ct_${'A'.repeat(43)}` }));
    expect(out.next).toBe(true);
    expect(out.nextError).toBeUndefined();
  });

  it('a query-string token is not a token (R13): 401', async () => {
    const out = await run('GET', '/jobs/job-1?collection_token=ct_x', x402Headers());
    expect(out.status).toBe(401);
  });
});

describe('a signed request (P2: no settle path)', () => {
  it('malformed PAYMENT-SIGNATURE -> 400', async () => {
    const out = await run('POST', '/transcribe', x402Headers({ 'payment-signature': 'garbage' }), { url: 'https://youtu.be/aaaaaaaaaaa' });
    expect(out.status).toBe(400);
    expect(out.body).toMatchObject({ detail: 'PAYMENT-SIGNATURE is not a valid x402 payment.' });
  });

  it('well-formed -> 501, req.x402 populated for P3, and NO verify or settle call', async () => {
    const unpaid = await run('POST', '/transcribe', x402Headers(), { url: 'https://youtu.be/aaaaaaaaaaa' });
    const { header } = await signedPayment(unpaid.body as never);

    const out = await run('POST', '/transcribe', x402Headers({ 'payment-signature': header }), { url: 'https://youtu.be/aaaaaaaaaaa' });

    expect(out.status).toBe(501);
    expect(out.body).toMatchObject({ detail: 'x402 settlement is not enabled on this deployment.' });
    expect(out.req.x402).toMatchObject({
      resourceUrl: 'https://llmexpert.test/v1/transcribe',
      quote: expect.objectContaining({ quote_id: QUOTE.quote_id }),
      requirements: expect.objectContaining({ amount: '316000' }),
      payload: expect.objectContaining({ x402Version: 2 }),
    });
    expect(calls.every(c => c.url.endsWith('/supported'))).toBe(true);
    expect(calls).toHaveLength(1);
  });
});

it('the quote principal is the R1 sentinel with no owner', () => {
  expect(X402_QUOTE_PRINCIPAL).toMatchObject({ authMode: 'x402', keyId: 'x402', publicKeyId: 'x402', ownerUserId: '', tokenBudgetPeriod: null });
  expect(Object.isFrozen(X402_QUOTE_PRINCIPAL)).toBe(true);
});
