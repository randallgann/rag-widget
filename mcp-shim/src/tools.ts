// The MCP tools (the six M4 tools, the seven T4 collection tools and TC3's search_talks), each mapping 1:1 onto a /v1 operation. Input schemas are
// derived from openapi/openapi-v1.yaml (the source of truth). The shim adds no
// business logic: a tool call is validated against its schema, translated to a
// /v1 request, and the key is forwarded. Scopes shown here are the SAME scopes
// /v1 requires; they are enforced downstream (M1–M3), not by the shim — they
// are documented so the tool descriptions match the contract.

import { z, ZodRawShape } from 'zod';
import { V1Request } from './v1Client';

/** Action scope /v1 requires for the tool (enforced by the gateway, not here). */
export type Scope = 'query' | 'read' | 'write';

export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  scope: Scope;
  /** Zod raw shape → advertised as the tool inputSchema (JSON Schema). */
  inputShape: ZodRawShape;
  /** Whether the tool only reads (surfaced as an MCP readOnlyHint annotation). */
  readOnly: boolean;
  /**
   * Whether a keyless caller may pay for it by x402 (`_meta['x402/payment']`): only the paid /v1
   * routes (T3 R11, TC3). A payment on any other tool is refused before any /v1 call.
   */
  payable: boolean;
  /** Translate validated tool args into the corresponding /v1 request. */
  toRequest(args: Record<string, unknown>): Omit<V1Request, 'credential' | 'requestId'>;
}

const sourceType = z.enum(['video', 'document', 'website']);
const sourceStatus = z.enum(['queued', 'ingesting', 'indexing', 'ready', 'error']);

function seg(value: unknown): string {
  return encodeURIComponent(String(value));
}

// --- add_source body: discriminated union on `type` (mirrors CreateSourceRequest) ---
const createVideoSource = z.object({
  type: z.literal('video'),
  youtube_video_id: z.string().describe('YouTube video id, e.g. dQw4w9WgXcQ.'),
});
const createDocumentSource = z.object({
  type: z.literal('document'),
  file_id: z.string().optional().describe('Id from a prior upload.'),
  url: z.string().url().optional().describe('Public document URL.'),
  mime_type: z.string().optional().describe('e.g. application/pdf.'),
});
const createWebsiteSource = z.object({
  type: z.literal('website'),
  url: z.string().url().describe('URL to crawl.'),
  crawl_depth: z.number().int().min(0).max(5).optional().describe('Crawl depth (default 1).'),
});
const createSourceRequest = z.discriminatedUnion('type', [
  createVideoSource,
  createDocumentSource,
  createWebsiteSource,
]);

// --- T4 collection tools: shared shapes (mirror IngestSourceInput / QuoteRequest) ---

/** Every T4 description ends with this: the prices it quotes are defaults, not promises. */
export const PRICE_NOTE = 'Prices are the service defaults; `quote` returns the exact price.';
/** The ingest price line (pricingService DEFAULT_PRICING; billed minutes = max(1, ceil(s/60))). */
export const INGEST_PRICES =
  '$0.01/min standard, $0.03/min whisper by default, 1-minute minimum per video.';
/** Polling guidance for the ingest tools and get_status. */
/** The keyless (x402) sentence for the payable tools (T4 R2). */
export const X402_PAYABLE =
  'Without an API key this tool is payable in USDC via x402: the first call returns a ' +
  'payment-required result (`isError` with the payment requirements in `structuredContent`); an ' +
  "x402-aware MCP client signs and retries the same call with `_meta['x402/payment']`, and the " +
  "receipt returns in the result's `_meta['x402/payment-response']`. Never pay again after a 409 " +
  '(already presented) or 502 (settlement unknown) result.';
/** The conferences of the Conference Talks collection, in /v1's order (src/services/search/adapters/talks.ts). */
export const TALK_CONFERENCE_SLUGS = [
  'ai-engineer-worlds-fair', 'ai-engineer-europe', 'kubecon-eu', 'google-cloud-next', 'microsoft-build',
  'pycon-us', 'google-io', 'code-with-claude', 'openai-devday', 'langchain-interrupt',
] as const;
export const POLLING =
  'Poll `get_status` every 10–30 s until `status` is completed, partial or failed; ' +
  '`completed` means every accepted video is transcribed and indexed, so the collection is queryable.';

const ingestShape = {
  url: z.string().url().optional().describe('One YouTube URL (video, @handle, /channel/UC…, or playlist).'),
  urls: z.array(z.string().url()).optional().describe('Several YouTube URLs.'),
  channel_url: z.string().optional().describe('`https://www.youtube.com/@handle`, `/channel/UC…`, or a playlist URL.'),
  channel_urls: z.array(z.string()).optional().describe('Several channel or playlist URLs.'),
  max_videos_per_channel: z.number().int().min(1).max(200).optional()
    .describe('Newest-first cap on eligible videos per channel or playlist (default 25); Shorts and videos below min_duration_seconds are skipped before the cap.'),
  exclude_shorts: z.boolean().optional()
    .describe('Skip videos of 3 minutes or less when expanding a channel or playlist (default true); explicit video URLs are never skipped.'),
  min_duration_seconds: z.number().int().min(0).max(14400).optional()
    .describe('Skip expanded videos shorter than this many seconds.'),
  quality: z.enum(['standard', 'whisper']).optional().describe('Transcription quality (default standard).'),
  language: z.string().optional().describe('Optional BCP-47 hint for transcription, e.g. en.'),
};
const quoteIdShape = {
  quote_id: z.string().optional()
    .describe('A `quote_id` from `quote`: charges exactly the quoted price (400 if unknown or expired).'),
};
const idempotencyShape = {
  idempotency_key: z.string().max(255).optional().describe('Idempotency-Key for safe retries.'),
};

/** Split the tool-only `idempotency_key` off the body. */
function withIdempotency(args: Record<string, unknown>): { body: Record<string, unknown>; idempotencyKey?: string } {
  const { idempotency_key, ...body } = args;
  return { body, idempotencyKey: idempotency_key as string | undefined };
}

export const TOOLS: ToolDefinition[] = [
  {
    name: 'query_channel',
    title: 'Query a channel',
    description:
      'Run a retrieval-augmented query against a channel\'s indexed knowledge base and ' +
      'return a generated answer with citations. Maps to POST /v1/query. Requires the ' +
      "key's `query` scope and access to the channel. Charged: $0.02 flat per call by default. " + PRICE_NOTE,
    scope: 'query',
    readOnly: true,
    payable: false,
    inputShape: {
      channel_id: z.string().describe('Channel to query. The key must be scoped to it.'),
      query: z.string().min(1).max(4000).describe('The natural-language question.'),
      session_id: z.string().optional().describe('Optional session for multi-turn continuity.'),
      top_k: z.number().int().min(1).max(20).optional().describe('Chunks to retrieve (default 5).'),
      source_types: z.array(sourceType).optional().describe('Restrict retrieval to these source types.'),
      idempotency_key: z.string().max(255).optional().describe('Idempotency-Key for safe retries.'),
    },
    toRequest(args) {
      const { idempotency_key, ...body } = args;
      return {
        method: 'POST',
        path: '/query',
        body,
        idempotencyKey: idempotency_key as string | undefined,
      };
    },
  },
  {
    name: 'list_channels',
    title: 'List channels',
    description:
      'List the channels the calling key is scoped to. Maps to GET /v1/channels. ' +
      "Cursor-paginated. Requires the key's `read` scope.",
    scope: 'read',
    readOnly: true,
    payable: false,
    inputShape: {
      limit: z.number().int().min(1).max(100).optional().describe('Max items (default 25).'),
      cursor: z.string().optional().describe('Opaque pagination cursor from a prior response.'),
    },
    toRequest(args) {
      return {
        method: 'GET',
        path: '/channels',
        query: { limit: args.limit as number | undefined, cursor: args.cursor as string | undefined },
      };
    },
  },
  {
    name: 'list_sources',
    title: 'List sources in a channel',
    description:
      'List the sources (video/document/website) in a channel, optionally filtered by ' +
      'type or status. Maps to GET /v1/channels/{channelId}/sources. Cursor-paginated. ' +
      "Requires the key's `read` scope.",
    scope: 'read',
    readOnly: true,
    payable: false,
    inputShape: {
      channel_id: z.string().describe('Channel whose sources to list.'),
      limit: z.number().int().min(1).max(100).optional().describe('Max items (default 25).'),
      cursor: z.string().optional().describe('Opaque pagination cursor.'),
      type: sourceType.optional().describe('Filter by source type.'),
      status: sourceStatus.optional().describe('Filter by processing status.'),
    },
    toRequest(args) {
      return {
        method: 'GET',
        path: `/channels/${seg(args.channel_id)}/sources`,
        query: {
          limit: args.limit as number | undefined,
          cursor: args.cursor as string | undefined,
          type: args.type as string | undefined,
          status: args.status as string | undefined,
        },
      };
    },
  },
  {
    name: 'get_source',
    title: 'Get a source',
    description:
      'Fetch a single source and its processing status (type-specific provenance ' +
      "included). Maps to GET /v1/sources/{sourceId}. Requires the key's `read` scope.",
    scope: 'read',
    readOnly: true,
    payable: false,
    inputShape: {
      source_id: z.string().describe('Source identifier, e.g. src_71b0e4.'),
    },
    toRequest(args) {
      return { method: 'GET', path: `/sources/${seg(args.source_id)}` };
    },
  },
  {
    name: 'add_source',
    title: 'Add a source to a channel',
    description:
      'Add a source to a channel and begin background ingestion. Maps to ' +
      'POST /v1/channels/{channelId}/sources. Only `type: video` is processed today; ' +
      '`document` and `website` are reserved and return a 501 error until released. ' +
      "Charged from the key owner's prepaid balance at the ingest rate: " + INGEST_PRICES + ' ' +
      'A short balance returns a 402 error. ' +
      "Requires the key's `write` scope.",
    scope: 'write',
    readOnly: false,
    payable: false,
    inputShape: {
      channel_id: z.string().describe('Channel to add the source to.'),
      source: createSourceRequest.describe('The source to add (discriminated on `type`).'),
      idempotency_key: z.string().max(255).optional().describe('Idempotency-Key for safe retries.'),
    },
    toRequest(args) {
      return {
        method: 'POST',
        path: `/channels/${seg(args.channel_id)}/sources`,
        body: args.source,
        idempotencyKey: args.idempotency_key as string | undefined,
      };
    },
  },
  {
    name: 'get_usage',
    title: 'Get usage and spend',
    description:
      'Get usage and spend in dollars for the calling key: the account balance (wallet_usd), ' +
      "this period's spend (consumed_usd), query count, and budget remaining. Maps to GET /v1/usage. " +
      "Requires the key's `read` scope.",
    scope: 'read',
    readOnly: true,
    payable: false,
    inputShape: {
      period: z.enum(['current', 'previous']).optional().describe('Billing period (default current).'),
    },
    toRequest(args) {
      return { method: 'GET', path: '/usage', query: { period: args.period as string | undefined } };
    },
  },
  {
    name: 'quote',
    title: 'Quote an ingest',
    description:
      'Free. Expand YouTube URLs exactly as an ingest would and return the price, the per-video ' +
      'lines and the per-source rejections. Maps to POST /v1/quote. ' + INGEST_PRICES + ' ' +
      'The `quote_id` is valid for 15 minutes; pass it to `transcribe` or `add_sources` to be ' +
      'charged exactly this price. Pass `collection_id` to price against an existing collection ' +
      "(videos already in it are free). At least one of url, urls, channel_url, channel_urls. Requires the key's `read` scope. " +
      PRICE_NOTE,
    scope: 'read',
    readOnly: true,
    payable: false,
    inputShape: {
      ...ingestShape,
      collection_id: z.string().optional().describe('Price against this collection (videos already in it are free).'),
    },
    toRequest(args) {
      return { method: 'POST', path: '/quote', body: args };
    },
  },
  {
    name: 'transcribe',
    title: 'Transcribe into a new collection',
    description:
      'Charged. Create a collection and start an ingest job for the given YouTube URLs in one ' +
      'call. Maps to POST /v1/transcribe. ' + INGEST_PRICES + ' ' +
      'Pass a `quote_id` from `quote` to be charged exactly that price. Returns `job_id`, ' +
      '`collection_id` and `collection_token` (`ct_…`, shown once: store it; it reads this ' +
      'collection without an API key). ' + POLLING + ' ' +
      "With an API key it needs the key's `write` scope. " + X402_PAYABLE + ' ' +
      'Keyless `transcribe` takes one channel-like source and at most 3 videos. ' + PRICE_NOTE,
    scope: 'write',
    readOnly: false,
    payable: true,
    inputShape: {
      ...ingestShape,
      ...quoteIdShape,
      title: z.string().optional().describe('Title for the new collection (default: generated).'),
      ...idempotencyShape,
    },
    toRequest(args) {
      const { body, idempotencyKey } = withIdempotency(args);
      return { method: 'POST', path: '/transcribe', body, idempotencyKey };
    },
  },
  {
    name: 'create_collection',
    title: 'Create an empty collection',
    description:
      'Free. Create an empty collection to add sources to later with `add_sources`. Maps to ' +
      'POST /v1/collections. Returns the collection and its `collection_token` (`ct_…`, shown ' +
      "once: store it; absent on an idempotent replay). API key required (the key's `write` scope). " +
      PRICE_NOTE,
    scope: 'write',
    readOnly: false,
    payable: false,
    inputShape: {
      title: z.string().describe('Display name for the collection.'),
      ...idempotencyShape,
    },
    toRequest(args) {
      const { body, idempotencyKey } = withIdempotency(args);
      return { method: 'POST', path: '/collections', body, idempotencyKey };
    },
  },
  {
    name: 'add_sources',
    title: 'Add YouTube sources to a collection',
    description:
      'Charged like `transcribe`. Expand the given YouTube URLs, charge for the new work and ' +
      'start an ingest job in an existing collection. Maps to POST /v1/collections/{collectionId}/sources. ' +
      INGEST_PRICES + ' Videos already in the collection are free. Pass a `quote_id` from `quote` ' +
      'to be charged exactly that price. ' + POLLING + ' ' +
      "API key required (the key's `write` scope). " + PRICE_NOTE,
    scope: 'write',
    readOnly: false,
    payable: false,
    inputShape: {
      collection_id: z.string().describe('Collection to add the sources to.'),
      ...ingestShape,
      ...quoteIdShape,
      ...idempotencyShape,
    },
    toRequest(args) {
      const { body, idempotencyKey } = withIdempotency(args);
      const { collection_id, ...rest } = body;
      return { method: 'POST', path: `/collections/${seg(collection_id)}/sources`, body: rest, idempotencyKey };
    },
  },
  {
    name: 'get_status',
    title: 'Get an ingest job',
    description:
      'Free. Get an ingest job started by `transcribe` or `add_sources`. Maps to GET /v1/jobs/{jobId}. ' +
      'Poll every 10–30 s until `status` is completed, partial or failed (terminal). `completed` ' +
      'means every accepted video is transcribed and indexed, so the collection is queryable; ' +
      '`partial` means some videos failed and were credited back (`credited_usd`); ' +
      '`videos.completed` / `videos.failed` count progress. Works with an API key or the ' +
      "collection's `ct_` token as the bearer. " + PRICE_NOTE,
    scope: 'read',
    readOnly: true,
    payable: false,
    inputShape: {
      job_id: z.string().describe('The `job_id` from `transcribe` or `add_sources`.'),
    },
    toRequest(args) {
      return { method: 'GET', path: `/jobs/${seg(args.job_id)}` };
    },
  },
  {
    name: 'get_transcript',
    title: "Get a video's transcript",
    description:
      'Free. Get the transcript of a video that is completed in one of your collections. Maps to ' +
      'GET /v1/videos/{youtubeId}/transcript. `collection_id` is required with an API key; with ' +
      "the collection's `ct_` token as the bearer it defaults to the token's collection. " +
      '`format` is json (segments with timestamps, default) or text (one `[H:MM:SS] text` line ' +
      'per segment). 404 when the video is not completed in that collection, or the transcript ' +
      'predates the transcript cache. ' + PRICE_NOTE,
    scope: 'read',
    readOnly: true,
    payable: false,
    inputShape: {
      youtube_id: z.string().regex(/^[A-Za-z0-9_-]{11}$/).describe('The 11-character YouTube video id, e.g. dQw4w9WgXcQ.'),
      collection_id: z.string().optional().describe('Collection the video is completed in (required with an API key).'),
      format: z.enum(['json', 'text']).optional().describe('json (default) or text.'),
    },
    toRequest(args) {
      return {
        method: 'GET',
        path: `/videos/${seg(args.youtube_id)}/transcript`,
        query: { collection_id: args.collection_id as string | undefined, format: args.format as string | undefined },
        accept: args.format === 'text' ? 'text/plain, application/json' : undefined,
      };
    },
  },
  {
    name: 'query_collection',
    title: 'Query a collection',
    description:
      'Charged: $0.02 flat per call by default, no token multiplier. Ask a question of a ' +
      'collection and get a generated answer with citations. Maps to POST /v1/collections/{collectionId}/query. ' +
      'Query a collection once `get_status` says completed. ' +
      "With an API key it needs the key's `query` scope. " + X402_PAYABLE + ' ' +
      'Keyless, only the address that paid for the collection may query it. ' + PRICE_NOTE,
    scope: 'query',
    readOnly: true,
    payable: true,
    inputShape: {
      collection_id: z.string().describe('Collection to query.'),
      query: z.string().min(1).max(4000).describe('The natural-language question.'),
      session_id: z.string().optional().describe('Optional session for multi-turn continuity.'),
      ...idempotencyShape,
    },
    toRequest(args) {
      const { body, idempotencyKey } = withIdempotency(args);
      const { collection_id, ...rest } = body;
      return { method: 'POST', path: `/collections/${seg(collection_id)}/query`, body: rest, idempotencyKey };
    },
  },
  {
    // TC3: a house-collection search, POST /v1/search/talks. The conference slugs are listed in the
    // description, not as an enum, so /v1 stays the one validator (an unknown slug is its 400).
    name: 'search_talks',
    title: 'Search 2026 conference talks',
    description:
      'Ask a question across the curated 2026 conference talks and get a generated answer whose ' +
      'citations give each talk\'s video URL (with t=) and start_seconds, plus its conference, year and speakers. ' +
      'Optional filters: conference (one of ' + TALK_CONFERENCE_SLUGS.join(', ') + '), year, and speaker ' +
      '(part of a name, case-insensitive; speakers are known for about half the talks, so a speaker filter ' +
      'misses the rest). A filter that matches no talk answers `answer: null` and costs nothing. ' +
      'Maps to POST /v1/search/talks. Charged: $0.02 flat per call by default, or free within the daily free ' +
      "allowance. With an API key it needs the key's `query` scope. " + X402_PAYABLE + ' ' + PRICE_NOTE,
    scope: 'query',
    readOnly: true,
    payable: true,
    inputShape: {
      question: z.string().min(1).max(4000).describe('The natural-language question.'),
      conference: z.string().optional().describe(`Conference slug: ${TALK_CONFERENCE_SLUGS.join(', ')}.`),
      year: z.number().int().optional().describe('Conference year, e.g. 2026.'),
      speaker: z.string().min(1).max(200).optional().describe('Part of a speaker name, case-insensitive.'),
      ...idempotencyShape,
    },
    toRequest(args) {
      const { body, idempotencyKey } = withIdempotency(args);
      const { question, conference, year, speaker } = body;
      const filters = {
        ...(conference !== undefined && { conference }),
        ...(year !== undefined && { year }),
        ...(speaker !== undefined && { speaker }),
      };
      return {
        method: 'POST',
        path: '/search/talks',
        body: { question, ...(Object.keys(filters).length > 0 && { filters }) },
        idempotencyKey,
      };
    },
  },
];
