// Thin HTTP client that turns a mapped tool request into a /v1 call through
// the gateway. This is the ONLY place the shim talks to the outside world.
//
// It deliberately holds no logic beyond transport: it forwards the caller's
// credential (an API key as X-API-Key, a `ct_` collection token as
// Authorization: Bearer — T4 R10), optional idempotency + correlation headers, and returns
// the raw status + parsed body. Auth/scope/rate-limit/spend/channel-authz all
// happen downstream in /v1 (M1–M3) — the shim never inspects the key or the
// response's meaning.

export type HttpMethod = 'GET' | 'POST';

/** Minimal fetch signature (injectable for tests). */
export type FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

/**
 * The caller's credential from the MCP `Authorization: Bearer …` header. An API key goes to /v1
 * as `X-API-Key`; a collection token (`ct_…`) stays a bearer, which is the only form /v1 accepts
 * for it (T3 R13) and what selects the gateway's token-read route.
 */
export interface V1Credential {
  kind: 'api_key' | 'collection_token';
  value: string;
}

export interface V1Request {
  method: HttpMethod;
  /** Path under the /v1 base, e.g. "/query" or "/channels/chan_1/sources". */
  path: string;
  /** The credential from the MCP Authorization header (forwarded verbatim, never inspected). */
  credential?: V1Credential;
  /** Accept header override (e.g. a text transcript); default `application/json`. */
  accept?: string;
  /** Query string params (undefined/empty values are dropped). */
  query?: Record<string, string | number | undefined>;
  /** JSON body for POSTs. */
  body?: unknown;
  /** Optional Idempotency-Key for safe agent retries on writes. */
  idempotencyKey?: string;
  /** Correlation id propagated from the /mcp gateway hop for cross-hop tracing. */
  requestId?: string;
}

export interface V1Response {
  ok: boolean;
  status: number;
  /** Parsed JSON body when the response was JSON, else the raw text. */
  body: unknown;
  /** True when the body parsed as JSON. */
  isJson: boolean;
}

export interface V1Client {
  request(req: V1Request): Promise<V1Response>;
}

export interface V1ClientOptions {
  baseUrl: string;
  timeoutMs: number;
  fetchImpl?: FetchLike;
}

function buildUrl(baseUrl: string, path: string, query?: V1Request['query']): string {
  const url = `${baseUrl}${path}`;
  if (!query) return url;
  const parts: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === '') continue;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  return parts.length ? `${url}?${parts.join('&')}` : url;
}

export function createV1Client(opts: V1ClientOptions): V1Client {
  const fetchImpl: FetchLike = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  if (!fetchImpl) {
    throw new Error('No fetch implementation available (Node >=18 provides global fetch).');
  }

  return {
    async request(req: V1Request): Promise<V1Response> {
      const url = buildUrl(opts.baseUrl, req.path, req.query);
      const headers: Record<string, string> = { Accept: req.accept ?? 'application/json' };
      // Forward the caller's credential as-is. The shim never validates it.
      if (req.credential?.kind === 'api_key') headers['X-API-Key'] = req.credential.value;
      if (req.credential?.kind === 'collection_token') headers.Authorization = `Bearer ${req.credential.value}`;
      if (req.idempotencyKey) headers['Idempotency-Key'] = req.idempotencyKey;
      if (req.requestId) headers['X-Request-Id'] = req.requestId;

      let payload: string | undefined;
      if (req.method === 'POST') {
        headers['Content-Type'] = 'application/json';
        payload = JSON.stringify(req.body ?? {});
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
      try {
        const res = await fetchImpl(url, {
          method: req.method,
          headers,
          body: payload,
          signal: controller.signal,
        });
        const raw = await res.text();
        let body: unknown = raw;
        let isJson = false;
        if (raw) {
          try {
            body = JSON.parse(raw);
            isJson = true;
          } catch {
            // Non-JSON body (unexpected from /v1) — surface the text as-is.
            body = raw;
          }
        } else {
          body = null;
        }
        return { ok: res.status >= 200 && res.status < 300, status: res.status, body, isJson };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
