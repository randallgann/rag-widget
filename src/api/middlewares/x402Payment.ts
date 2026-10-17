import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { getRedisClient } from '../../config/redis';
import { logger } from '../../config/logger';
import { x402Config, x402Problem, X402Config } from '../../config/x402';
import { ProblemError, problems, sendProblem } from './problemDetails';
import { presentedCollectionToken, verifyGatewaySecret } from './v1GatewayTrust';
import type { AcceptInput, IngestQuote } from '../../services/ingest/ingestJobService';
import type { PaymentPayload, PaymentRequirements } from '../../services/x402/x402Protocol';
import type { ProgrammaticPrincipal } from '../../types/programmaticApi';
import { logPaymentFailure } from '../../services/x402/x402Outcomes';

/**
 * The x402 rail's edge on /v1 (T3-P2), mounted in v1Routes immediately before v1EdgeAuth.
 *
 *   1. Inert (next()) unless X402_ENABLED, a valid gateway secret AND `X-LLM-Auth-Mode: x402`
 *      — the header only the APISIX x402 route sets (P4). Keyed traffic and dev without the
 *      gateway never reach the branches below.
 *   2. A configuration problem -> 503 "x402 is not configured: <fixed text>", before any
 *      outbound call; logged once per cause.
 *   3. Eligible (ruling R11): POST /v1/transcribe and POST /v1/collections/:id/query only.
 *      Any other path: a collection token passes to v1EdgeAuth (free reads, P1), else 401.
 *   4. Price: transcribe = ingestJobService.quote for the body (the same quote a keyed caller
 *      is charged; cached under the x402 sentinel, R10); query = the flat fee.
 *   5. No PAYMENT-SIGNATURE -> 402 with PAYMENT-REQUIRED and the identical JSON body (R6). Not
 *      logged: it is price discovery.
 *   6. PAYMENT-SIGNATURE: the paid half, in x402PaidRequest.ts (P3): replay guard, binding,
 *      verify, payer, pre-validation, settle, ledger + credit, then the job or the query.
 *
 * Price and protocol modules load lazily, so requests that stay inert never load the pricing
 * graph or the SDK.
 */

export interface X402RequestContext {
  requirements: PaymentRequirements;
  payload: PaymentPayload;
  /** The transcribe quote the 402 named; null for a collection query. */
  quote: IngestQuote | null;
  resourceUrl: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      x402?: X402RequestContext;
    }
  }
}

export const X402_AUTH_MODE_HEADER = 'x-llm-auth-mode';

/** Bazaar discovery metadata (R9/§2e): what an agent sends and gets back on each paid route. */
async function discoveryFor(eligible: Eligible): Promise<Record<string, unknown>> {
  const { declareDiscoveryExtension } = await import('@x402/extensions/bazaar');
  if (eligible.kind === 'transcribe') {
    return withPost(declareDiscoveryExtension({
      bodyType: 'json',
      input: { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', quality: 'standard' },
      inputSchema: {
        properties: {
          url: { type: 'string', description: 'A YouTube video URL' },
          urls: { type: 'array', items: { type: 'string' } },
          channel_url: { type: 'string', description: 'One YouTube channel (at most 3 videos when paying without a key)' },
          max_videos_per_channel: { type: 'integer', minimum: 1, maximum: X402_MAX_VIDEOS_PER_CHANNEL },
          quality: { type: 'string', enum: ['standard', 'whisper'] },
          language: { type: 'string' },
          title: { type: 'string' },
        },
      },
      output: {
        example: {
          job_id: '00000000-0000-0000-0000-000000000000', collection_id: '00000000-0000-0000-0000-000000000000',
          status: 'queued', collection_token: 'ct_…',
          payment: { id: '00000000-0000-0000-0000-000000000000', network: 'eip155:8453', tx_hash: '0x…', amount_atomic: '316000', payer: '0x…' },
        },
      },
    }));
  }
  return withPost(declareDiscoveryExtension({
    bodyType: 'json',
    input: { query: 'What is said about pricing?' },
    inputSchema: { properties: { query: { type: 'string' }, session_id: { type: 'string' } }, required: ['query'] },
    output: { example: { answer: '…', citations: [], session_id: '…', usage: { fee_usd: '0.05' }, payment: { tx_hash: '0x…' } } },
  }));
}

/**
 * declareDiscoveryExtension leaves info.input.method to the SDK's HTTP server extension,
 * which fills it from the request at 402 time. We drive the protocol ourselves, so we fill it:
 * both paid routes are POST (and the extension's schema requires it).
 */
function withPost(extensions: Record<string, unknown>): Record<string, unknown> {
  const bazaar = extensions.bazaar as { info: { input: Record<string, unknown> } };
  bazaar.info.input = { ...bazaar.info.input, method: 'POST' };
  return extensions;
}
export const PAYMENT_SIGNATURE_HEADER = 'payment-signature';
export const PAYMENT_REQUIRED_HEADER = 'PAYMENT-REQUIRED';

/** The sentinel principal an unpaid x402 quote is priced and cached under (R1, R10). */
export const X402_QUOTE_PRINCIPAL: Readonly<ProgrammaticPrincipal> = Object.freeze<ProgrammaticPrincipal>({
  authMode: 'x402',
  keyId: 'x402',
  publicKeyId: 'x402',
  ownerUserId: '',
  scopes: ['write'],
  allChannels: true,
  allowedChannelIds: [],
  rateLimitPerMinute: 30,
  tokenBudgetPeriod: null,
});

const COLLECTION_QUERY_PATH = /^\/collections\/([^/]+)\/query\/?$/;
const loggedProblems = new Set<string>();
let lastUnavailableWarnMs = 0;

export function unavailable(detail: string, retryAfterSeconds?: number): ProblemError {
  return new ProblemError({ status: 503, title: 'Service unavailable', detail, typeSlug: 'x402-unavailable', retryAfterSeconds });
}

function isActive(req: Request, config: X402Config): boolean {
  return config.enabled && verifyGatewaySecret(req) && req.header(X402_AUTH_MODE_HEADER) === 'x402';
}

export type Eligible = { kind: 'transcribe' } | { kind: 'query'; collectionId: string };

function eligibility(req: Request): Eligible | null {
  if (req.method !== 'POST') return null;
  if (req.path === '/transcribe' || req.path === '/transcribe/') return { kind: 'transcribe' };
  const match = COLLECTION_QUERY_PATH.exec(req.path);
  return match ? { kind: 'query', collectionId: match[1] } : null;
}

interface Priced {
  priceUsdMicros: number;
  quote: IngestQuote | null;
  description: string;
}

/** R14: an unpaid x402 transcribe may expand at most this many videos from at most one channel/handle/playlist. */
export const X402_MAX_VIDEOS_PER_CHANNEL = 3;
export const X402_MAX_CHANNEL_URLS = 1;

/**
 * R14 caps for keyless callers, checked BEFORE any YouTube call (keyed callers keep the
 * INGEST_* limits). Every unified source field counts (url, urls, channel_url, channel_urls),
 * classified by the same list and parser ingest expands with (sourceList + parseYouTubeUrl):
 * at most ONE expandable source (channel, handle or playlist), at most 3 videos from it, and
 * 3 when the request gives no max_videos_per_channel. Explicit video URLs are not capped here.
 */
function capX402Input(input: AcceptInput, sourceList: (i: AcceptInput) => string[], parse: (u: string) => { kind: string }): AcceptInput {
  const expandable = sourceList(input).filter(u => ['channel', 'handle', 'playlist'].includes(parse(u).kind)).length;
  const errors: { field: string; message: string }[] = [];
  if (expandable > X402_MAX_CHANNEL_URLS) {
    errors.push({ field: 'channel_urls', message: `at most ${X402_MAX_CHANNEL_URLS} channel, handle or playlist per paid request (in any of url, urls, channel_url, channel_urls)` });
  }
  const perChannel = input.max_videos_per_channel;
  if (perChannel !== undefined && (typeof perChannel !== 'number' || perChannel > X402_MAX_VIDEOS_PER_CHANNEL)) {
    errors.push({ field: 'max_videos_per_channel', message: `at most ${X402_MAX_VIDEOS_PER_CHANNEL} for a paid request without an API key` });
  }
  if (errors.length > 0) {
    throw problems.badRequest('Request exceeds the limits for paying without an API key.', errors);
  }
  return expandable > 0 && perChannel === undefined ? { ...input, max_videos_per_channel: X402_MAX_VIDEOS_PER_CHANNEL } : input;
}

/** A URL with only its scheme and host lower-cased: YouTube video ids in paths/queries are case-sensitive. */
function normalizedUrl(value: string): string {
  const trimmed = value.trim();
  try {
    const url = new URL(trimmed);
    return `${url.protocol.toLowerCase()}//${url.host.toLowerCase()}${url.pathname}${url.search}${url.hash}`;
  } catch {
    return trimmed;
  }
}

/**
 * The quote-relevant request, normalized (R14): sorted keys, trimmed strings, URL scheme and
 * host lower-cased, URL lists sorted. Two bodies that would expand to the same videos at the
 * same tier hash alike; the title (not priced) never takes part.
 */
export function quoteBodyHash(input: AcceptInput): string {
  const norm: Record<string, unknown> = {};
  for (const key of Object.keys(input).sort()) {
    const value = (input as Record<string, unknown>)[key];
    if (value === undefined) continue;
    if (Array.isArray(value)) norm[key] = value.map(v => (typeof v === 'string' ? normalizedUrl(v) : v)).sort();
    else if (typeof value === 'string') norm[key] = /url$/.test(key) ? normalizedUrl(value) : value.trim();
    else norm[key] = value;
  }
  return crypto.createHash('sha256').update(JSON.stringify(norm)).digest('hex');
}

const QUOTE_BODY_PREFIX = 'v1:x402-quote-body:';

async function priceTranscribe(req: Request): Promise<Priced> {
  const [{ ingestJobService, limits }, { sourceInput }, { sourceList }, { parseYouTubeUrl }] = await Promise.all([
    import('../../services/ingest/ingestJobService'),
    import('../controllers/v1/v1CollectionController'),
    import('../../services/ingest/sourceList'),
    import('../../services/youtube/urlResolver'),
  ]);
  const principal = { ...X402_QUOTE_PRINCIPAL, allowedChannelIds: [] };
  const input = capX402Input(sourceInput(req.body), sourceList, parseYouTubeUrl);

  // R14: an identical body re-uses its live quote (same quote_id and amount) instead of
  // expanding YouTube again. Redis down -> compute without caching; never fail the 402 on it.
  const redis = getRedisClient();
  const cacheKey = `${QUOTE_BODY_PREFIX}${quoteBodyHash(input)}`;
  let quote: IngestQuote | null = null;
  if (redis) {
    try {
      const cached = await redis.get(cacheKey);
      const parsed = cached ? (JSON.parse(cached) as IngestQuote) : null;
      // Only while the quote itself is still live and unspent.
      if (parsed?.quote_id && await ingestJobService.peekQuote(principal, parsed.quote_id)) quote = parsed;
    } catch {
      quote = null;
    }
  }
  if (!quote) {
    quote = await ingestJobService.quote(principal, null, input);
    if (redis && quote.quote_id) {
      try {
        await redis.set(cacheKey, JSON.stringify(quote), 'EX', limits().quoteTtlSeconds);
      } catch {
        // a cache miss next time, nothing more
      }
    }
  }
  if (quote.price_usd_micros <= 0) {
    throw problems.badRequest('Nothing to transcribe: every requested video was rejected.', [
      { field: 'url', message: 'no billable video in the request' },
    ]);
  }
  if (!quote.quote_id) {
    // Without a cached quote the payment cannot be bound to a price (R10): refuse to ask for one.
    throw unavailable('x402 quotes are temporarily unavailable; retry shortly');
  }
  const videos = quote.videos_accepted;
  return {
    priceUsdMicros: quote.price_usd_micros,
    quote,
    description: `Transcribe ${videos} YouTube video${videos === 1 ? '' : 's'} (${quote.billed_minutes} billed minutes)`,
  };
}

export async function priceQuery(collectionId: string): Promise<Priced> {
  const [{ default: Channel }, { loadPricingConfig, queryFee }] = await Promise.all([
    import('../../db/models/Channel'),
    import('../../services/pricing/pricingService'),
  ]);
  let collection: { kind: string } | null = null;
  try {
    collection = await Channel.findOne({ where: { id: collectionId }, attributes: ['id', 'kind'] });
  } catch {
    collection = null; // a malformed id makes Postgres throw on the uuid cast
  }
  if (!collection || collection.kind !== 'collection') {
    throw problems.notFound(`Collection '${collectionId}' does not exist.`);
  }
  // Ownership is checked in P3, once the payer is known.
  const fee = queryFee(loadPricingConfig());
  if (!Number.isSafeInteger(fee) || fee <= 0) {
    throw unavailable('x402 is not configured: the collection query fee is not set');
  }
  return { priceUsdMicros: fee, quote: null, description: `Query collection ${collectionId}` };
}

function warnUnavailableThrottled(): void {
  const now = Date.now();
  if (now - lastUnavailableWarnMs >= 60_000) {
    lastUnavailableWarnMs = now;
    logger.warn('x402: the facilitator did not answer /supported; answering 503');
  }
}

export const x402Payment = async (req: Request, res: Response, next: NextFunction) => {
  const config = x402Config();
  if (!isActive(req, config)) {
    return next();
  }

  const problem = x402Problem(config);
  if (problem) {
    if (!loggedProblems.has(problem.code)) {
      loggedProblems.add(problem.code);
      logPaymentFailure({
        event: 'x402-not-configured', cause: 'config', category: problem.code,
        network: config.network, resource: null, payTo: config.payTo, amountAtomic: null,
      });
    }
    return sendProblem(res, unavailable(`x402 is not configured: ${problem.text}`));
  }

  const eligible = eligibility(req);
  if (!eligible) {
    if (presentedCollectionToken(req) !== undefined) {
      return next(); // v1EdgeAuth resolves the token (free reads)
    }
    return sendProblem(res, problems.unauthorized('This endpoint needs an API key or a collection token.'));
  }

  try {
    const signature = req.header(PAYMENT_SIGNATURE_HEADER);
    if (signature !== undefined) {
      // The paid half (P3): replay guard, binding, verify, settle, credit, the job or query.
      const { handleSignedPayment } = await import('./x402PaidRequest');
      return await handleSignedPayment(req, res, next, { config, eligible, signature });
    }
    await sendPaymentRequired(req, res, config, eligible);
  } catch (error: unknown) {
    if (error instanceof Error && error.name === 'X402UnavailableError') {
      warnUnavailableThrottled();
      return sendProblem(res, unavailable('x402 facilitator unavailable; retry shortly'));
    }
    return next(error);
  }
};

/**
 * A fresh 402 for this request: re-priced now (a new quote for transcribe), with
 * PAYMENT-REQUIRED and the identical JSON body (R6). `error` names why a payment was not
 * accepted; `extraHeaders` carries a PAYMENT-RESPONSE on a refused settle.
 */
export async function sendPaymentRequired(
  req: Request,
  res: Response,
  config: X402Config,
  eligible: Eligible,
  error?: string,
  extraHeaders: Record<string, string> = {}
): Promise<void> {
  const priced = eligible.kind === 'transcribe' ? await priceTranscribe(req) : await priceQuery(eligible.collectionId);
  const protocol = await import('../../services/x402/x402Protocol');
  const resourceUrl = `${config.publicOrigin}${req.originalUrl}`;
  const requirements = await protocol.buildRequirements({
    priceUsdMicros: priced.priceUsdMicros,
    quoteId: priced.quote?.quote_id ?? null,
    quoteExpiresAt: priced.quote?.expires_at ?? null,
  }, config);
  // Discovery (Bazaar) travels on the plain 402 only, never on a failure 402.
  const discovery = error === undefined ? await discoveryFor(eligible) : undefined;
  const answer = await protocol.paymentRequired({ requirements, resourceUrl, description: priced.description, error, discovery }, config);
  for (const [name, value] of Object.entries(extraHeaders)) res.setHeader(name, value);
  res.setHeader(PAYMENT_REQUIRED_HEADER, answer.header);
  res.status(402).json(answer.body);
}

/** For tests: forget which configuration problems were already logged. */
export function resetX402PaymentForTests(): void {
  loggedProblems.clear();
  lastUnavailableWarnMs = 0;
}
