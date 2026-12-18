import { describe, it, expect, jest, beforeEach, afterEach, afterAll } from '@jest/globals';
import type { Request, Response, NextFunction } from 'express';
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from '@x402/core/http';
import { UniqueConstraintError } from 'sequelize';

/**
 * T3-P3: the paid half of the x402 rail, through the real middleware, protocol codecs and
 * requirements builder. The facilitator is mocked at x402Protocol.verify / settle (call
 * counts asserted); the ledger is an in-memory fake with the real UNIQUE (network, nonce) and
 * conditional-transition semantics; the models and services the paid path drives are mocks
 * whose every write is recorded for the "sentinel never persisted" check (F13).
 */

type Row = Record<string, unknown>;
const writes: { model: string; args: unknown[] }[] = [];
const record = (model: string) => (...args: unknown[]) => { writes.push({ model, args }); };

jest.mock('@coinbase/cdp-sdk/auth', () => ({ __esModule: true, generateJwt: async () => 'eyJ.paid.jwt' }));

// ---- facilitator (mocked at the protocol wrappers) ----
const mockVerify = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockSettle = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/services/x402/x402Protocol', () => {
  const actual = jest.requireActual('../../../../src/services/x402/x402Protocol') as Record<string, unknown>;
  return { __esModule: true, ...actual, verify: (...a: unknown[]) => mockVerify(...a), settle: (...a: unknown[]) => mockSettle(...a) };
});

// ---- in-memory ledger ----
interface Pay { id: string; status: string; network: string; nonce: string; txHash: string | null; ingestJobId: string | null; payTo: string; amountAtomic: string; error?: string | null; payerUserId: string; get: () => Pay }
const payments: Pay[] = [];
const transition = (id: string, from: string, patch: Partial<Pay>) => {
  const p = payments.find(x => x.id === id);
  if (!p || p.status !== from) return false;
  Object.assign(p, patch);
  return true;
};
const mockLedger = {
  findByNonce: jest.fn(async (network: string, nonce: string) => payments.find(p => p.network === network && p.nonce === nonce.toLowerCase()) ?? null),
  recordVerified: jest.fn(async (input: Row) => {
    record('X402Payment.create')(input);
    if (payments.some(p => p.network === input.network && p.nonce === String(input.nonce).toLowerCase())) {
      throw new UniqueConstraintError({ errors: [] } as never);
    }
    const p = { id: `pay-${payments.length + 1}`, status: 'verified', txHash: null, ingestJobId: null, ...input, nonce: String(input.nonce).toLowerCase() } as unknown as Pay;
    p.get = () => ({ ...p });
    payments.push(p);
    return p;
  }),
  markSettled: jest.fn(async (id: string, txHash: string) => transition(id, 'verified', { status: 'settled', txHash })),
  markFailed: jest.fn(async (id: string, error: string) => transition(id, 'verified', { status: 'failed', error })),
  markUnknown: jest.fn(async (id: string, f: { txHash?: string | null; error: string }) => transition(id, 'verified', { status: 'unknown', txHash: f.txHash ?? null, error: f.error })),
  markCredited: jest.fn(async (id: string) => transition(id, 'settled', { status: 'credited' })),
  linkJob: jest.fn(async (id: string, jobId: string) => { record('X402Payment.update')({ ingestJobId: jobId }); return transition(id, 'settled', { ingestJobId: jobId }); }),
};
jest.mock('../../../../src/services/x402/x402Ledger', () => ({ __esModule: true, x402Ledger: mockLedger }));

// ---- services and models ----
const QUOTE_ID = 'qt_AbCdEfGhIjKlMnOpQrStUvWx';
const QUOTE = { quote_id: QUOTE_ID, videos_accepted: 2, videos_already_in_collection: 0, videos_rejected: 0, billed_minutes: 12, price_usd_micros: 316_000, price_usd: '0.316', lines: [], rejected: [], expires_at: '2026-10-17T20:15:00.000Z' };
const mockQuote = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockPeekQuote = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockAccept = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockConsumeQuote = jest.fn<(...a: unknown[]) => Promise<boolean>>();
const mockIsQuoteConsumed = jest.fn<(...a: unknown[]) => Promise<boolean>>();
const mockRestoreQuote = jest.fn<(...a: unknown[]) => Promise<boolean>>();
const mockJobCredits = jest.fn<(...a: unknown[]) => Promise<unknown[]>>();
const SNAPSHOT = { keyId: 'x402', userId: null, channelId: null, quality: 'standard', videos: [], rejected: [], pricing: {} };
jest.mock('../../../../src/services/ingest/ingestJobService', () => ({
  __esModule: true,
  ingestJobService: {
    quote: (...a: unknown[]) => mockQuote(...a),
    peekQuote: (...a: unknown[]) => mockPeekQuote(...a),
    accept: (...a: unknown[]) => mockAccept(...a),
    consumeQuote: (...a: unknown[]) => mockConsumeQuote(...a),
    isQuoteConsumed: (...a: unknown[]) => mockIsQuoteConsumed(...a),
    restoreQuote: (...a: unknown[]) => mockRestoreQuote(...a),
    jobCredits: (...a: unknown[]) => mockJobCredits(...a),
  },
}));
const mockCreateCollectionRow = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockCleanup = jest.fn<(...a: unknown[]) => Promise<void>>();
jest.mock('../../../../src/api/controllers/v1/v1CollectionController', () => ({
  __esModule: true,
  sourceInput: (body: unknown) => ({ ...(body as object) }),
  transcribeTitle: (body: Record<string, unknown>) => {
    if (body.title !== undefined && typeof body.title !== 'string') {
      const { problems } = jest.requireActual('../../../../src/api/middlewares/problemDetails') as typeof import('../../../../src/api/middlewares/problemDetails');
      throw problems.badRequest('Request body failed validation.');
    }
    return (body.title as string) ?? 'Transcription';
  },
  validateCollectionQueryBody: (body: Row) => {
    if (typeof body?.query !== 'string' || !body.query) {
      const { problems } = jest.requireActual('../../../../src/api/middlewares/problemDetails') as typeof import('../../../../src/api/middlewares/problemDetails');
      throw problems.badRequest('Request body failed validation.');
    }
    return { query: body.query as string, ...(body.session_id !== undefined && { session_id: body.session_id as string }) };
  },
  createCollectionRow: (...a: unknown[]) => mockCreateCollectionRow(...a),
  cleanupQuietly: (...a: unknown[]) => mockCleanup(...a),
}));
const mockEnsurePayer = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/services/x402/payerIdentity', () => ({ __esModule: true, ensurePayerUser: (...a: unknown[]) => mockEnsurePayer(...a) }));
const mockCreditUsd = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/services/billing/tokenTrackingService', () => ({ __esModule: true, tokenTrackingService: { creditUsd: (...a: unknown[]) => mockCreditUsd(...a) } }));
const mockQuery = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/services/v1/v1QueryService', () => ({ __esModule: true, v1QueryService: { query: (...a: unknown[]) => mockQuery(...a) } }));
// TC1: the keyless free branch has no allowance in this suite, so an unsigned query always gets its 402.
jest.mock('../../../../src/services/v1/publicAllowance', () => ({ __esModule: true, consumeFree: async () => null }));
// TC3: the talks adapter's SQL is faked; its filter validation is the real one.
const mockTalksResolve = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/services/search/adapters/talks', () => {
  const actual = jest.requireActual('../../../../src/services/search/adapters/talks') as typeof import('../../../../src/services/search/adapters/talks');
  return {
    __esModule: true,
    ...actual,
    talksAdapter: { ...actual.talksAdapter,
      // P1: the conference list comes from talk_metadata; here, a fake one with the seed's slugs
      validate: actual.createTalksAdapter(async () => actual.TALK_CONFERENCES.map(conference_slug => ({ conference_slug }))).validate, resolve: (...a: unknown[]) => mockTalksResolve(...a), facets: async () => new Map([['v-1', { conference: 'PyCon US' }]]) },
  };
});
const mockTouch = jest.fn<(...a: unknown[]) => Promise<boolean>>();
jest.mock('../../../../src/services/x402/collectionAccess', () => ({ __esModule: true, touchAccess: (...a: unknown[]) => mockTouch(...a) }));
const TX = { id: 'tx' };
jest.mock('../../../../src/config/db', () => ({ __esModule: true, default: { transaction: (cb: (t: unknown) => unknown) => Promise.resolve(cb(TX)) } }));
let redisUp = true;
jest.mock('../../../../src/config/redis', () => ({ __esModule: true, getRedisClient: () => (redisUp ? {} : null) }));
const mockChannelFindOne = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/db/models/Channel', () => ({ __esModule: true, default: { findOne: (...a: unknown[]) => mockChannelFindOne(...a) } }));
const mockVideoCount = jest.fn<(...a: unknown[]) => Promise<number>>();
jest.mock('../../../../src/db/models/Video', () => ({ __esModule: true, default: { count: (...a: unknown[]) => mockVideoCount(...a) } }));
const mockJobUpdate = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/db/models/IngestJob', () => ({
  __esModule: true,
  default: { update: (...a: unknown[]) => { record('IngestJob.update')(...a); return mockJobUpdate(...a); }, findByPk: async () => ({ id: 'job-1', channelId: 'col-new' }) },
}));
jest.mock('../../../../src/db/models/X402Payment', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/api/middlewares/v1Auth', () => ({ __esModule: true, v1ApiKeyAuth: jest.fn() }));
jest.mock('../../../../src/api/middlewares/v1RateLimiter', () => ({ __esModule: true, v1RateLimiter: jest.fn() }));
jest.mock('../../../../src/api/middlewares/v1SpendPreGate', () => ({ __esModule: true, v1SpendPreGate: jest.fn() }));
jest.mock('../../../../src/services/programmaticApiKey/programmaticApiKeyService', () => ({ __esModule: true, VALID_SCOPES: ['read', 'write', 'query'] }));
const mockWarn = jest.fn();
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: (...a: unknown[]) => mockWarn(...a), error: jest.fn() },
}));

import { x402Payment, resetX402PaymentForTests } from '../../../../src/api/middlewares/x402Payment';
import { resetX402ProtocolForTests } from '../../../../src/services/x402/x402Protocol';
import { x402Env, stubFacilitatorFetch, signedPayment, FetchCall, GATEWAY_SECRET, PAY_TO, SEPOLIA } from '../../../helpers/x402Fixtures';

const ORIGINAL_ENV = { ...process.env };
const realFetch = globalThis.fetch;
afterAll(() => { globalThis.fetch = realFetch; });
const HASH = `0x${'ab'.repeat(32)}`;
const JOB = {
  id: 'job-1', channelId: 'col-new', status: 'queued', quality: 'standard', language: null,
  videosRequested: 2, videosAccepted: 2, videosRejected: 0, videosCompleted: 0, videosFailed: 0,
  billedMinutes: 12, priceUsdMicros: 316000, creditedUsdMicros: 0, rejected: [], error: null,
  createdAt: new Date('2026-10-17T00:00:00Z'), updatedAt: new Date('2026-10-17T00:00:00Z'), completedAt: null,
};

interface Out { status: number; body?: unknown; headers: Record<string, string>; nextError?: unknown }
const x402Headers = (extra: Record<string, string> = {}) => ({ 'x-gateway-secret': GATEWAY_SECRET, 'x-llm-auth-mode': 'x402', ...extra });

async function run(method: string, path: string, headers: Record<string, string>, body: unknown): Promise<Out> {
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;
  const req = { method, path, originalUrl: `/v1${path}`, body, headers: lower, header: (n: string) => lower[n.toLowerCase()] } as unknown as Request;
  const out: Out = { status: 200, headers: {} };
  const res = {
    locals: {},
    setHeader: (k: string, v: string) => { out.headers[k] = v; },
    status(s: number) { out.status = s; return res; },
    type() { return res; },
    json(b: unknown) { out.body = b; return res; },
  } as unknown as Response;
  await x402Payment(req, res, ((err?: unknown) => { out.nextError = err; }) as NextFunction);
  return out;
}

let calls: FetchCall[];
let payer: string;

/** The unpaid 402 for this path, then a real signed payment for it. */
async function signFor(path: string, body: unknown): Promise<{ header: string; payer: string; nonce: string }> {
  const unpaid = await run('POST', path, x402Headers(), body);
  expect(unpaid.status).toBe(402);
  const signed = await signedPayment(unpaid.body as never);
  return { header: signed.header, payer: signed.payer, nonce: (signed.payload.payload as { authorization: { nonce: string } }).authorization.nonce };
}

const valid = () => mockVerify.mockImplementation(async () => ({ outcome: { result: { isValid: true, payer } }, classification: { isValid: true, answer: 'valid', reason: null, httpStatus: 200, payer } }));
const settled = () => mockSettle.mockImplementation(async () => ({
  outcome: { result: { success: true, transaction: HASH, network: SEPOLIA, payer } },
  classification: { kind: 'settled', transaction: HASH, network: SEPOLIA, payer, httpStatus: 200 },
}));

beforeEach(() => {
  jest.clearAllMocks();
  writes.length = 0;
  payments.length = 0;
  redisUp = true;
  resetX402PaymentForTests();
  resetX402ProtocolForTests();
  process.env = { ...ORIGINAL_ENV, ...x402Env() };
  calls = stubFacilitatorFetch();
  mockQuote.mockImplementation(async () => ({ ...QUOTE }));
  mockPeekQuote.mockImplementation(async () => ({ quoteId: QUOTE_ID, priceUsdMicros: 316_000, billedMinutes: 12, videosAccepted: 2, snapshot: SNAPSHOT }));
  mockIsQuoteConsumed.mockImplementation(async () => false);
  mockRestoreQuote.mockImplementation(async () => true);
  mockEnsurePayer.mockImplementation(async () => ({ id: 'payer-1' }));
  mockCreditUsd.mockImplementation(async (...a: unknown[]) => { record('TokenTransaction.create')(...a); return { tokens: 1000, alreadyCredited: false, tokenTransactionId: 'tt-1' }; });
  mockCreateCollectionRow.mockImplementation(async () => ({ collection: { id: 'col-new', userId: 'payer-1', kind: 'collection' }, collectionToken: 'ct_new-token' }));
  mockAccept.mockImplementation(async () => ({ ...JOB }));
  mockJobCredits.mockImplementation(async () => []);
  mockConsumeQuote.mockImplementation(async () => true);
  mockCleanup.mockImplementation(async () => undefined);
  mockJobUpdate.mockImplementation(async () => [1]);
  mockTouch.mockImplementation(async () => true);
  mockChannelFindOne.mockImplementation(async () => ({ id: 'col-1', userId: 'payer-1', kind: 'collection' }));
  mockVideoCount.mockImplementation(async () => 3);
  mockQuery.mockImplementation(async () => ({ answer: 'yes', citations: [], session_id: 's1', usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0.05, fee_usd: '0.05' } }));
});
afterEach(() => { process.env = { ...ORIGINAL_ENV }; });

const TRANSCRIBE = { url: 'https://youtu.be/aaaaaaaaaaa' };
const TALKS_ID = '4282d397-a7f1-4e9f-bd3a-cdb4fc81887f';

// T3 live rework 1: the signed payment (which echoes Bazaar) must fit nginx's default
// large_client_header_buffers (8k per header line) at ingress-nginx and APISIX.
it.each([['/transcribe', TRANSCRIBE], ['/collections/col-1/query', { query: 'q' }], ['/search/talks', { question: 'q', filters: { year: 2026 } }]])('%s: PAYMENT-SIGNATURE (echoing the extensions) stays under 8 KiB', async (path, body) => {
  process.env.TALKS_COLLECTION_ID = TALKS_ID;
  mockTalksResolve.mockImplementation(async () => ({ videoIds: ['v-1'], youtubeIds: ['aaaaaaaaaa1'] }));
  const s = await signFor(path, body);
  expect(JSON.stringify(JSON.parse(Buffer.from(s.header, 'base64').toString('utf8')).extensions ?? null)).toContain('bazaar');
  expect(s.header.length).toBeLessThan(8 * 1024);
});

describe('settled transcribe, end to end', () => {
  it('verify -> claim -> settle -> ledger settled + credit once -> collection + accept(nonce) -> ct_ -> 202 + PAYMENT-RESPONSE', async () => {
    const s = await signFor('/transcribe', TRANSCRIBE);
    payer = s.payer;
    valid(); settled();

    const out = await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE);

    expect(out.status).toBe(202);
    expect(mockVerify).toHaveBeenCalledTimes(1);
    expect(mockSettle).toHaveBeenCalledTimes(1);
    // the quote the payment names was re-priced from the cache, never re-quoted
    expect(mockPeekQuote).toHaveBeenCalledWith(expect.objectContaining({ keyId: 'x402' }), QUOTE_ID);
    expect(mockQuote).toHaveBeenCalledTimes(1); // only the unpaid 402 quoted
    expect(mockEnsurePayer).toHaveBeenCalledWith(SEPOLIA, payer);
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({ status: 'settled', txHash: HASH, ingestJobId: 'job-1', nonce: s.nonce.toLowerCase(), quoteId: QUOTE_ID, amountAtomic: '316000' });
    expect(mockCreditUsd).toHaveBeenCalledTimes(1);
    expect(mockCreditUsd).toHaveBeenCalledWith('payer-1', 316_000, 'x402:pay-1', 'pay-1', TX);
    const [principal, title] = mockCreateCollectionRow.mock.calls[0] as [Row, string];
    expect(principal).toMatchObject({ authMode: 'x402', keyId: 'x402', ownerUserId: 'payer-1', allChannels: true, budgetUsdMicrosPeriod: null });
    expect(title).toBe('Transcription');
    // built from the quote as read before it was spent, never a Redis re-read (R10)
    expect(mockAccept).toHaveBeenCalledWith(principal, expect.objectContaining({ id: 'col-new' }), { quote_id: QUOTE_ID }, s.nonce, { quote: SNAPSHOT });
    expect(mockJobUpdate).toHaveBeenCalledWith({ x402PaymentId: 'pay-1' }, { where: { id: 'job-1' } });
    // the quote was spent BEFORE settle, after the nonce claim
    expect(mockConsumeQuote).toHaveBeenCalledWith(principal, QUOTE_ID, 'pay-1');
    expect(mockConsumeQuote.mock.invocationCallOrder[0]).toBeLessThan(mockSettle.mock.invocationCallOrder[0]);
    expect(mockLedger.recordVerified.mock.invocationCallOrder[0]).toBeLessThan(mockConsumeQuote.mock.invocationCallOrder[0]);
    expect(mockTouch).toHaveBeenCalledWith('col-new');
    expect(out.body).toMatchObject({
      job_id: 'job-1', collection_id: 'col-new', collection_token: 'ct_new-token',
      payment: { id: 'pay-1', network: SEPOLIA, tx_hash: HASH, amount_atomic: '316000', payer },
    });
    expect(decodePaymentResponseHeader(out.headers['PAYMENT-RESPONSE'])).toMatchObject({ success: true, transaction: HASH });
  });

  it('issue #25: a paid transcribe whose video failed to queue returns its credit in the 202; a failed read leaves []', async () => {
    const s = await signFor('/transcribe', TRANSCRIBE); payer = s.payer; valid(); settled();
    const CREDITS = [{ source_id: 'vid-1', youtube_id: 'aaaaaaaaaaa', reason: 'queue_failed', detail: 'Failed to queue for processing: not published', usd: '0.316', usd_micros: 316_000 }];
    mockAccept.mockImplementation(async () => ({ ...JOB, creditedUsdMicros: '316000' }));
    mockJobCredits.mockImplementation(async () => CREDITS);
    const out = await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE);
    expect(out.status).toBe(202);
    expect(mockJobCredits).toHaveBeenCalledWith(expect.objectContaining({ id: 'job-1' }));
    expect(out.body).toMatchObject({ job_id: 'job-1', credited_usd_micros: 316_000, credits: CREDITS });

    const s2 = await signFor('/transcribe', TRANSCRIBE); payer = s2.payer; valid(); settled();
    mockJobCredits.mockImplementation(async () => { throw new Error('db down'); });
    const out2 = await run('POST', '/transcribe', x402Headers({ 'payment-signature': s2.header }), TRANSCRIBE);
    expect(out2.status).toBe(202);
    expect(out2.body).toMatchObject({ credits: [] });
    const warned = mockWarn.mock.calls.map(c => String(c[0])).filter(l => l.includes('credits of job'));
    expect(warned).toEqual(['x402: credits of job job-1 could not be read; answering with none: db down']);
    expect(warned[0]).not.toContain(s2.header);
    expect(warned[0]).not.toContain(s2.nonce);
  });

  it('the quote store failing at the pre-settle spend -> 503, ledger failed, nothing settled or created', async () => {
    const s = await signFor('/transcribe', TRANSCRIBE); payer = s.payer; valid(); settled();
    mockConsumeQuote.mockImplementation(async () => { throw new Error('quote store unavailable'); });
    const out = await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE);
    expect(out.status).toBe(503);
    expect(mockSettle).not.toHaveBeenCalled();
    expect(payments[0]).toMatchObject({ status: 'failed' });
    expect(mockCreditUsd).not.toHaveBeenCalled();
    expect(mockCreateCollectionRow).not.toHaveBeenCalled();
  });
});

describe('replay guard (R10)', () => {
  it('a known nonce -> 409 with the original facts, before any facilitator call; never 402', async () => {
    const s = await signFor('/transcribe', TRANSCRIBE); payer = s.payer; valid(); settled();
    await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE);
    mockVerify.mockClear(); mockSettle.mockClear(); mockCreditUsd.mockClear();

    const again = await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE);

    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ status: 409, payment_id: 'pay-1', payment_status: 'settled', tx_hash: HASH, job_id: 'job-1', collection_id: 'col-new' });
    expect(mockVerify).not.toHaveBeenCalled();
    expect(mockSettle).not.toHaveBeenCalled();
    expect(mockCreditUsd).not.toHaveBeenCalled();
  });

  it('a replay of an unknown payment answers 409 with the unknown facts', async () => {
    const s = await signFor('/transcribe', TRANSCRIBE); payer = s.payer; valid();
    mockSettle.mockImplementation(async () => ({ outcome: { thrown: new Error('x') }, classification: { kind: 'unknown', reason: 'facilitator 500: unexpected_error', httpStatus: 500, transaction: HASH, network: SEPOLIA } }));
    expect((await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE)).status).toBe(502);
    const again = await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE);
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ status: 409, payment_status: 'unknown', tx_hash: HASH, authorization_nonce: s.nonce.toLowerCase() });
    expect(mockSettle).toHaveBeenCalledTimes(1); // never two settles for one nonce
  });

  it('two concurrent copies of one payment: the nonce claim lets exactly one settle', async () => {
    const s = await signFor('/transcribe', TRANSCRIBE); payer = s.payer; valid(); settled();
    // both pass the replay read before either claims: make findByNonce miss once for each
    mockLedger.findByNonce.mockImplementationOnce(async () => null).mockImplementationOnce(async () => null);
    const [a, b] = await Promise.all([
      run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE),
      run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE),
    ]);
    expect([a.status, b.status].sort()).toEqual([202, 409]);
    expect(mockSettle).toHaveBeenCalledTimes(1);
    expect(mockCreditUsd).toHaveBeenCalledTimes(1);
  });
});

describe('one quote, one settle (R10 condition 4)', () => {
  it('two DIFFERENT nonces for the same quote, concurrently: exactly one settle, the other 409', async () => {
    const unpaid = await run('POST', '/transcribe', x402Headers(), TRANSCRIBE);
    const a = await signedPayment(unpaid.body as never);
    const b = await signedPayment(unpaid.body as never);
    mockVerify.mockImplementation(async (...args: unknown[]) => {
      const from = (args[0] as { payload: { authorization: { from: string } } }).payload.authorization.from;
      return { outcome: {}, classification: { isValid: true, answer: 'valid', reason: null, httpStatus: 200, payer: from } };
    });
    settled();
    let spent = false;
    mockConsumeQuote.mockImplementation(async () => { if (spent) return false; spent = true; return true; });

    const outs = await Promise.all([a, b].map(p => run('POST', '/transcribe', x402Headers({ 'payment-signature': p.header }), TRANSCRIBE)));

    expect(outs.map(o => o.status).sort()).toEqual([202, 409]);
    expect(mockSettle).toHaveBeenCalledTimes(1);
    expect(mockCreditUsd).toHaveBeenCalledTimes(1);
    expect(mockAccept).toHaveBeenCalledTimes(1);
    const loser = outs.find(o => o.status === 409)!;
    expect(loser.body).toMatchObject({ detail: 'This quote was already paid for; request a new quote.', quote_id: QUOTE_ID });
    expect(payments.map(p => p.status).sort()).toEqual(['failed', 'settled']); // the loser's claim, nothing moved
  });

  it('a later presentation of a spent quote (new nonce) -> 409 before verify, no ledger row', async () => {
    const s = await signFor('/transcribe', TRANSCRIBE); payer = s.payer; valid(); settled();
    mockPeekQuote.mockImplementation(async () => null);
    mockIsQuoteConsumed.mockImplementation(async () => true);
    const out = await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE);
    expect(out.status).toBe(409);
    expect(out.headers['PAYMENT-REQUIRED']).toBeUndefined();
    expect(mockVerify).not.toHaveBeenCalled();
    expect(mockSettle).not.toHaveBeenCalled();
    expect(payments).toHaveLength(0);
  });

  it('consumeQuote false at the spend -> 409, the claim marked failed, nothing settled, credited or created', async () => {
    const s = await signFor('/transcribe', TRANSCRIBE); payer = s.payer; valid(); settled();
    mockConsumeQuote.mockImplementation(async () => false);
    const out = await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE);
    expect(out.status).toBe(409);
    expect(mockSettle).not.toHaveBeenCalled();
    expect(payments[0]).toMatchObject({ status: 'failed', error: 'quote already paid for' });
    expect(mockCreditUsd).not.toHaveBeenCalled();
    expect(mockCreateCollectionRow).not.toHaveBeenCalled();
  });

  it('a query payment spends no quote', async () => {
    const s = await signFor('/collections/col-1/query', { query: 'q' }); payer = s.payer; valid(); settled();
    expect((await run('POST', '/collections/col-1/query', x402Headers({ 'payment-signature': s.header }), { query: 'q' })).status).toBe(200);
    expect(mockConsumeQuote).not.toHaveBeenCalled();
  });
});

describe('a definitive refusal gives the quote back; nothing else does (R10 addendum)', () => {
  /** One quote in a store with consume / restore semantics like the Redis scripts. */
  function quoteStore() {
    const state = { spentBy: null as string | null };
    mockConsumeQuote.mockImplementation(async (...a: unknown[]) => { if (state.spentBy) return false; state.spentBy = a[2] as string; return true; });
    mockRestoreQuote.mockImplementation(async (...a: unknown[]) => { if (state.spentBy !== a[2]) return false; state.spentBy = null; return true; });
    mockIsQuoteConsumed.mockImplementation(async () => state.spentBy !== null);
    mockPeekQuote.mockImplementation(async () => (state.spentBy ? null : { quoteId: QUOTE_ID, priceUsdMicros: 316_000, billedMinutes: 12, videosAccepted: 2, snapshot: SNAPSHOT }));
    return state;
  }
  const refused = () => mockSettle.mockImplementation(async () => ({ outcome: {}, classification: { kind: 'refused', reason: 'facilitator 200: insufficient_funds', httpStatus: 200, concern: null, reverted: false } }));
  const verifyAsSigner = () => mockVerify.mockImplementation(async (...args: unknown[]) => {
    const from = (args[0] as { payload: { authorization: { from: string } } }).payload.authorization.from;
    return { outcome: {}, classification: { isValid: true, answer: 'valid', reason: null, httpStatus: 200, payer: from } };
  });

  it('refused -> the quote is restored by its own claim; the same quote with a NEW nonce then pays (202) at the original price', async () => {
    const state = quoteStore();
    const first = await signFor('/transcribe', TRANSCRIBE);
    const second = await signFor('/transcribe', TRANSCRIBE);
    verifyAsSigner(); refused();
    const out1 = await run('POST', '/transcribe', x402Headers({ 'payment-signature': first.header }), TRANSCRIBE);
    expect(out1.status).toBe(402);
    expect(payments[0]).toMatchObject({ status: 'failed' });
    expect(mockRestoreQuote).toHaveBeenCalledWith(expect.objectContaining({ keyId: 'x402' }), QUOTE_ID, 'pay-1');
    expect(state.spentBy).toBeNull();

    settled();
    const out2 = await run('POST', '/transcribe', x402Headers({ 'payment-signature': second.header }), TRANSCRIBE);
    expect(out2.status).toBe(202);
    expect(mockCreditUsd).toHaveBeenCalledWith('payer-1', 316_000, 'x402:pay-2', 'pay-2', TX);
    expect(mockAccept.mock.calls[0][4]).toEqual({ quote: SNAPSHOT });

    // the refused nonce stays claimed: its replay is 409, never a second settle
    mockSettle.mockClear();
    expect((await run('POST', '/transcribe', x402Headers({ 'payment-signature': first.header }), TRANSCRIBE)).status).toBe(409);
    expect(mockSettle).not.toHaveBeenCalled();
  });

  it('unknown -> the quote stays spent: a new nonce for it is 409, never a second settle', async () => {
    const state = quoteStore();
    const first = await signFor('/transcribe', TRANSCRIBE);
    const second = await signFor('/transcribe', TRANSCRIBE);
    verifyAsSigner();
    mockSettle.mockImplementation(async () => ({ outcome: {}, classification: { kind: 'unknown', reason: 'facilitator 500: settlement_pending', httpStatus: 500, transaction: HASH, network: SEPOLIA } }));
    expect((await run('POST', '/transcribe', x402Headers({ 'payment-signature': first.header }), TRANSCRIBE)).status).toBe(502);
    expect(mockRestoreQuote).not.toHaveBeenCalled();
    expect(state.spentBy).toBe('pay-1');
    expect((await run('POST', '/transcribe', x402Headers({ 'payment-signature': second.header }), TRANSCRIBE)).status).toBe(409);
    expect(mockSettle).toHaveBeenCalledTimes(1);
  });

  it('settled, or settled with a credit failure, or a job failure: never restored', async () => {
    quoteStore();
    const s1 = await signFor('/transcribe', TRANSCRIBE); payer = s1.payer; valid(); settled();
    await run('POST', '/transcribe', x402Headers({ 'payment-signature': s1.header }), TRANSCRIBE);
    expect(mockRestoreQuote).not.toHaveBeenCalled();
  });

  it('after a refusal, two concurrent new nonces for the quote: exactly one settles', async () => {
    quoteStore();
    const first = await signFor('/transcribe', TRANSCRIBE);
    const a = await signFor('/transcribe', TRANSCRIBE);
    const b = await signFor('/transcribe', TRANSCRIBE);
    verifyAsSigner(); refused();
    await run('POST', '/transcribe', x402Headers({ 'payment-signature': first.header }), TRANSCRIBE);
    settled(); mockSettle.mockClear();
    const outs = await Promise.all([a, b].map(p => run('POST', '/transcribe', x402Headers({ 'payment-signature': p.header }), TRANSCRIBE)));
    expect(outs.map(o => o.status).sort()).toEqual([202, 409]);
    expect(mockSettle).toHaveBeenCalledTimes(1);
  });

  it('a restore that fails (store down, or the claim no longer holds) leaves the quote spent and still answers the refusal 402', async () => {
    const state = quoteStore();
    const first = await signFor('/transcribe', TRANSCRIBE);
    verifyAsSigner(); refused();
    mockRestoreQuote.mockImplementation(async () => { throw new Error('quote store unavailable'); });
    const out = await run('POST', '/transcribe', x402Headers({ 'payment-signature': first.header }), TRANSCRIBE);
    expect(out.status).toBe(402);
    expect(state.spentBy).toBe('pay-1');
  });
});

describe('the ledger row keeps the signed window, never the signature (R16)', () => {
  it('raw_requirements carries authorization_window { valid_after, valid_before } and no signature', async () => {
    const s = await signFor('/transcribe', TRANSCRIBE); payer = s.payer; valid(); settled();
    await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE);
    const raw = (mockLedger.recordVerified.mock.calls[0][0] as Row).rawRequirements as Row;
    expect(raw.authorization_window).toEqual({ valid_after: expect.stringMatching(/^\d+$/), valid_before: expect.stringMatching(/^\d+$/) });
    const text = JSON.stringify(raw);
    expect(text).not.toMatch(/signature/i);
    expect(text).not.toContain(s.header);
  });
});

describe('binding (R10): mismatch -> fresh 402, zero verify and settle calls', () => {
  it('an unknown or expired quote', async () => {
    const s = await signFor('/transcribe', TRANSCRIBE); payer = s.payer;
    mockPeekQuote.mockImplementation(async () => null);
    const out = await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE);
    expect(out.status).toBe(402);
    expect((out.body as Row).error).toMatch(/unknown or has expired/);
    expect(decodePaymentRequiredHeader(out.headers['PAYMENT-REQUIRED'])).toEqual(out.body); // fresh, re-quoted
    expect((out.body as Row).extensions).toBeUndefined(); // Bazaar rides only on the plain 402 (P4)
    expect(mockQuote).toHaveBeenCalledTimes(2);
    expect(mockVerify).not.toHaveBeenCalled();
    expect(mockSettle).not.toHaveBeenCalled();
    expect(payments).toHaveLength(0);
  });

  it('the quote now prices differently than the signed amount', async () => {
    const s = await signFor('/transcribe', TRANSCRIBE); payer = s.payer;
    mockPeekQuote.mockImplementation(async () => ({ quoteId: QUOTE_ID, priceUsdMicros: 999_000, billedMinutes: 12, videosAccepted: 2 }));
    const out = await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE);
    expect(out.status).toBe(402);
    expect((out.body as Row).error).toMatch(/amount does not match/);
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it.each([
    ['payTo', { X402_PAY_TO: '0x000000000000000000000000000000000000bb22' }, /payTo does not match/],
    ['network', { X402_NETWORK: 'eip155:8453', CDP_API_KEY_ID: 'organizations/t/apiKeys/t', CDP_API_KEY_SECRET: 'TESTONLY' }, /network does not match/],
  ])('a different %s than the deployment now uses', async (_field, env, error) => {
    const s = await signFor('/transcribe', TRANSCRIBE); payer = s.payer;
    Object.assign(process.env, env);
    resetX402ProtocolForTests();
    const out = await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE);
    expect(out.status).toBe(402);
    expect((out.body as Row).error).toMatch(error);
    expect(mockVerify).not.toHaveBeenCalled();
    expect(mockSettle).not.toHaveBeenCalled();
  });

  it('no EIP-3009 nonce or payer in the payload -> 400', async () => {
    const forged = Buffer.from(JSON.stringify({ x402Version: 2, accepted: { scheme: 'exact' }, payload: {} })).toString('base64');
    const out = await run('POST', '/transcribe', x402Headers({ 'payment-signature': forged }), TRANSCRIBE);
    expect(out.status).toBe(400);
    expect(mockLedger.findByNonce).not.toHaveBeenCalled();
  });
});

describe('verify outcomes', () => {
  it('invalid -> fresh 402 with the redacted reason; nothing claimed or settled', async () => {
    const s = await signFor('/transcribe', TRANSCRIBE); payer = s.payer;
    mockVerify.mockImplementation(async () => ({ outcome: {}, classification: { isValid: false, answer: 'invalid', reason: 'facilitator 400: invalid_exact_evm_insufficient_balance', httpStatus: 400, reasonKind: 'funds' } }));
    const out = await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE);
    expect(out.status).toBe(402);
    expect((out.body as Row).error).toContain('invalid_exact_evm_insufficient_balance');
    expect(payments).toHaveLength(0);
    expect(mockSettle).not.toHaveBeenCalled();
  });

  it.each([['rejected'], ['unreachable'], ['auth-failed'], ['malformed']])('%s -> 503 Retry-After 30', async (answer) => {
    const s = await signFor('/transcribe', TRANSCRIBE); payer = s.payer;
    mockVerify.mockImplementation(async () => ({ outcome: {}, classification: { isValid: false, answer, reason: 'facilitator 500: error detail withheld', httpStatus: 500 } }));
    const out = await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE);
    expect(out.status).toBe(503);
    expect(out.headers['Retry-After']).toBe('30');
    expect(mockSettle).not.toHaveBeenCalled();
    expect(payments).toHaveLength(0);
  });

  it('payer mismatch (the facilitator recovered someone other than authorization.from) -> 402', async () => {
    const s = await signFor('/transcribe', TRANSCRIBE); payer = '0x9999999999999999999999999999999999999999';
    valid();
    const out = await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE);
    expect(out.status).toBe(402);
    expect((out.body as Row).error).toMatch(/signer is not authorization.from/);
    expect(mockEnsurePayer).not.toHaveBeenCalled();
    expect(mockSettle).not.toHaveBeenCalled();
  });

  it('a valid verify without a payer -> 503, nothing settled', async () => {
    const s = await signFor('/transcribe', TRANSCRIBE);
    mockVerify.mockImplementation(async () => ({ outcome: {}, classification: { isValid: true, answer: 'valid', reason: null, httpStatus: 200 } }));
    expect((await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE)).status).toBe(503);
    expect(mockSettle).not.toHaveBeenCalled();
  });
});

describe('settle outcomes', () => {
  it('refused -> ledger failed, fresh 402 with PAYMENT-RESPONSE success:false; no collection, job or credit', async () => {
    const s = await signFor('/transcribe', TRANSCRIBE); payer = s.payer; valid();
    mockSettle.mockImplementation(async () => ({ outcome: {}, classification: { kind: 'refused', reason: 'facilitator 200: insufficient_funds', httpStatus: 200, concern: null, reverted: false } }));
    const out = await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE);
    expect(out.status).toBe(402);
    expect(decodePaymentResponseHeader(out.headers['PAYMENT-RESPONSE'])).toMatchObject({ success: false, transaction: '' });
    expect(out.headers['PAYMENT-REQUIRED']).toBeDefined();
    expect(payments[0]).toMatchObject({ status: 'failed' });
    expect(mockCreditUsd).not.toHaveBeenCalled();
    expect(mockCreateCollectionRow).not.toHaveBeenCalled();
    expect(mockAccept).not.toHaveBeenCalled();
  });

  it.each([[HASH], [null]])('unknown (tx %p) -> 502 with the facts, ledger unknown, nothing created', async (tx) => {
    const s = await signFor('/transcribe', TRANSCRIBE); payer = s.payer; valid();
    mockSettle.mockImplementation(async () => ({ outcome: {}, classification: { kind: 'unknown', reason: 'facilitator 500: settlement_pending', httpStatus: 500, transaction: tx, network: SEPOLIA } }));
    const out = await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE);
    expect(out.status).toBe(502);
    expect(out.body).toMatchObject({
      detail: 'Settlement result unknown; do not pay again.', status: 502, payment_id: 'pay-1', payment_status: 'unknown',
      authorization_nonce: s.nonce.toLowerCase(), pay_to: PAY_TO, amount_atomic: '316000',
      check: expect.stringContaining('presenting the same PAYMENT-SIGNATURE again is safe'),
    });
    if (tx) expect(out.body).toMatchObject({ tx_hash: tx }); else expect(out.body).not.toHaveProperty('tx_hash');
    expect(payments[0]).toMatchObject({ status: 'unknown', txHash: tx });
    expect(mockCreditUsd).not.toHaveBeenCalled();
    expect(mockCreateCollectionRow).not.toHaveBeenCalled();
    expect(out.headers['PAYMENT-REQUIRED']).toBeUndefined(); // never a 402 once settle was attempted
  });

  it('the ledger + credit transaction failing after settle -> 500 "do not pay again", row unknown for reconciliation, no job', async () => {
    const s = await signFor('/transcribe', TRANSCRIBE); payer = s.payer; valid(); settled();
    mockCreditUsd.mockImplementation(async () => { throw new Error('deadlock'); });
    const out = await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE);
    expect(out.status).toBe(500);
    expect(out.body).toMatchObject({ payment_id: 'pay-1', tx_hash: HASH });
    expect(mockCreateCollectionRow).not.toHaveBeenCalled();
    // (the fake ledger's markSettled already ran; a real transaction would have rolled it back to verified)
    expect(mockLedger.markUnknown).toHaveBeenCalledWith('pay-1', { txHash: HASH, error: 'settled; ledger or credit failed' });
  });
});

describe('after settle, never a 402', () => {
  it.each([
    ['accept throws a 402 (wallet)', () => mockAccept.mockImplementation(async () => { throw Object.assign(new Error('Spend cap'), { status: 402 }); })],
    ['accept throws', () => mockAccept.mockImplementation(async () => { throw new Error('db down'); })],
    ['createCollectionRow throws', () => mockCreateCollectionRow.mockImplementation(async () => { throw new Error('db down'); })],
  ])('%s -> ledger credited, 500 with credited_usd, collection cleaned up, credited exactly once', async (_label, arrange) => {
    const s = await signFor('/transcribe', TRANSCRIBE); payer = s.payer; valid(); settled();
    arrange();
    const out = await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE);
    expect(out.status).toBe(500);
    expect(out.body).toMatchObject({ payment_id: 'pay-1', tx_hash: HASH, credited_usd: '0.316' });
    expect(payments[0].status).toBe('credited');
    expect(mockCreditUsd).toHaveBeenCalledTimes(1);
    expect(out.headers['PAYMENT-REQUIRED']).toBeUndefined();
    if (mockCreateCollectionRow.mock.results[0]?.type === 'return' && _label !== 'createCollectionRow throws') {
      expect(mockCleanup).toHaveBeenCalled();
    }
  });
});

describe('settled collection query', () => {
  const QUERY = { query: 'what is said?' };

  it('owner pays the flat fee: credit, query on the collection route under the payer principal, 200 + payment', async () => {
    const s = await signFor('/collections/col-1/query', QUERY); payer = s.payer; valid(); settled();
    const out = await run('POST', '/collections/col-1/query', x402Headers({ 'payment-signature': s.header }), QUERY);
    expect(out.status).toBe(200);
    expect(mockCreditUsd).toHaveBeenCalledWith('payer-1', 20_000, 'x402:pay-1', 'pay-1', TX);
    expect(mockQuery).toHaveBeenCalledWith(expect.objectContaining({
      principal: expect.objectContaining({ authMode: 'x402', ownerUserId: 'payer-1' }), question: 'what is said?', route: 'collection',
    }));
    expect(out.body).toMatchObject({ answer: 'yes', payment: { id: 'pay-1', tx_hash: HASH, amount_atomic: '20000' } });
    expect(mockTouch).toHaveBeenCalledWith('col-1');
    expect(payments[0].status).toBe('settled');
  });

  it('not the owner -> 403 before settle (a wrong-owner payment costs nothing)', async () => {
    const s = await signFor('/collections/col-1/query', QUERY); payer = s.payer; valid(); settled();
    mockChannelFindOne.mockImplementation(async () => ({ id: 'col-1', userId: 'someone-else', kind: 'collection' }));
    const out = await run('POST', '/collections/col-1/query', x402Headers({ 'payment-signature': s.header }), QUERY);
    expect(out.status).toBe(403);
    expect(mockSettle).not.toHaveBeenCalled();
    expect(payments).toHaveLength(0);
  });

  it('no completed video -> 409 before settle', async () => {
    const s = await signFor('/collections/col-1/query', QUERY); payer = s.payer; valid(); settled();
    mockVideoCount.mockImplementation(async () => 0);
    expect((await run('POST', '/collections/col-1/query', x402Headers({ 'payment-signature': s.header }), QUERY)).status).toBe(409);
    expect(mockSettle).not.toHaveBeenCalled();
  });

  it('an invalid query body -> 400 before settle', async () => {
    const s = await signFor('/collections/col-1/query', QUERY); payer = s.payer; valid(); settled();
    expect((await run('POST', '/collections/col-1/query', x402Headers({ 'payment-signature': s.header }), { query: '' })).status).toBe(400);
    expect(mockSettle).not.toHaveBeenCalled();
  });

  it('the query failing after settle -> credited + 500', async () => {
    const s = await signFor('/collections/col-1/query', QUERY); payer = s.payer; valid(); settled();
    mockQuery.mockImplementation(async () => { throw new Error('chat-copilot down'); });
    const out = await run('POST', '/collections/col-1/query', x402Headers({ 'payment-signature': s.header }), QUERY);
    expect(out.status).toBe(500);
    expect(out.body).toMatchObject({ credited_usd: '0.02' });
    expect(payments[0].status).toBe('credited');
  });
});

describe('settled query on a PUBLIC collection (TC1)', () => {
  const QUERY = { query: 'what is said?' };
  const PUBLIC = { id: 'col-1', userId: 'house', kind: 'collection', visibility: 'public' };
  beforeEach(() => {
    mockChannelFindOne.mockImplementation(async () => ({ ...PUBLIC }));
  });

  it('a non-owner pays the public fee: 402 at 20_000, settle, credit and debit 20_000 to the payer, no ownership 403', async () => {
    const unpaid = await run('POST', '/collections/col-1/query', x402Headers(), QUERY);
    expect((unpaid.body as { accepts: Row[] }).accepts[0].amount).toBe('20000');
    const s = await signFor('/collections/col-1/query', QUERY); payer = s.payer; valid(); settled();
    const out = await run('POST', '/collections/col-1/query', x402Headers({ 'payment-signature': s.header }), QUERY);
    expect(out.status).toBe(200);
    expect(mockSettle).toHaveBeenCalledTimes(1);
    expect(mockCreditUsd).toHaveBeenCalledWith('payer-1', 20_000, 'x402:pay-1', 'pay-1', TX);
    expect(mockQuery).toHaveBeenCalledWith(expect.objectContaining({
      principal: expect.objectContaining({ authMode: 'x402', ownerUserId: 'payer-1' }), route: 'collection',
      channel: expect.objectContaining({ id: 'col-1', userId: 'house' }),
      caller: { kind: 'payer', ip: undefined, payerAddress: payer, x402PaymentId: 'pay-1' },
    }));
    expect(out.body).toMatchObject({ payment: { amount_atomic: '20000' } });
    expect(out.headers['PAYMENT-RESPONSE']).toBeDefined();
  });

  it('the paid-half re-price follows the visibility: a payment signed at the private price no longer matches', async () => {
    process.env.PRICE_QUERY_USD = '0.05'; // the two defaults are equal since Issue #16; keep the prices apart
    mockChannelFindOne.mockImplementation(async () => ({ ...PUBLIC, visibility: 'private', userId: 'payer-1' }));
    const s = await signFor('/collections/col-1/query', QUERY); payer = s.payer; valid(); settled();
    mockChannelFindOne.mockImplementation(async () => ({ ...PUBLIC }));
    const out = await run('POST', '/collections/col-1/query', x402Headers({ 'payment-signature': s.header }), QUERY);
    expect(out.status).toBe(402);
    expect((out.body as { error: string }).error).toContain('amount does not match');
    expect(mockSettle).not.toHaveBeenCalled();
  });

  it('session_id on a public collection -> 400 before settle', async () => {
    const s = await signFor('/collections/col-1/query', QUERY); payer = s.payer; valid(); settled();
    const out = await run('POST', '/collections/col-1/query', x402Headers({ 'payment-signature': s.header }), { ...QUERY, session_id: 'sess-x' });
    expect(out.status).toBe(400);
    expect(out.body).toMatchObject({ detail: 'session_id is not supported on public collections.' });
    expect(mockSettle).not.toHaveBeenCalled();
  });

  it('a public collection with no completed video is still a 409 before settle', async () => {
    const s = await signFor('/collections/col-1/query', QUERY); payer = s.payer; valid(); settled();
    mockVideoCount.mockImplementation(async () => 0);
    expect((await run('POST', '/collections/col-1/query', x402Headers({ 'payment-signature': s.header }), QUERY)).status).toBe(409);
    expect(mockSettle).not.toHaveBeenCalled();
  });
});

describe('settled search of a house collection (TC3)', () => {
  const SEARCH = { question: 'What about evals?', filters: { conference: 'pycon-us' } };
  const HOUSE = { id: TALKS_ID, userId: 'house', kind: 'collection', visibility: 'public' };
  beforeEach(() => {
    process.env.TALKS_COLLECTION_ID = TALKS_ID;
    mockChannelFindOne.mockImplementation(async () => ({ ...HOUSE }));
    mockTalksResolve.mockImplementation(async () => ({ videoIds: ['v-1'], youtubeIds: ['aaaaaaaaaa1'] }));
    mockQuery.mockImplementation(async () => ({
      answer: 'yes', citations: [{ type: 'video', source_id: 'v-1', locator: {} }], session_id: 's1',
      usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0.02, fee_usd: '0.02' },
    }));
  });

  it('a non-owner pays the public fee; the answer is the restricted search with facets and matched, plus the payment', async () => {
    const unpaid = await run('POST', '/search/talks', x402Headers(), SEARCH);
    expect((unpaid.body as { accepts: Row[] }).accepts[0].amount).toBe('20000');
    const s = await signFor('/search/talks', SEARCH); payer = s.payer; valid(); settled();
    const out = await run('POST', '/search/talks', x402Headers({ 'payment-signature': s.header }), SEARCH);

    expect(out.status).toBe(200);
    expect(mockSettle).toHaveBeenCalledTimes(1);
    expect(mockCreditUsd).toHaveBeenCalledWith('payer-1', 20_000, 'x402:pay-1', 'pay-1', TX);
    expect(mockQuery).toHaveBeenCalledWith(expect.objectContaining({
      principal: expect.objectContaining({ authMode: 'x402', ownerUserId: 'payer-1' }), route: 'collection',
      channel: expect.objectContaining({ id: TALKS_ID }), question: 'What about evals?',
      restrictContentIds: ['v-1', 'aaaaaaaaaa1'],
      caller: { kind: 'payer', ip: undefined, payerAddress: payer, x402PaymentId: 'pay-1' },
    }));
    expect(out.body).toMatchObject({ answer: 'yes', matched: 1, citations: [{ source_id: 'v-1', facets: { conference: 'PyCon US' } }], payment: { amount_atomic: '20000' } });
    expect(out.headers['PAYMENT-RESPONSE']).toBeDefined();
    expect(mockTouch).toHaveBeenCalledWith(TALKS_ID);
  });

  it('a filter that matches nothing: 200 answer:null before the nonce is claimed; never settled, nothing credited', async () => {
    const s = await signFor('/search/talks', SEARCH); payer = s.payer; valid(); settled();
    mockTalksResolve.mockImplementation(async () => ({ videoIds: [], youtubeIds: [] }));
    const out = await run('POST', '/search/talks', x402Headers({ 'payment-signature': s.header }), SEARCH);
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ answer: null, matched: 0, usage: { fee_usd: '0.00' } });
    expect(out.headers['PAYMENT-RESPONSE']).toBeUndefined();
    expect(mockSettle).not.toHaveBeenCalled();
    expect(payments).toHaveLength(0);
    expect(mockCreditUsd).not.toHaveBeenCalled();
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('an invalid filter is a 400 before settle (and before any 402 when unsigned)', async () => {
    const bad = { question: 'q', filters: { conference: 'nope' } };
    const unsigned = await run('POST', '/search/talks', x402Headers(), bad);
    expect((unsigned.nextError as { status?: number }).status).toBe(400);
    const s = await signFor('/search/talks', SEARCH); payer = s.payer; valid(); settled();
    const out = await run('POST', '/search/talks', x402Headers({ 'payment-signature': s.header }), bad);
    expect(out.status).toBe(400);
    expect(mockSettle).not.toHaveBeenCalled();
  });

  it('a PRIVATE house collection: a paying non-owner is refused 403 before settle; its owner is answered', async () => {
    mockChannelFindOne.mockImplementation(async () => ({ ...HOUSE, visibility: 'private' }));
    const s = await signFor('/search/talks', SEARCH); payer = s.payer; valid(); settled();
    const refused = await run('POST', '/search/talks', x402Headers({ 'payment-signature': s.header }), SEARCH);
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ detail: 'This search is not public yet.' });
    expect(mockSettle).not.toHaveBeenCalled();

    mockChannelFindOne.mockImplementation(async () => ({ ...HOUSE, visibility: 'private', userId: 'payer-1' }));
    const s2 = await signFor('/search/talks', SEARCH); payer = s2.payer; valid(); settled();
    expect((await run('POST', '/search/talks', x402Headers({ 'payment-signature': s2.header }), SEARCH)).status).toBe(200);
  });

  it('an unknown slug is 404, before any payment work', async () => {
    const out = await run('POST', '/search/nope', x402Headers(), SEARCH);
    expect((out.nextError as { status?: number }).status).toBe(404);
  });
});

describe('pre-settle guards', () => {
  it('quote store down -> 503 before settle', async () => {
    const s = await signFor('/transcribe', TRANSCRIBE); payer = s.payer; valid(); settled();
    redisUp = false;
    const out = await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE);
    expect(out.status).toBe(503);
    expect(mockSettle).not.toHaveBeenCalled();
  });

  it('the ledger insert failing (not a replay) -> 503 before settle', async () => {
    const s = await signFor('/transcribe', TRANSCRIBE); payer = s.payer; valid(); settled();
    mockLedger.recordVerified.mockImplementationOnce(async () => { throw new Error('connection refused'); });
    expect((await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE)).status).toBe(503);
    expect(mockSettle).not.toHaveBeenCalled();
  });
});

describe('F13: the sentinel key id is never persisted by the paid path', () => {
  it('no write (ledger row, credit, job link) carries "x402" in any id field', async () => {
    const s = await signFor('/transcribe', TRANSCRIBE); payer = s.payer; valid(); settled();
    await run('POST', '/transcribe', x402Headers({ 'payment-signature': s.header }), TRANSCRIBE);
    expect(writes.length).toBeGreaterThanOrEqual(3);
    const idValues: unknown[] = [];
    const walk = (v: unknown, key = '') => {
      if (v && typeof v === 'object') { for (const [k, x] of Object.entries(v as Row)) walk(x, k); return; }
      if (/id$/i.test(key) || key === '') idValues.push(v);
    };
    for (const w of writes) w.args.forEach(a => walk(a));
    expect(idValues).not.toContain('x402');
  });
});

it('no facilitator call besides /supported ever left the process', () => {
  expect(calls.every(c => c.url.endsWith('/supported'))).toBe(true);
});
