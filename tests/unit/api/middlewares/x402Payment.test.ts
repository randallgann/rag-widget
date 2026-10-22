import { describe, it, expect, jest, beforeEach, afterEach, afterAll } from '@jest/globals';
import type { Request, Response, NextFunction } from 'express';
import { decodePaymentRequiredHeader } from '@x402/core/http';

/**
 * T3-P2: the x402Payment middleware, offline. The facilitator is a fetch stub that only
 * answers /supported; any verify or settle call would throw ("unexpected outbound call"),
 * and the call log is asserted. Payments are signed by a throwaway in-memory account.
 */

const mockQuote = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockPeekQuote = jest.fn<(...a: unknown[]) => Promise<unknown>>();
// R14: an in-memory Redis for the body-hash quote cache (null = Redis down / not configured)
let redisStore: Map<string, string> | null = null;
jest.mock('../../../../src/config/redis', () => ({
  __esModule: true,
  getRedisClient: () => (redisStore ? {
    get: async (k: string) => redisStore!.get(k) ?? null,
    set: async (k: string, v: string) => { redisStore!.set(k, v); return 'OK'; },
  } : null),
}));
const mockChannelFindOne = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockWarn = jest.fn();
jest.mock('../../../../src/services/ingest/ingestJobService', () => ({
  __esModule: true,
  ingestJobService: { quote: (...a: unknown[]) => mockQuote(...a), peekQuote: (...a: unknown[]) => mockPeekQuote(...a) },
  limits: () => ({ quoteTtlSeconds: 900 }),
}));
jest.mock('../../../../src/api/controllers/v1/v1CollectionController', () => ({
  __esModule: true,
  // The real sourceInput is covered by the collection controller tests.
  // Same field set as the real sourceInput (which the collection controller tests cover): no title.
  sourceInput: (body: unknown) => Object.fromEntries(Object.entries((body ?? {}) as Record<string, unknown>)
    .filter(([k]) => ['url', 'urls', 'channel_url', 'channel_urls', 'quote_id', 'language', 'max_videos_per_channel', 'quality'].includes(k))),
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

import { x402Payment, resetX402PaymentForTests, X402_QUOTE_PRINCIPAL, quoteBodyHash } from '../../../../src/api/middlewares/x402Payment';
import { validateDiscoveryExtension, validateDiscoveryExtensionSpec } from '@x402/extensions/bazaar';
import { resetX402ProtocolForTests } from '../../../../src/services/x402/x402Protocol';
import { x402Env, stubFacilitatorFetch, FetchCall, GATEWAY_SECRET, PAY_TO } from '../../../helpers/x402Fixtures';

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
  mockPeekQuote.mockImplementation(async () => ({ quoteId: QUOTE.quote_id }));
  redisStore = null;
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
    expect(accept.amount).toBe('20000'); // pricingService default query fee: $0.02 (Issue #16)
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

describe('a signed request goes to the paid half (P3: x402PaidRequest)', () => {
  it('malformed PAYMENT-SIGNATURE -> 400, before any facilitator call', async () => {
    const out = await run('POST', '/transcribe', x402Headers({ 'payment-signature': 'garbage' }), { url: 'https://youtu.be/aaaaaaaaaaa' });
    expect(out.status).toBe(400);
    expect(out.body).toMatchObject({ detail: 'PAYMENT-SIGNATURE is not a valid x402 payment.' });
    expect(calls).toHaveLength(0);
    expect(mockQuote).not.toHaveBeenCalled(); // a signed request is never re-quoted
  });
});

it('the quote principal is the R1 sentinel with no owner', () => {
  expect(X402_QUOTE_PRINCIPAL).toMatchObject({ authMode: 'x402', keyId: 'x402', publicKeyId: 'x402', ownerUserId: '', budgetUsdMicrosPeriod: null });
  expect(Object.isFrozen(X402_QUOTE_PRINCIPAL)).toBe(true);
});

describe('R14: keyless transcribe caps and the body-hash quote cache', () => {
  const CH = 'https://www.youtube.com/@SomeChannel';
  const CH2 = 'https://www.youtube.com/@OtherChannel';
  const CHID = 'https://www.youtube.com/channel/UCaaaaaaaaaaaaaaaaaaaaaa';
  const PL = 'https://www.youtube.com/playlist?list=PLaaaaaaaaaaaaaaaa';
  const V1 = 'https://youtu.be/aaaaaaaaaaa';
  const V2 = 'https://www.youtube.com/watch?v=bbbbbbbbbbb';
  // Every unified field counts (lead ruling 21:19Z): url, urls, channel_url, channel_urls, by what the URL IS.
  it.each([
    [{ channel_url: CH, max_videos_per_channel: 3 }, 402],
    [{ channel_url: CH, max_videos_per_channel: 4 }, 400],
    [{ channel_url: CH }, 402],
    [{ channel_urls: [CH] }, 402],
    [{ url: CH }, 402],
    [{ urls: [PL] }, 402],
    [{ url: CHID, urls: [V1, V2] }, 402],
    [{ url: V1, urls: [V2], max_videos_per_channel: 3 }, 402],
    [{ url: CH, channel_url: CH }, 402], // the same source twice is one source (de-duplicated as ingest does)
    [{ channel_url: CH, channel_urls: [CH2] }, 400],
    [{ channel_urls: [CH, CH2] }, 400],
    [{ urls: [CH, CH2] }, 400],
    [{ url: CH, urls: [PL] }, 400],
    [{ url: PL, channel_url: CHID }, 400],
    [{ urls: [V1, CH], channel_urls: [CH2] }, 400],
    [{ url: CH, max_videos_per_channel: 4 }, 400],
    [{ urls: [PL], max_videos_per_channel: 25 }, 400],
    [{ url: V1, max_videos_per_channel: 4 }, 400],
    [{ url: V1, max_videos_per_channel: '2' }, 400],
  ] as [Record<string, unknown>, number][])('%p -> %i, the 400 before any YouTube expansion', async (body, status) => {
    const out = await run('POST', '/transcribe', x402Headers(), body);
    const got = out.status === 200 && out.nextError ? (out.nextError as { status: number }).status : out.status;
    expect(got).toBe(status);
    if (status === 400) {
      expect(mockQuote).not.toHaveBeenCalled();
      expect((out.nextError as { errors?: { field: string }[] }).errors?.[0].field).toMatch(/channel_urls|max_videos_per_channel/);
    } else {
      expect(mockQuote).toHaveBeenCalledTimes(1);
    }
  });

  it.each([
    ['channel_url', { channel_url: CH }],
    ['url (handle)', { url: CH }],
    ['url (channel id)', { url: CHID }],
    ['urls (playlist)', { urls: [PL] }],
    ['mixed with videos', { url: V1, urls: [PL, V2] }],
  ] as [string, Record<string, unknown>][])('an expandable source in %s without max_videos_per_channel is quoted at 3, not the keyed default', async (_f, body) => {
    await run('POST', '/transcribe', x402Headers(), body);
    expect(mockQuote).toHaveBeenCalledWith(expect.anything(), null, expect.objectContaining({ ...body, max_videos_per_channel: 3 }));
  });

  it('explicit video URLs only: passed through unchanged (no default added), and an explicit value 1..3 is kept', async () => {
    await run('POST', '/transcribe', x402Headers(), { url: V1, urls: [V2] });
    expect(mockQuote.mock.calls[0][2]).toEqual({ url: V1, urls: [V2] });
    mockQuote.mockClear();
    await run('POST', '/transcribe', x402Headers(), { url: CH, max_videos_per_channel: 2 });
    expect(mockQuote.mock.calls[0][2]).toEqual({ url: CH, max_videos_per_channel: 2 });
  });

  it('an invalid URL is not counted as a channel (ingest rejects it as a source, it never expands)', async () => {
    await run('POST', '/transcribe', x402Headers(), { urls: ['https://www.youtube.com/@x', 'https://example.com/@SomeChannel', CH] });
    expect(mockQuote).toHaveBeenCalledTimes(1);
  });

  it('two identical unpaid 402s: ONE expansion, the same quote_id and amount', async () => {
    redisStore = new Map();
    const a = await run('POST', '/transcribe', x402Headers(), { url: 'https://youtu.be/aaaaaaaaaaa' });
    const b = await run('POST', '/transcribe', x402Headers(), { url: '  https://YOUTU.BE/aaaaaaaaaaa ', title: 'ignored by the quote' });
    expect(mockQuote).toHaveBeenCalledTimes(1);
    const extra = (o: typeof a) => (o.body as { accepts: { amount: string; extra: Record<string, unknown> }[] }).accepts[0];
    expect(extra(b).extra.quote_id).toBe(extra(a).extra.quote_id);
    expect(extra(b).amount).toBe(extra(a).amount);
  });

  it('a different body -> a new quote', async () => {
    redisStore = new Map();
    await run('POST', '/transcribe', x402Headers(), { url: 'https://youtu.be/aaaaaaaaaaa' });
    await run('POST', '/transcribe', x402Headers(), { url: 'https://youtu.be/bbbbbbbbbbb' });
    expect(mockQuote).toHaveBeenCalledTimes(2);
  });

  it('a cached quote that is spent or expired is not reused: a new expansion', async () => {
    redisStore = new Map();
    await run('POST', '/transcribe', x402Headers(), { url: 'https://youtu.be/aaaaaaaaaaa' });
    mockPeekQuote.mockImplementation(async () => null);
    await run('POST', '/transcribe', x402Headers(), { url: 'https://youtu.be/aaaaaaaaaaa' });
    expect(mockQuote).toHaveBeenCalledTimes(2);
  });

  it('Redis down -> computed without caching, still a 402', async () => {
    redisStore = null;
    expect((await run('POST', '/transcribe', x402Headers(), { url: 'https://youtu.be/aaaaaaaaaaa' })).status).toBe(402);
    expect((await run('POST', '/transcribe', x402Headers(), { url: 'https://youtu.be/aaaaaaaaaaa' })).status).toBe(402);
    expect(mockQuote).toHaveBeenCalledTimes(2);
  });

  it('the hash keeps video ids case-sensitive (only scheme and host are lower-cased)', () => {
    expect(quoteBodyHash({ url: 'https://youtu.be/dQw4w9WgXcQ' })).not.toBe(quoteBodyHash({ url: 'https://youtu.be/dqw4w9wgxcq' }));
    expect(quoteBodyHash({ url: 'HTTPS://YOUTU.BE/dQw4w9WgXcQ' })).toBe(quoteBodyHash({ url: ' https://youtu.be/dQw4w9WgXcQ' }));
    expect(quoteBodyHash({ urls: ['https://youtu.be/b', 'https://youtu.be/a'] })).toBe(quoteBodyHash({ urls: ['https://youtu.be/a', 'https://youtu.be/b'] }));
    expect(quoteBodyHash({ url: 'https://youtu.be/a', quality: 'standard' })).not.toBe(quoteBodyHash({ url: 'https://youtu.be/a', quality: 'whisper' }));
    // issue #27: sourceInput drops exclude_shorts: true, so it hashes like an absent field; false and a minimum are distinct
    expect(quoteBodyHash({ channel_url: 'https://www.youtube.com/@x' })).toBe(quoteBodyHash({ channel_url: 'https://www.youtube.com/@x', exclude_shorts: undefined }));
    expect(quoteBodyHash({ channel_url: 'https://www.youtube.com/@x' })).not.toBe(quoteBodyHash({ channel_url: 'https://www.youtube.com/@x', exclude_shorts: false }));
    expect(quoteBodyHash({ channel_url: 'https://www.youtube.com/@x' })).not.toBe(quoteBodyHash({ channel_url: 'https://www.youtube.com/@x', min_duration_seconds: 600 }));
  });
});

describe('Bazaar discovery on the plain 402 (R9, section 2e)', () => {
  it.each([['/transcribe', { url: 'https://youtu.be/aaaaaaaaaaa' }], ['/collections/col-1/query', { query: 'q' }]])('%s: extensions.bazaar valid by the package\'s own validators; serviceName and tags on the resource', async (path, body) => {
    const out = await run('POST', path, x402Headers(), body);
    expect(out.status).toBe(402);
    const b = out.body as { resource: Record<string, unknown>; extensions: { bazaar: Record<string, unknown> } };
    expect(b.resource).toMatchObject({ serviceName: 'llmexpert', tags: ['transcription', 'youtube', 'rag'] });
    expect((b.resource.serviceName as string).length).toBeLessThanOrEqual(32);
    const bazaar = b.extensions.bazaar as never;
    expect(validateDiscoveryExtension(bazaar)).toEqual({ valid: true });
    expect(validateDiscoveryExtensionSpec(bazaar)).toMatchObject({ valid: true });
    expect((b.extensions.bazaar as { info: { input: Record<string, unknown> } }).info.input).toMatchObject({ type: 'http', method: 'POST', bodyType: 'json' });
    expect((b.extensions.bazaar as { info: Record<string, unknown> }).info.output).toBeUndefined();
  });

  // T3 live rework 1: the deployed gateway 502'd ("upstream sent too big header") on a 2712-byte
  // PAYMENT-REQUIRED plus the app's other headers. Bazaar stays in the header (v2 clients read
  // only the header and echo extensions from it), so the header itself is held under 3 KiB.
  it.each([
    ['/transcribe', { url: 'https://youtu.be/aaaaaaaaaaa' }],
    ['/transcribe', { channel_url: 'https://www.youtube.com/@SomeChannel', quality: 'whisper', language: 'de' }],
    ['/collections/col-1/query', { query: 'q' }],
  ] as [string, Record<string, unknown>][])('%s: the plain 402 (the largest, with Bazaar) keeps PAYMENT-REQUIRED under 3 KiB, with one accepts entry', async (path, body) => {
    const out = await run('POST', path, x402Headers(), body);
    expect(out.status).toBe(402);
    expect((out.body as { accepts: unknown[]; extensions?: unknown }).accepts).toHaveLength(1);
    expect((out.body as { extensions?: unknown }).extensions).toBeDefined();
    expect(out.headers['PAYMENT-REQUIRED'].length).toBeLessThan(3 * 1024);
    expect(decodePaymentRequiredHeader(out.headers['PAYMENT-REQUIRED'])).toEqual(out.body);
  });
});
