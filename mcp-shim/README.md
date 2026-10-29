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

`add_source` is charged at the ingest rate: $0.01/min standard, 1-minute minimum per video.
| `get_usage`      | `GET /v1/usage`                       | `read`  |

`query_channel` is charged $0.02 flat per call by default, like `query_collection`.
Every charge comes from the key owner's one prepaid dollar balance; `get_usage` reports it
as `wallet_usd`, with the period's spend as `consumed_usd`.

Collection tools (T4), and TC3's `search_talks`: a question across the curated 2026 conference
talks, with optional `conference` (a slug), `year` and `speaker` filters (speakers are known for
about half the talks) that the shim sends as `/v1`'s `filters`; a filter that matches no talk
answers `answer: null` and costs nothing. `transcribe`, `query_collection` and `search_talks` are also payable by
x402 without a key (see Paid MCP below). Prices are the service **defaults**; `quote` returns the
exact price for a given request, and its `quote_id` (valid 15 minutes) charges
exactly that price on `transcribe` / `add_sources`.

| MCP tool            | `/v1` request                                | Scope   | Price (default)                                   |
|---------------------|----------------------------------------------|---------|---------------------------------------------------|
| `quote`             | `POST /v1/quote`                             | `read`  | free                                              |
| `transcribe`        | `POST /v1/transcribe`                        | `write` | $0.01/min standard, $0.03/min whisper, 1-min min. per video |
| `create_collection` | `POST /v1/collections`                       | `write` | free                                              |
| `add_sources`       | `POST /v1/collections/{id}/sources`          | `write` | as `transcribe`; videos already in it are free    |
| `get_status`        | `GET /v1/jobs/{id}`                          | `read`  | free                                              |
| `get_transcript`    | `GET /v1/videos/{youtubeId}/transcript`      | `read`  | free                                              |
| `query_collection`  | `POST /v1/collections/{id}/query`            | `query` | $0.02 flat per call                               |
| `search_talks`      | `POST /v1/search/talks`                      | `query` | $0.02 flat per call, or the daily free allowance  |

After `transcribe` or `add_sources`, poll `get_status` every 10–30 s until
`status` is `completed`, `partial` or `failed`; `completed` means every accepted
video is transcribed **and indexed**, so the collection is queryable.
`transcribe` and `create_collection` return a `collection_token` (`ct_…`) once.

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

A collection token is presented the same way (`Authorization: Bearer ct_…`) and
is forwarded to `/v1` **as a bearer** (`Authorization: Bearer ct_…`, never
`X-API-Key`): `/v1` accepts the token only as a bearer, and only for its
collection's reads (`get_status`, `get_transcript`). The shim tells the two apart
by the `ct_` prefix alone.

## Protocol surface (tools only)

- `initialize` → advertises **tools** capability only (no resources / prompts /
  sampling / subscriptions).
- `tools/list` → the fourteen tools above.
- `tools/call` → maps to the `/v1` request, forwards the credential, returns content
  (`get_transcript` with `format: text` returns the plain-text transcript).
- **Stateless**: `sessionIdGenerator: undefined`, `enableJsonResponse: true`.
  `GET`/`DELETE /mcp` return `405` (no SSE stream, no session to terminate).

## Paid MCP (x402)

Without an API key, `transcribe`, `query_collection` and `search_talks` are payable in USDC by
[x402](https://www.x402.org) over MCP (the transports-v2 MCP binding). The shim
**translates and never pays**: verify and settle stay in `/v1`.

| MCP | `/v1` |
|-----|-------|
| call `params._meta["x402/payment"]` (a v2 `PaymentPayload`) | `PAYMENT-SIGNATURE` request header (base64) |
| result `isError: true`, `structuredContent` = the `PaymentRequired`, `content[0].text` = its JSON | `402` with the x402 v2 `PaymentRequired` body |
| result `_meta["x402/payment-response"]` (the settlement receipt) | `PAYMENT-RESPONSE` response header (base64), on success and on a refused settle |

- An x402-aware client (e.g. `@x402/mcp`'s `createx402MCPClient`) calls the tool,
  gets the payment-required result, signs, and retries the **same** call with the
  payment in `_meta`. The shim re-serialises the same validated arguments, so the
  body is byte-identical and `/v1`'s quote cache binds the signed amount.
- **Never pay twice:** every other error (`409` already presented, `502`
  settlement unknown, `503`, a keyed spend-cap `402`) keeps the `/v1` problem body
  as `structuredContent` and never carries `accepts`. Transport timeouts are plain
  errors.
- A payment on a non-payable tool, or one that is not x402 v2, is refused with no
  `/v1` call.
- The inbound `X-Forwarded-For` is forwarded verbatim on every `/v1` call, so the
  gateway resolves the caller and the x402 rate limits key by client.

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

Matches the M3 topology: NGINX ingress `/mcp` → APISIX → `mcp-shim-svc:8090`;
the shim calls `/v1` back through `apisix-gateway-svc:9080`. Two `/mcp` routes,
both per client address (`real-ip`): `mcp-shim-keyed` (any bearer, 1200/min) and
the keyless catch-all `mcp-shim` (60/min); routing + `request-id` + `limit-count`
only, **no** per-key rate-limit/spend — that runs on the downstream `/v1` call.

- **k8s**: `kubernetes/base/mcp-shim.yml` (Deployment + Service + HPA),
  `kubernetes/base/apisix/routes/mcp-shim.json`, NetworkPolicy in
  `kubernetes/base/network-policies.yml`.
- **compose**: the `mcp-shim` service in `docker-compose.yml`; the `edge`
  stand-in already routes `/mcp` → APISIX.

## Listing (owner-executed; the rig publishes nothing)

`registry/server.json` is the [MCP Registry](https://github.com/modelcontextprotocol/registry)
entry for the public `/mcp` endpoint: one `streamable-http` remote at
`https://llmexpert.io/mcp` with an optional, secret `Authorization` header (no value). Its
`version` equals the shim's `SERVER_VERSION` (a test holds them equal). It is validated offline
against `registry/server.schema.json`, vendored verbatim from
`https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json` on 2026-10-18,
sha256 `3fba09590c99f61735d234822279f4223fab9e300c0a81e81c91ab62a4114de0`.

The name `io.llmexpert/transcription` is **tentative**: it needs DNS proof for `llmexpert.io`. The
fallback, if a DNS record is not wanted, is a GitHub-namespaced name
(`io.github.<owner>/llmexpert-transcription`), renamed in `server.json` before publishing. Name,
DNS and whether to list at all are the owner's decisions, after the shim with paid MCP and the
edge routes is live and the Inspector check against `https://llmexpert.io/mcp` passes.

> §3g erratum: the official publisher is the GitHub-released `mcp-publisher` binary, not the npm
> package of that name.
>
> (npm `mcp-publisher` is unrelated; use the modelcontextprotocol/registry release binary)

Steps, run by the owner:

1. Install the official `mcp-publisher` from the
   [modelcontextprotocol/registry releases](https://github.com/modelcontextprotocol/registry/releases)
   (or Homebrew `mcp-publisher`). Never `npx mcp-publisher` or the npm package of that name.
2. `cd mcp-shim/registry` for the publish step (keys are made elsewhere; see step 3).
3. Prove the namespace and log in, one of:
   - **DNS (`io.llmexpert/…`).** `mcp-publisher` does not create the key: `login dns` signs
     with a key the owner already has. Follow the official
     [DNS authentication](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/authentication.mdx#dns-authentication)
     flow, in this order:
     1. Create the key pair (Ed25519 with OpenSSL 3, which macOS's LibreSSL lacks, or ECDSA P-384;
        or a Google KMS / Azure Key Vault key as that page describes), **outside this repository**.
        The guide writes `key.pem` into the current directory, so do not run it in `mcp-shim/`.
        The private key never enters the repo, a packet or a log.
     2. Derive the public TXT value from it and publish
        `llmexpert.io. IN TXT "v=MCPv1; k=ed25519; p=<public key>"` on the **apex**, not under a
        selector such as `_mcp-auth`. Wait for it to propagate; on a key rotation, remove the old
        record.
     3. Then log in with that key or signer:
        `mcp-publisher login dns --domain llmexpert.io --private-key <hex private key>` (add
        `--algorithm ecdsap384` for P-384), reading the key into a shell variable from the key
        file as the official example does (never typed or pasted), or the `google-kms` /
        `azure-key-vault` signer form, which keeps the key in the vault.
   - **GitHub (fallback).** `mcp-publisher login github` (device flow) for the
     `io.github.<owner>/…` name; rename `name` in `server.json` to match first.
4. `mcp-publisher publish` (from `mcp-shim/registry`).

Registry limits to know ([remote servers](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/remote-servers.mdx)):
each remote URL can be used by only one server name (publishing fails if another server already
uses `https://llmexpert.io/mcp`), while one server may list several remotes at different URLs;
this entry lists the one `/mcp` remote. The remote must be publicly accessible (it is, through
`/mcp`). The registry verifies the namespace in `name`, not control of the remote URL. The schema
has **no** paid / x402 / pricing field, so the description carries that fact.

**x402 Bazaar.** The HTTP resources (`/v1/transcribe`, `/v1/collections/{id}/query`, `/v1/search/talks`) are
catalogued automatically by the CDP facilitator after a settled mainnet payment whose
`PaymentRequired` carries `extensions.bazaar` (T3); nothing to register, and it can be checked
read-only with the CDP discovery listing (`GET …/x402/discovery/resources`, cited in
`T3_BASELINE.md` §2). A distinct MCP-type Bazaar entry for the shim's tools is **not** part of T4
(R9): the facilitator's attribution for a settle that arrives through `/v1` is unconfirmed, and
if it is wanted later it is a `/v1` ruling.

## Promote-to-full-server trigger

If MCP resources / prompts / sampling / subscriptions, stateful sessions / SSE,
or MCP-native OAuth become necessary, that is a *separate* milestone (a dedicated
stateful MCP service) — not this shim.
