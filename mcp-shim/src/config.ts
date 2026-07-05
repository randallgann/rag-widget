// Configuration for the MCP shim (M4, blocker B6).
//
// The shim is a plain stateless service: its only real config is where to
// reach the /v1 API (the APISIX gateway address — NOT the api-service
// directly, so M1–M3 enforcement runs) and request timeouts. It holds no
// secrets, no DB/Redis connection, and no auth material.

export interface ShimConfig {
  /** Port the MCP shim listens on (APISIX /mcp route proxies here). */
  port: number;
  /**
   * Base URL of the /v1 API *through the gateway*, e.g.
   * http://apisix-gateway-svc:9080/v1 (k8s) or http://apisix:9080/v1
   * (compose). Every tool call becomes a request under this base so the
   * gateway's forward-auth / scope / rate-limit / spend enforcement applies.
   */
  v1BaseUrl: string;
  /** Per-request timeout (ms) for the upstream /v1 call. */
  v1TimeoutMs: number;
  /**
   * Authorization scheme the MCP client must use to present its /v1 key.
   * Fixed to "Bearer" — clients send `Authorization: Bearer <api-key>` and
   * the shim re-sends the token to /v1 as `X-API-Key`.
   */
  authScheme: 'Bearer';
}

function intFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed) || parsed <= 0) {
    throw new Error(`Invalid ${name}: expected a positive integer, got "${raw}"`);
  }
  return parsed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ShimConfig {
  // Default points at the compose/k8s gateway service. Deployments set
  // V1_BASE_URL explicitly (see docker-compose.yml / kubernetes/base/mcp-shim.yml).
  const v1BaseUrl = (env.V1_BASE_URL ?? 'http://apisix-gateway-svc:9080/v1').replace(/\/+$/, '');
  return {
    port: intFromEnv('PORT', 8090),
    v1BaseUrl,
    // Queries proxy to chat-copilot and can be slow; match the gateway's
    // 60s upstream read timeout with a little headroom off by default.
    v1TimeoutMs: intFromEnv('V1_TIMEOUT_MS', 60000),
    authScheme: 'Bearer',
  };
}
