# MCP Shim (M4 · blocker B6)

A **thin, stateless** [Model Context Protocol](https://modelcontextprotocol.io)
server that exposes the LLMExpert.io `/v1` API to AI agents. It maps a small set
of MCP tools **1:1** onto `/v1` endpoints, forwards the caller's API key, and
holds **no** auth or business logic — every enforcement decision (key validation,
action scope, rate-limit, spend pre-gate, channel authz) happens in the `/v1`
path built in M1–M3.

The shim is *just another `/v1` client*. It speaks MCP (JSON-RPC 2.0 over
**stateless Streamable HTTP** — no server session, no SSE), translates each
`tools/call` into the corresponding `/v1` HTTP request **through the gateway**
(so M1–M3 auth/scope/rate-limit/spend/channel-authz run exactly once), and maps
`/v1` errors back to MCP tool errors.

It does **not**: re-implement auth, call `api-service` directly (that would
bypass the gateway trust boundary), hold a DB/Redis connection, or keep any
per-session state.

## Tools → `/v1` mapping

| MCP tool         | `/v1` request                         | Scope   |
|------------------|---------------------------------------|---------|
| `query_channel`  | `POST /v1/query`                      | `query` |
| `list_channels`  | `GET /v1/channels`                    | `read`  |
| `list_sources`   | `GET /v1/channels/{id}/sources`       | `read`  |
| `get_source`     | `GET /v1/sources/{id}`                | `read`  |
| `add_source`     | `POST /v1/channels/{id}/sources`      | `write` |
| `get_usage`      | `GET /v1/usage`                       | `read`  |

Input schemas are derived from `openapi/openapi-v1.yaml` (the source of truth).
`add_source` with `type: document` or `type: website` surfaces the `/v1` `501`
(reserved source types).

## Auth pass-through

The MCP client presents its `/v1` key as:

```
Authorization: Bearer llm_live_<key_id>_<secret>
```

The shim extracts the token and re-sends it to `/v1` as `X-API-Key`. It never
inspects or validates the key — a missing/invalid key simply produces the `/v1`
`401` (surfaced as an MCP tool error).

## Protocol surface (tools only)

- `initialize` → advertises **tools** capability only (no resources / prompts /
  sampling / subscriptions).
- `tools/list` → the six tools above.
- `tools/call` → maps to the `/v1` request, forwards the key, returns content.
- **Stateless**: `sessionIdGenerator: undefined`, `enableJsonResponse: true`.
  `GET`/`DELETE /mcp` return `405` (no SSE stream, no session to terminate).

## Configuration

| Env var         | Default                                | Meaning |
|-----------------|----------------------------------------|---------|
| `PORT`          | `8090`                                 | Listen port (APISIX `/mcp` route proxies here). |
| `V1_BASE_URL`   | `http://apisix-gateway-svc:9080/v1`    | `/v1` base **through the gateway** (compose: `http://apisix:9080/v1`). |
| `V1_TIMEOUT_MS` | `60000`                                | Upstream `/v1` request timeout. |

## Develop

```bash
npm install
npm run build      # tsc
npm run lint       # eslint
npm test           # jest — protocol, tool mapping, auth/error surfacing, statelessness
npm run dev        # ts-node src/index.ts
```

## Routing & deployment

Matches the M3 topology: NGINX ingress `/mcp` → APISIX (`mcp-shim` route:
routing + `request-id` correlation + coarse `limit-count`, **no** per-key
rate-limit/spend — that runs on the downstream `/v1` call) → `mcp-shim-svc:8090`;
the shim calls `/v1` back through `apisix-gateway-svc:9080`.

- **k8s**: `kubernetes/base/mcp-shim.yml` (Deployment + Service + HPA),
  `kubernetes/base/apisix/routes/mcp-shim.json`, NetworkPolicy in
  `kubernetes/base/network-policies.yml`.
- **compose**: the `mcp-shim` service in `docker-compose.yml`; the `edge`
  stand-in already routes `/mcp` → APISIX.

## Promote-to-full-server trigger

If MCP resources / prompts / sampling / subscriptions, stateful sessions / SSE,
or MCP-native OAuth become necessary, that is a *separate* milestone (a dedicated
stateful MCP service) — not this shim.
