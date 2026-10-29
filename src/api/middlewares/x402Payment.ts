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
 *   3. Eligible (ruling R11): POST /v1/transcribe and POST /v1/collections/:id/query, plus
 *      POST /v1/search/:slug (TC3, a house collection's query, priced like it).
 *      Any other path: a collection token passes to v1EdgeAuth (free reads, P1), else 401.
 *   4. Price: transcribe = ingestJobService.quote for the body (the same quote a keyed caller
 *      is charged; cached under the x402 sentinel, R10); query = the flat fee.
 *   5. No PAYMENT-SIGNATURE -> 402 with PAYMENT-REQUIRED and the identical JSON body (R6). Not
 *      logged: it is price discovery. Except (TC1 §8.4): a query on a PUBLIC collection with a
 *      completed video is answered free (200, no PAYMENT-REQUIRED, no PAYMENT-RESPONSE) while
 *      the client IP's daily allowance lasts; then the 402 at the public price. A search (TC3)
 *      validates its body and filters first (400 before any 402); a filter that matches nothing
 *      on a public house collection answers 200 answer:null, free, using no unit.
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

/**
 * Bazaar discovery metadata (R9/§2e): what an agent sends on each paid route. Kept minimal
 * on purpose (T3 live rework 1): the whole PaymentRequired travels base64 in the
 * PAYMENT-REQUIRED header, which v2 clients read exclusively and echo `extensions` from, so
 * Bazaar must stay in it, and the header must stay under 3 KiB (size-asserted in the tests).
 * No output example; one input example; the smallest schema. The full contract is OpenAPI.
 */
async function discoveryFor(eligible: Eligible): Promise<Record<string, unknown>> {
  const { declareDiscoveryExtension } = await import('@x402/extensions/bazaar');
  if (eligible.kind === 'transcribe') {
    return withPost(declareDiscoveryExtension({
      bodyType: 'json',
      input: { url: 'https://youtu.be/dQw4w9WgXcQ' },
      inputSchema: { properties: { url: { type: 'string' }, quality: { enum: ['standard', 'whisper'] } }, required: ['url'] },
    }));
  }
  if (eligible.kind === 'search') {
    return withPost(declareDiscoveryExtension({
      bodyType: 'json',
      input: { question: 'What did speakers say about evals?', filters: { year: 2026 } },
      inputSchema: { properties: { question: { type: 'string' }, filters: { type: 'object' } }, required: ['question'] },
    }));
  }
  return withPost(declareDiscoveryExtension({
    bodyType: 'json',
    input: { query: 'What is said about pricing?' },
    inputSchema: { properties: { query: { type: 'string' } }, required: ['query'] },
  }));
}

/**
 * declareDiscoveryExtension leaves info.input.method to the SDK's HTTP server extension,
 * which fills it from the request at 402 time. We drive the protocol ourselves, so we fill it:
 * every paid route is POST (and the extension's schema requires it).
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
  budgetUsdMicrosPeriod: null,
});

const COLLECTION_QUERY_PATH = /^\/collections\/([^/]+)\/query\/?$/;
const SEARCH_PATH = /^\/search\/([^/]+)\/?$/;
const loggedProblems = new Set<string>();
let lastUnavailableWarnMs = 0;

export function unavailable(detail: string, retryAfterSeconds?: number): ProblemError {
  return new ProblemError({ status: 503, title: 'Service unavailable', detail, typeSlug: 'x402-unavailable', retryAfterSeconds });
}

function isActive(req: Request, config: X402Config): boolean {
  return config.enabled && verifyGatewaySecret(req) && req.header(X402_AUTH_MODE_HEADER) === 'x402';
}

export type Eligible = { kind: 'transcribe' } | { kind: 'query'; collectionId: string } | { kind: 'search'; slug: string };

function eligibility(req: Request): Eligible | null {
  if (req.method !== 'POST') return null;
  if (req.path === '/transcribe' || req.path === '/transcribe/') return { kind: 'transcribe' };
  const match = COLLECTION_QUERY_PATH.exec(req.path);
  if (match) return { kind: 'query', collectionId: match[1] };
  const search = SEARCH_PATH.exec(req.path);
  return search ? { kind: 'search', slug: search[1] } : null;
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
  const [{ default: Channel }, { loadPricingConfig, queryFeeFor }] = await Promise.all([
    import('../../db/models/Channel'),
    import('../../services/pricing/pricingService'),
  ]);
  let collection: { kind: string; visibility: string } | null = null;
  try {
    collection = await Channel.findOne({ where: { id: collectionId }, attributes: ['id', 'kind', 'visibility'] });
  } catch {
    collection = null; // a malformed id makes Postgres throw on the uuid cast
  }
  if (!collection || collection.kind !== 'collection') {
    throw problems.notFound(`Collection '${collectionId}' does not exist.`);
  }
  // Ownership is checked in P3, once the payer is known (a public collection has none to check).
  // The fee follows the visibility (TC1 D1): the public fee, or the private one.
  const fee = queryFeeFor(collection, loadPricingConfig());
  if (!Number.isSafeInteger(fee) || fee <= 0) {
    throw unavailable('x402 is not configured: the collection query fee is not set');
  }
  return { priceUsdMicros: fee, quote: null, description: `Query collection ${collectionId}` };
}

/** A search is priced as a query of its house collection (TC3): 404 for an unknown slug, 503 unconfigured. */
export async function priceSearch(slug: string): Promise<Priced> {
  const { houseCollection } = await import('../../services/search/houseCollections');
  const house = houseCollection(slug);
  const priced = await priceQuery(house.collectionId);
  return { ...priced, description: house.description };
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
    if (eligible.kind === 'query' && await answerFreePublicQuery(req, res, eligible.collectionId)) {
      return;
    }
    if (eligible.kind === 'search' && await answerUnpaidSearch(req, res, eligible.slug)) {
      return;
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

/** The keyless caller of a free public answer: no account, nothing billed, the x402 key sentinel. */
const ANONYMOUS_QUERY_PRINCIPAL: Readonly<ProgrammaticPrincipal> = Object.freeze<ProgrammaticPrincipal>({
  ...X402_QUOTE_PRINCIPAL,
  scopes: ['query'],
});

/**
 * TC1 §8.4, an unsigned keyless query. On a PUBLIC collection with a completed video: the body
 * is validated (400), session_id refused (400), then one unit of the client IP's free allowance
 * is consumed and the query answered free (200, no payment headers; the unit is refunded if
 * the query fails). A missing collection or plain channel is the 404 priceQuery gives. Returns
 * false, having sent nothing, for a private or not-ready collection or when no unit is left
 * (Redis down included): the caller sends today's 402, at the public fee for a public one.
 */
async function answerFreePublicQuery(req: Request, res: Response, collectionId: string): Promise<boolean> {
  const [{ default: Channel }, { default: Video }] = await Promise.all([
    import('../../db/models/Channel'),
    import('../../db/models/Video'),
  ]);
  let collection: InstanceType<typeof Channel> | null = null;
  try {
    collection = await Channel.findOne({ where: { id: collectionId } });
  } catch {
    collection = null; // a malformed id makes Postgres throw on the uuid cast
  }
  if (!collection || collection.kind !== 'collection') {
    // The same 404 priceQuery would give, without a second lookup.
    throw problems.notFound(`Collection '${collectionId}' does not exist.`);
  }
  if (collection.visibility !== 'public') {
    return false;
  }
  const [{ validateCollectionQueryBody }, { v1QueryService }, { refusePublicSession }, { consumeFree }] = await Promise.all([
    import('../controllers/v1/v1CollectionController'),
    import('../../services/v1/v1QueryService'),
    import('../../services/v1/publicCollection'),
    import('../../services/v1/publicAllowance'),
  ]);
  const body = validateCollectionQueryBody(req.body);
  refusePublicSession(collection, body.session_id);
  if (await Video.count({ where: { channelId: collection.id, processingStatus: 'completed' } }) === 0) {
    return false;
  }
  const unit = await consumeFree({ kind: 'ip', ip: req.ip });
  if (!unit) {
    return false;
  }
  const result = await v1QueryService.query({
    principal: { ...ANONYMOUS_QUERY_PRINCIPAL, allowedChannelIds: [] },
    channel: collection,
    question: body.query,
    route: 'collection',
    caller: { kind: 'anon', ip: req.ip, freeUnit: unit },
  });
  res.status(200).json(result);
  return true;
}

/**
 * TC3, an unsigned keyless search. The slug (404 / 503), the body and the filters (400) are
 * checked first, so an invalid request never gets a 402. On a PUBLIC house collection: a filter
 * that matched nothing answers 200 answer:null, free, using no unit; otherwise, with a completed
 * video and a unit of the client IP's free allowance, the search is answered free (the unit is
 * refunded if it fails). Returns false, having sent nothing, for a private house collection, one
 * not ready, or no unit left: the caller sends the 402.
 */
async function answerUnpaidSearch(req: Request, res: Response, slug: string): Promise<boolean> {
  const search = await import('../../services/search/searchService');
  const prepared = await search.prepareSearch(slug, req.body);
  if (prepared.collection.visibility !== 'public') {
    return false;
  }
  const restriction = await search.resolveSearch(prepared);
  if (search.isEmptyMatch(restriction)) {
    res.status(200).json(search.emptySearchResult());
    return true;
  }
  const [{ default: Video }, { consumeFree }] = await Promise.all([
    import('../../db/models/Video'),
    import('../../services/v1/publicAllowance'),
  ]);
  if (await Video.count({ where: { channelId: prepared.collection.id, processingStatus: 'completed' } }) === 0) {
    return false;
  }
  const unit = await consumeFree({ kind: 'ip', ip: req.ip });
  if (!unit) {
    return false;
  }
  const result = await search.runSearch(prepared, restriction, { ...ANONYMOUS_QUERY_PRINCIPAL, allowedChannelIds: [] }, {
    kind: 'anon', ip: req.ip, freeUnit: unit,
  });
  res.status(200).json(result);
  return true;
}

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
  const priced = eligible.kind === 'transcribe'
    ? await priceTranscribe(req)
    : eligible.kind === 'search' ? await priceSearch(eligible.slug) : await priceQuery(eligible.collectionId);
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
