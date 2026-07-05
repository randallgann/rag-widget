// The six MCP tools, each mapping 1:1 onto a /v1 operation. Input schemas are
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
  /** Translate validated tool args into the corresponding /v1 request. */
  toRequest(args: Record<string, unknown>): Omit<V1Request, 'apiKey' | 'requestId'>;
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

export const TOOLS: ToolDefinition[] = [
  {
    name: 'query_channel',
    title: 'Query a channel',
    description:
      'Run a retrieval-augmented query against a channel\'s indexed knowledge base and ' +
      'return a generated answer with citations. Maps to POST /v1/query. Requires the ' +
      "key's `query` scope and access to the channel.",
    scope: 'query',
    readOnly: true,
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
      "Requires the key's `write` scope.",
    scope: 'write',
    readOnly: false,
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
      'Get usage, quota, and spend for the calling key (queries, tokens, cost, budget ' +
      "remaining). Maps to GET /v1/usage. Requires the key's `read` scope.",
    scope: 'read',
    readOnly: true,
    inputShape: {
      period: z.enum(['current', 'previous']).optional().describe('Billing period (default current).'),
    },
    toRequest(args) {
      return { method: 'GET', path: '/usage', query: { period: args.period as string | undefined } };
    },
  },
];
