# CLAUDE.md - Development Guide

## YouTube Video Transcription Service Architecture

### Overview
The transcription service is the 6th microservice in our Kubernetes cluster, handling YouTube video downloads and transcription using Replicate's Whisper API.

### Service Components & Flow

#### 1. API Service (Port 3001)
- **Initiates Processing**: Publishes video processing requests to Pub/Sub
- **Receives Status Updates**: Subscribes to progress updates via `videoProcStatusSubscriber`
- **Updates Database**: Persists processing status in PostgreSQL
- **Broadcasts to Frontend**: Sends real-time updates via WebSocket

#### 2. YouTube Video Transcriptor Service
- **Container**: `youtube-video-transcriptor:optimized` (971MB)
- **Main Script**: `/app/cloud-vm-processor.py`
- **Listens to**: `video-processing-requests` subscription
- **Processing Steps**:
  1. Downloads YouTube video using `yt-dlp-aduio-processor-v1.py`
  2. Extracts audio and splits into 5-minute chunks
  3. Uploads chunks to GCS bucket
  4. Sends chunks to Replicate Whisper API for transcription
  5. Combines results and uploads to output bucket
  6. Publishes progress updates throughout

#### 3. GCP Resources

**Pub/Sub Topics & Subscriptions**:
- `video-processing-requests` → `video-processing-requests-sub` (job queue)
- `video-processing-progress` → `video-processing-progress-sub` (status updates)
- `video-processing-results` → `video-processing-results-sub` (completion notifications)

**Cloud Storage Buckets**:
- `rag-widget-audio-chunks`: Temporary audio chunk storage
- `rag-widget-transcription-outputs`: Final transcription results
- `rag-widget-processing-logs`: Service logs

**Service Account**: `pub-sub-publisher@rag-widget.iam.gserviceaccount.com`

#### 4. Message Flow Diagram
```
User clicks "Process" → API Service → Pub/Sub Topic → Transcriptor Service
                           ↑                               ↓
                      WebSocket ← Status Updates ← Progress Topic
                           ↑                               ↓
                      Database ← videoProcStatusSubscriber ←
```

### Key Configuration

**Environment Variables (API Service)**:
- `GCP_PUBSUB_STATUS_TOPIC`: Points to `video-processing-progress`
- `GCP_PUBSUB_TOPIC`: Points to `video-processing-requests`

**Environment Variables (Transcriptor)**:
- `MAX_MESSAGES`: 10 (concurrent message processing)
- `TMPDIR`: /tmp/transcription (writable temp directory)
- `AUDIO_CHUNKS_BUCKET`: rag-widget-audio-chunks
- `DEFAULT_MODEL_TYPE`: openai or fast (Whisper model selection)

**Kubernetes Resources**:
- Deployment: `youtube-video-transcriptor`
- HPA: Scales 1-10 replicas based on CPU
- Service Account: `transcription-sa`
- ConfigMap: `gcp-config` (shared configuration)

### Troubleshooting

**Common Issues**:
1. **"No usable temporary directory"**: Ensure TMPDIR env var is set
2. **"Bucket does not exist"**: Check AUDIO_CHUNKS_BUCKET in ConfigMap
3. **"Division by zero"**: MAX_MESSAGES must be > 0
4. **"Status not updating"**: Verify GCP_PUBSUB_STATUS_TOPIC is set in API service

**Monitoring**:
- Check logs: `kubectl logs -l app=youtube-video-transcriptor`
- View status: `kubectl get pods | grep transcriptor`
- Debug messages: Enable LOG_LEVEL=DEBUG

## Document Upload Processing Service

### Overview
The document upload processing service handles PDF, DOCX, and TXT file uploads. Documents are processed in-process by the API service (unlike video transcription which uses a separate service).

### Supported Formats
- **PDF**: Uses `pdf-parse` library for text extraction
- **DOCX**: Uses `mammoth` library for text extraction
- **TXT**: Direct text reading with encoding detection (`chardet`, `iconv-lite`)

### Processing Flow
```
User uploads file → API Service → GCS bucket → Pub/Sub message
                         ↓
                   documentPubSubHandler picks up message
                         ↓
                   documentProcessor extracts text
                         ↓
                   chunker splits into segments
                         ↓
                   Publishes completion to results topic
                         ↓
                   TranscriptMemoryService imports to chat-copilot
                         ↓
                   WebSocket broadcasts status updates
```

### GCP Resources (Document Processing)

**Cloud Storage**:
- `rag-widget-uploads`: Stores uploaded document files

**Pub/Sub Topics & Subscriptions**:
- `upload-processing-requests` → `upload-processing-requests-sub` (processing queue)
- Uses existing `video-processing-progress` for status updates
- Uses existing `video-processing-results` for completion notifications

**Setup Script**: `./scripts/setup-gcp-upload-resources.sh`

### Key Files
- `src/services/processing/documentProcessor.ts`: Main processing orchestration
- `src/services/processing/documentPubSubHandler.ts`: Pub/Sub message handling
- `src/services/processing/chunker.ts`: Text chunking with overlap
- `src/services/processing/extractors/pdfExtractor.ts`: PDF text extraction
- `src/services/processing/extractors/docxExtractor.ts`: DOCX text extraction
- `src/services/processing/extractors/textExtractor.ts`: Plain text extraction

### Environment Variables
- `GCS_UPLOAD_BUCKET`: Upload bucket name (default: `rag-widget-uploads`)
- `UPLOAD_PROCESSING_TOPIC`: Pub/Sub topic (default: `upload-processing-requests`)
- `UPLOAD_PROCESSING_SUBSCRIPTION`: Subscription name (default: `upload-processing-requests-sub`)

### File Size Limits
- **Documents (PDF, DOCX, TXT)**: 100MB max
- **Media (Audio/Video)**: 2GB max

## Billing: one prepaid dollar balance (Issue #34)

Customers only ever see dollars. Every account has ONE prepaid balance,
`users.balance_usd_micros` (BIGINT, 1 USD = 1,000,000 micros, CHECK >= 0); the ledger is
`token_transactions` (historical name), whose `amount_usd_micros` records every credit (positive)
and debit (negative) exactly. Nothing converts to or from tokens: a $0.02 fee is 20,000 micros.
The old `users.token_balance` / `trial_tokens_remaining` / `token_transactions.tokens` /
`programmatic_api_keys.token_budget_period` columns are no longer read (migration 020 converted
them at 316 micros per token).

- **Credits** (`tokenTrackingService.creditBalance` / `creditUsd`): `signup_credit` ($5 for a new
  account, D4, once), `topup`, `x402_credit`, legacy `subscription_grant` /
  `subscription_renewal` (ADDED, never set), `refund`. Each is idempotent on its handle (Checkout
  session, charge id, payment id or `idempotency_key`).
- **Top-ups** (P2, the only way to add money; subscriptions are retired): `POST /api/billing/topup
  {tier: 10|25|100}`. The server maps the tier (`services/billing/topups.ts`) and creates a
  card-only, one-time Checkout session with inline `price_data` (no Stripe Price objects) and
  metadata `user_id`/`tier`/`amount_usd_micros`. `checkout.session.completed` with
  `mode=payment` and `payment_status=paid` credits Stripe's `amount_total` x 10,000 micros as a
  `topup` row, once per `stripe_checkout_session_id` (the user row is locked; a Stripe retry finds
  the row and adds nothing), and clears `payment_required`. `GET /api/billing/topup/status` tells
  the Billing page when its session is credited. `create-checkout-session` answers 410.
- **One kind of account** (R2): there is no Creator/Studio split. `users.product_surface` stays in
  the schema, unread.
- **Paid work from the dashboard** (P3, D3): every transcription is priced first (a binding quote in
  Redis, `dash:quote:` / `dash:upload-quote:` / `dash:content-quote:`, spent once with the
  `quoteStore` Lua), confirmed in the price dialog, and debited before anything is queued; a
  changed selection or expired quote answers 409 with a fresh quote, a short balance 402. Channel
  videos: `POST /api/channels/:id/quote` then `/process {videoIds, quote_id}`
  (`ingestJobService.acceptExisting`, a job with no API key; only pending/failed rows; NULL
  durations re-fetched, live refused). Media uploads: probed at upload by `music-metadata` 12.2.3
  in a worker thread (`services/uploads/mediaDurationWorker.mjs`, copied into dist by
  `build:workers`); unreadable = refused + `upload_duration_unreadable`. Widget content (YouTube,
  media) and its retries: `POST /api/widgets/:id/content/quote`. Each attempt is keyed
  (`upload:<id>:<quote>`, `content:<id>:<quote>`) and refunded once on failure. Documents and URLs
  are free. `add_source` (/v1, MCP) is charged through `accept()`.
- **Widget answers** (D6): the owner pays $0.02 per delivered answer (`widget_fee`, keyed on the
  assistant message), within the widget's daily cap (`widgets.daily_cap_usd_micros`, NULL = $1.00,
  `GET/PUT /api/widgets/:id/billing`). The pre-flight runs before the guardrail; a visitor of a
  paused widget gets 402 `assistant_unavailable` "This assistant is unavailable right now.";
  guardrail rejections and demo widgets are free.
- **Debits**: `ingest` and `consumption` (`debitUsd`, throws `InsufficientBalanceError` -> 402),
  and the per-answer fees `chat_fee` / `widget_fee` (`chargeFee`): idempotent per answer, never
  below zero (a short balance debits nothing and is logged).
- **Debt flag**: `subscription_status = 'payment_required'` refuses every debit; any credit that
  leaves the balance above zero clears it (`clearPaymentRequiredIfFunded`).
- **Dashboard chat** (D5, R5): $0.02 per answer. Channel chat is charged at `POST /api/chat/usage`
  only after chat-copilot confirms an assistant message; `POST /api/billing/process-chat-message`
  is a no-debit pre-flight. Test Chat is charged server-side in `widgetChatController`.
- **402s**: `problems.insufficientBalance` ("Insufficient balance", "This costs $X.XX; your balance
  is $Y.YY.", `price_usd` / `balance_usd`); "Spend cap exceeded" only for a real per-key cap
  (`budget_usd_micros_period`). `/v1/usage` reports `wallet_usd` and `consumed_usd`; its token
  fields are deprecated (Deprecation/Sunset headers, sunset 2027-01-19).

## /v1 Programmatic API — Redis Pre-Gate (B5)

The `/v1` surface (contract: `openapi/openapi-v1.yaml` in the parent repo) enforces
rate limits and spend caps in a **Redis-backed pre-gate** ahead of any LLM or
ingestion-pipeline work, then captures actual spend post-consume through
`tokenTrackingService.debitUsd` (Postgres = source of truth,
`SELECT … FOR UPDATE` row lock). The Redis counter is bumped after each capture and
carries a TTL (`V1_SPEND_RECONCILE_TTL_SECONDS`, default 900s) so it periodically
expires and re-seeds from Postgres — that TTL is the reconcile loop.

**Redis-down degradation policy (documented decision):**
- **Rate limit** (`v1RateLimiter`): fails **OPEN** with a throttled warning — API
  availability beats rate enforcement.
- **Spend gate** (`costGovernance`): **never fails open** — falls back to the
  authoritative Postgres consumption sum; if Postgres also fails the request is
  rejected (5xx).
- **Idempotency** (`v1Idempotency`): fails **OPEN** — writes proceed without replay
  protection (a retry may duplicate), with a throttled warning. Blocking all writes
  on a cache outage would be worse than a rare duplicate.

**Configuration:** `REDIS_URL` (or `REDIS_HOST`/`REDIS_PORT`). Local dev: a
`redis:7-alpine` service exists in both `docker-compose.yml` and
`docker-compose.local.yml`; the cluster runs Redis from `kubernetes/base/redis.yml`.

**Key namespaces:** `v1:rl:<keyId>:<window>` (rate windows),
`v1:spendusd:<keyId>:<YYYYMM>` (period spend counters, USD micros; Issue #34),
`v1:idem:<keyId>:<sha256>` (idempotency store, 24h TTL).

## /v1 Programmatic API — APISIX Gateway (M3, B2)

Since M3 the coarse edge concerns live in a self-hosted **APISIX** gateway in
front of the API service: NGINX ingress routes `/v1` (and `/mcp`, reserved for
the M4 shim) to `apisix-gateway-svc:9080`; session `/api` traffic still goes
straight to api-service. APISIX authenticates every `/v1` request via
**forward-auth** against `GET /internal/v1/authenticate` — an internal-only
endpoint that reuses the M1/M2 stack (deterministic key lookup, action-scope
check, per-key Redis rate window, B5 spend pre-gate on spending routes) and
returns 204 + `X-LLM-*` principal headers, or a problem+json 401/402/403/429
that APISIX relays to the client. The app stays the single source of truth
for auth; APISIX consumers/key-auth are deliberately NOT used (keys are
dynamic, in Postgres, channel-scoped).

**Trust mode:** `V1_TRUST_GATEWAY_AUTH=true` makes `/v1` trust the
gateway-injected principal headers and skip re-auth/rate/spend, keeping only
fine-grained channel authorization (`authorizeChannelAccess`) in controllers.
Off (dev default) = the M1/M2 in-process middleware, unchanged. The dispatch
happens per request in `src/api/middlewares/v1GatewayTrust.ts` — reversible
by config alone.

**Trust boundary (two layers):** (1) principal headers are honored only with
the `X-Gateway-Secret` shared secret (`V1_GATEWAY_SHARED_SECRET`, constant-time
compare; APISIX injects it via proxy-rewrite, which also strips spoofed
`X-LLM-*` headers from client requests); (2) NetworkPolicies
(`kubernetes/base/network-policies.yml`) restrict api-service ingress to
{ingress-nginx, apisix-gateway, chat-copilot-webapi}, etcd to the gateway, and
the APISIX Admin API to the configure Job. A direct-to-app `/v1` request with
forged headers is rejected 401.

**Declarative gateway config:** `kubernetes/base/apisix/` is the single
source of truth (static `config.yaml` + `routes/*.json`) shared verbatim by
the cluster (ConfigMap via kustomize `configMapGenerator`) and docker-compose
(bind mount). The `apisix-configure` Job / compose one-shot converges etcd
from git through the Admin API — **never hand-edit etcd**. Jobs are
immutable: after editing routes run
`kubectl -n rag-widget delete job apisix-configure --ignore-not-found` then
re-apply. Secrets live in the `apisix-secret` Secret (`admin-key`,
`gateway-secret` — see `kubernetes/apisix-secret.example.yml`); the route
JSON's `__GATEWAY_SECRET__` placeholder is substituted at apply time. Note:
APISIX caps route `desc` at 256 chars.

**Local stack:** `docker compose up` brings up
edge(:8080, ingress stand-in) → apisix(:9080) → api-service, plus
apisix-etcd and the configure one-shot; trust mode defaults ON in compose
(`V1_TRUST_GATEWAY_AUTH=false docker compose up -d api-service` to exercise
the no-gateway path). Gateway Prometheus metrics: `:9091/apisix/prometheus/metrics`;
the gateway's `X-Request-Id` flows through to app logs and the problem
`instance` field.

## /v1 Programmatic API — MCP Shim (M4, B6)

`mcp-shim/` is a **thin, stateless** MCP server that exposes `/v1` to AI agents.
It maps six MCP tools 1:1 onto `/v1` endpoints (`query_channel`→`POST /v1/query`,
`list_channels`, `list_sources`, `get_source`, `add_source`, `get_usage`) with
input schemas derived from `openapi/openapi-v1.yaml`. It is **just another `/v1`
client** — it holds no auth, DB, Redis, or business logic; all enforcement runs
downstream in the `/v1` path.

**Transport:** stateless Streamable HTTP (official `@modelcontextprotocol/sdk`) —
`sessionIdGenerator: undefined`, `enableJsonResponse: true`, a fresh `McpServer`
per request, no SSE, no session store. So it's a plain HPA-friendly Deployment
with no affinity. `GET`/`DELETE /mcp` → `405`. Tools only (no resources/prompts/
sampling).

**Auth pass-through:** the MCP client presents its key as
`Authorization: Bearer <key>`; the shim re-sends it to `/v1` as `X-API-Key` and
routes **through the gateway** (`V1_BASE_URL=http://apisix-gateway-svc:9080/v1`,
compose: `http://apisix:9080/v1`), so key-auth/scope/rate-limit/spend/channel
authz run once on that hop. The shim never inspects the key. `/v1` problem+json
(401/402/403/404/429/501) surfaces as MCP tool errors with status/detail intact.

**Routing:** NGINX ingress `/mcp` → APISIX → `mcp-shim-svc:8090`, on two routes
(T4-P3, R4), both with `real-ip` from `APISIX_TRUSTED_INGRESS_CIDR` so the limit keys
on the client address: `routes/mcp-shim-keyed.json` (priority 10, an
`Authorization: Bearer …` — an API key or a `ct_` token — 1200/min per client as a
backstop) and `routes/mcp-shim.json` (same route id as before, the keyless catch-all
for everything else: x402 callers, `initialize`/`tools/list` without a key,
preflights; 60/min per client). Both answer 429 with a JSON-RPC error body. Neither
has forward-auth or per-key rate-limit/spend: that would double-count the downstream
`/v1` call. NetworkPolicy: the shim is reachable only from the
gateway, and the gateway accepts the shim's `/v1` callback; api-service ingress
is unchanged (the shim never hits the app directly).

**Paid MCP (T4-P2):** without an API key, `transcribe` and `query_collection` are payable by
x402 over MCP, and the shim only translates (it never verifies or settles; `/v1` does, as in T3).
The MCP client's `_meta['x402/payment']` (a v2 `PaymentPayload`) becomes `PAYMENT-SIGNATURE` on the
`/v1` call; a `/v1` 402 whose body is the x402 v2 `PaymentRequired` becomes an `isError` result with
that object as `structuredContent` and its JSON as `content[0].text`; `PAYMENT-RESPONSE` becomes
`_meta['x402/payment-response']` (also on a refused settle). Every other error (409 replay, 502
settle unknown, 503, a keyed spend-cap 402) keeps its problem body as `structuredContent` and never
carries `accepts`, so no x402 client reads it as a new price and pays twice. A payment on any other
tool, or one that is not x402 v2, is refused with no `/v1` call. The shim forwards the inbound
`X-Forwarded-For` verbatim on every `/v1` call, so the gateway's `real-ip` keys the x402 limits by
caller. A `ct_` bearer is forwarded as `Authorization: Bearer` (not `X-API-Key`). The live MCP check
is `X402_BUYER_KEY=… npx ts-node scripts/x402/mcp-buyer.ts --mcp <url>/mcp --tool transcribe --args '{"url":"…"}' [--poll]`
(same redaction and `X402_BUYER_MAX_USD` cap as `buyer.ts`).

**Config/build:** `PORT` (8090), `V1_BASE_URL`, `V1_TIMEOUT_MS`. Own
package/tsconfig/jest under `mcp-shim/`: `npm run build` / `lint` / `test`. Local:
`docker compose up` adds `mcp-shim-svc` (reachable via `edge:8080/mcp`).

## /v1 x402 Rail (T3)

Agents without an API key can pay per call in USDC through **x402 v2** (`@x402/core` +
`@x402/evm`, our own orchestration in `src/api/middlewares/x402Payment.ts`; **not**
`@x402/express`, whose verify → handler → settle order would do the work before the money moves).

- **When it is active:** only with `X402_ENABLED=true`, a valid `X-Gateway-Secret` **and**
  `X-LLM-Auth-Mode: x402`, a header only the APISIX x402 route sets. Everywhere else the
  middleware is inert (dev without the gateway, all keyed traffic).
- **Paid routes (R11):** `POST /v1/transcribe` (the same quote a keyed caller pays; USDC atomic
  units = USD micros) and `POST /v1/collections/{id}/query` (the flat fee). Other paths need an
  API key or a collection token (`Authorization: Bearer ct_…`, bearer only).
- **Headers:** `PAYMENT-REQUIRED` (base64 `PaymentRequired`, also the 402 JSON body),
  `PAYMENT-SIGNATURE` (the signed payment), `PAYMENT-RESPONSE` (settlement, P3).
- **Answers** (`x402Payment.ts`, and `x402PaidRequest.ts` for signed requests):
  - **402**: no money moved. Either price discovery (with `extra.quote_id` / `quote_expires_at`
    for transcribe), or the payment was not acceptable: it did not match the price or a live
    quote, verify said invalid, or settle refused. A refused settle also carries
    `PAYMENT-RESPONSE success:false`. The 402 is always fresh, with a new quote.
  - **409**: the nonce was already presented (a replay); answered before any facilitator call,
    with the original payment's facts. Also: the payer does not own the collection (403), or
    the collection has no completed video yet (409). Both are checked before settle.
  - **502**: settle outcome unknown (R8). It carries the facts (`payment_id`, `tx_hash`, nonce,
    `pay_to`, `amount_atomic`). Nothing was created; the client must not pay again.
  - **503**: x402 is not configured (fixed text, before any outbound call), the facilitator is
    unavailable (`Retry-After: 30`), or the quote store or ledger is down. Nothing moved.
  - **500 after settle**: the money is credited to the payer's shadow wallet, with
    `credited_usd`, or recorded `unknown` for reconciliation.
  - **202 / 200**: the job (plus `collection_token`) or the answer, plus `payment`, plus
    `PAYMENT-RESPONSE`.
- **Never 402 after settle.** A 402 makes an x402 client sign a new nonce, which is a second
  charge. There is never a retry of settle beyond the SDK's one `settlement_pending` retry,
  and there are no on-chain refunds.
- **Payment state machine** (`x402_payments.status`, conditional updates in `x402Ledger.ts`):
  - `verified`: verify passed; the nonce is claimed before settle, so one nonce is never settled
    twice. The quote is then spent atomically (`consumeQuote`: a Lua script moves it into a used
    marker owned by that payment), so one quote is never settled twice under any nonce. A spent
    quote answers 409. A definitive refusal restores it (`restoreQuote`, owner-checked, same
    expiry) for a new nonce; an unknown outcome never does;
  - `verified → failed` (refused) | `unknown` (R8) | `settled`;
  - `settled` + `creditUsd` happen in one transaction, then the job or query debits that credit;
  - `settled → credited`: the job or query failed after settle, and the money stays as credit;
  - `unknown` or stale `verified` (a crash mid-settle) → reconciled by hand with the reconcile CLI
    (`src/scripts/x402-reconcile-credit.ts`, compiled to `dist/scripts/`, so it ships in the image),
    dry-run by default. In the cluster:
    `kubectl -n rag-widget exec deploy/api-service -- node dist/scripts/x402-reconcile-credit.js --payment <id> [--tx <hash>] [--apply]`
    (the pod already carries the app's `DB_*` and `X402_*` env; `X402_RPC_URL` is optional).
    Locally: `npx ts-node scripts/x402-reconcile-credit.ts …` (a shim). The chain decides, through USDC
    `authorizationState(payer, nonce)`. If used, the operator passes `--tx`. Its receipt must
    carry, from USDC, both `AuthorizationUsed(payer, nonce)` and `Transfer(payer → pay_to,
    amount)`, and the row goes `→ settled → credited`. A used nonce without that transfer is
    never credited ("nonce used elsewhere"). If unused and the signed
    window (kept on the row) has passed, the row goes `→ failed`.
- **Payer identity:** the payer is the address the facilitator recovered, which must equal
  `authorization.from`. Each address has a shadow user (`user_kind = 'x402_payer'`), and the
  request runs under a synthesized principal. Its sentinel key id `x402` is never written to an
  `api_key_id` column (`attributedKeyId`, F13).
- **Retention (R4):** `x402RetentionSweep` deletes payer-owned collections unused for
  `X402_RETENTION_DAYS` (30), through `channelService.deleteChannel`. It is the one Qdrant delete
  the rig writes, and it never selects a keyed user's collection.
- **Config** (`src/config/x402.ts`): `X402_NETWORK` (`eip155:84532` | `eip155:8453`), `X402_PAY_TO`
  (receive-only, public), `X402_FACILITATOR_URL` (default by network), `X402_PUBLIC_ORIGIN`
  (`resource.url` = origin + path; never from request headers), `X402_MAX_TIMEOUT_SECONDS` (120).
- **Secrets:** `CDP_API_KEY_ID` / `CDP_API_KEY_SECRET` come from the k8s Secret `x402-cdp`
  only. They are never in the repo, a packet, a fixture or a log. A fresh JWT is signed per
  facilitator call (`facilitatorClient.ts`). Failure logs (`x402Outcomes.logPaymentFailure`)
  carry the nonce, never the payload, signature, payment header or JWT.
- **Edge (P4, R15):** keyless requests take two APISIX routes. `v1-x402-pay.json` covers POST
  `/v1/transcribe` and `/v1/collections/{id}/query` at 10/min per client address.
  `v1-x402-read.json` covers the six `ct_` token GETs at 60/min per client address. Both have
  priority 10, apply only without `X-API-Key`, have no forward-auth, use real-ip from
  `APISIX_TRUSTED_INGRESS_CIDR`, and set `X-LLM-Auth-Mode: x402` plus the gateway secret.
  `well-known.json` serves `GET /.well-known/x402` (both ingress files route it to the gateway).
  `apply-config.sh` applies six routes (with the two `/mcp` routes); `--dry-run <dir>` renders them without the admin API.
  Keyed traffic still takes `v1-api.json`, unchanged.
- **R14 (keyless transcribe):** at most one expandable source (channel, handle or playlist, in
  ANY of url/urls/channel_url/channel_urls, classified by ingest's own `sourceList` +
  `parseYouTubeUrl`) and at most 3 videos from it (3 when unset), else 400 before any YouTube call. An identical body (normalised; URL scheme and host
  lower-cased, video ids kept as they are) re-uses its live quote for the quote TTL.
- **Discovery:** the plain 402 carries `extensions.bazaar` (`@x402/extensions`, method filled
  in as POST) and `resource.serviceName: llmexpert` plus tags; failure 402s carry none.
  Bazaar must stay in the PAYMENT-REQUIRED header (v2 clients read only the header and echo
  `extensions` from it), so it is minimal (no output example, one input example, smallest
  schema) and a test holds the header under 3 KiB. Response-header buffers are 16k at both
  nginx layers (APISIX `http_server_configuration_snippet`, ingress `proxy-buffer-size`, and
  the compose edge): the 4k default 502'd with "upstream sent too big header".
  `/.well-known/x402` lists both paid routes, or `[]` when x402 is off or misconfigured.
- **Buyer (live check):** `X402_BUYER_KEY=… npx ts-node scripts/x402/buyer.ts --url <yt> [--poll]`
  or `--collection <id> --query "…"`. The key comes from the shell only and is never printed;
  the returned collection token is printed once on a labelled line, then redacted; token reads
  are bearer only. `X402_BUYER_MAX_USD` / `--max-usd` (default `$1`, the SDK's own default) is the
  per-payment spend cap, printed once. Above it the SDK refuses client-side, before signing
  ("rejected by spendControls.maxAmountPerPayment"), so raise it for a quote above a dollar, e.g.
  `$1.10` for a 10-minute video. The cap never goes to `false`, which would drop the asset allow-list.
- **Probe:** `npx ts-node scripts/x402/facilitator-probe.ts [--domain-only]`. It is read-only
  (on-chain domain check, `/supported`, an unpaid verify) and is run by the owner before a
  live check, with values in the shell only.

## /v1 House-collection search (TC3)

`POST /v1/search/{slug}` (`{question, filters?}`, scope `query`) is a collection query of one curated
collection, restricted by filters. `src/services/search/houseCollections.ts` is the only registry: a slug
maps to an env variable holding its collection id (`talks` → `TALKS_COLLECTION_ID`, in `gcp-config`) and an
adapter (`src/services/search/adapters/*.ts`: `filterFields`, `validate` → 400 listing valid values,
`resolve` → both ids per matched video or null for no filter, `facets` per citation). Unknown slug 404,
unconfigured 503. Unknown top-level body fields are a 400 (a filter sent beside `filters` is told to go
inside), so a filter can never be dropped silently. `searchService` runs the steps for the keyed controller and both x402 halves:
prepare (400s before any 402) → authorize (public: anyone; private: owner only, else 403) → resolve →
run. A filter that matches nothing answers 200 `{answer: null, citations: [], matched: 0}` with no
charge and no free unit (on the paid x402 path, before the nonce is claimed). Otherwise it is
`v1QueryService.query` with `restrictContentIds`, so pricing, the free allowance, events, the snippet
cap and single-turn are the collection query's. rag-widget sends chat-copilot the `contentIds`
variable (a JSON array string) only when restricted; chat-copilot ORs one `content_id` filter per id
(cap 2000) on the transcript search only. A new house collection is one registry entry, one adapter
and one MCP tool (`search_talks` in mcp-shim 0.3.0).

## Public search page (#51)

`/talks` is a public SPA route (declared before `App.tsx`'s catch-all; in `app.ts`'s SPA list and both
ingress files) rendering `src/views/talks`, slug-parametrized. Its API is same-origin, with no API key:
`GET /api/public/search/:slug/meta` (the adapter's `summary()`, cached 60 s, plus the visitor's allowance
left) and `POST /api/public/search/:slug` (`publicSearchController`, the `searchService` steps as `/v1`).
An anonymous visitor uses the **web allowance** (`v1:free:web:ip|all:…`, `PUBLIC_FREE_QUERIES_WEB_PER_IP_DAY`
10 / `_GLOBAL_DAY` 1000, separate from the API's), then gets 402 `web_allowance_reached`: a sign-in prompt,
never an x402 document. A signed-in visitor (`optionalAuth0User`: a bad Bearer is 401, never anonymous)
runs as `authMode: 'web'` (no key row: `isSynthesizedPrincipal`), on the account allowance, then $0.02
behind the `/v1` pre-gate (402 insufficient balance with `top_up_url`). Events carry `source: 'web'` and
refusals `outcome: 'refused'` (migration 022; `/v1` rows never name `source`, so they work without it).
Login takes `returnTo`, allowlisted to `/talks` or `/ai-career` plus a query.

## GCP Billing Queries

BigQuery billing export is configured for programmatic cost access.

**Dataset**: `rag-widget.billing_export`
**Billing Account**: `01E544-3E46D4-5D2BD4`

```sql
-- Total costs by service (current month)
SELECT
  service.description AS service,
  SUM(cost) AS total_cost
FROM `rag-widget.billing_export.gcp_billing_export_v1_01E544_3E46D4_5D2BD4`
WHERE project.id = 'rag-widget'
  AND invoice.month = FORMAT_DATE('%Y%m', CURRENT_DATE())
GROUP BY 1
ORDER BY 2 DESC;

-- Daily costs for SIT environment
SELECT
  DATE(usage_start_time) AS date,
  SUM(cost) AS daily_cost
FROM `rag-widget.billing_export.gcp_billing_export_v1_01E544_3E46D4_5D2BD4`
WHERE project.id = 'rag-widget'
GROUP BY 1
ORDER BY 1 DESC
LIMIT 30;
```

Run queries via CLI: `bq query --use_legacy_sql=false 'YOUR_QUERY'`

## Project Commands
- Build: `npm run build`
- Development: `npm run dev`
- Lint: `npm run lint`
- Test (all): `npm test`
- Test specific file: `npm test -- path/to/file.test.ts`
- Test watch mode: `npm run test:watch`
- Test coverage: `npm run test:coverage`
- Database migrations: `npm run db:migrate`
- Migration status: `npm run db:migrate:status`
- Rollback migration: `npm run db:migrate:rollback`

## Database Migrations

### Overview
Schema changes are managed through versioned SQL migrations. The migration system uses a custom TypeScript runner (`database/migrate.ts`) that tracks applied migrations in a `schema_migrations` table.

**IMPORTANT**: Do NOT modify `database/init.sql` directly for schema changes. Always create a new migration file.

### How It Works
- `database/init.sql` - Full schema for NEW database initialization only
- `database/migrations/` - Versioned SQL files for schema changes
- `schema_migrations` table - Tracks which migrations have been applied
- Kubernetes runs migrations automatically via init container before API starts

### Creating a New Migration

1. **Create migration file** in `database/migrations/`:
   ```
   NNN_description.sql
   ```
   Example: `001_add_user_preferences.sql`

2. **Write idempotent SQL** (use IF EXISTS / IF NOT EXISTS):
   ```sql
   -- Migration: Add user preferences
   -- Version: 001
   -- Date: 2026-01-24

   ALTER TABLE users ADD COLUMN IF NOT EXISTS preferences JSONB DEFAULT '{}';
   CREATE INDEX IF NOT EXISTS idx_users_preferences ON users USING GIN(preferences);
   ```

3. **Update init.sql** with the same changes (for new installations)

4. **Run migration**:
   ```bash
   npm run db:migrate
   ```

5. **(Optional) Create rollback file** `NNN_description.down.sql`:
   ```sql
   DROP INDEX IF EXISTS idx_users_preferences;
   ALTER TABLE users DROP COLUMN IF EXISTS preferences;
   ```

### Migration Commands
```bash
# Check which migrations are pending/applied
npm run db:migrate:status

# Run all pending migrations
npm run db:migrate

# Rollback last migration (requires .down.sql file)
npm run db:migrate:rollback
```

### Best Practices
- **Always use IF NOT EXISTS / IF EXISTS** for idempotent migrations
- **Keep init.sql in sync** - update it after creating each migration
- **Test locally first** - run `npm run db:migrate:status` before applying
- **One logical change per migration** - easier to rollback if needed

### Kubernetes Deployment
Migrations run automatically in Kubernetes via an init container (`run-migrations`) before the API service starts. No manual intervention needed for deployments.

The init container runs the **compiled** runner (`node dist/database/migrate.js migrate`), not `ts-node`. The production image installs `npm ci --omit=dev`, so `ts-node`/`typescript` are not available at runtime. `npm run build` emits the runner via `tsconfig.migrate.json`, and the Dockerfile copies the `.sql` files to `dist/database/migrations` beside it (`migrate.ts` resolves them as `path.join(__dirname, 'migrations')`). If you add an import to `database/migrate.ts`, it must come from `dependencies` — not `devDependencies`.

## Code Style Guidelines
- TypeScript with strict typing - avoid `any` when possible
- IMPORTANT: Use relative paths for imports, NOT path aliases: 
  - Correct: `import { logger } from '../../config/logger';`
  - Incorrect: `import { logger } from '@/config/logger';`
- Import order: external libraries first, then internal modules
- Unused parameters prefixed with underscore: `function foo(_unused: string)`
- Use async/await for asynchronous operations
- Model-View-Controller pattern for API endpoints
- Services for business logic implementation
- Error handling: Use custom error classes with errorHandler middleware
- Use logger from config instead of console.log

## TypeScript Error Handling Tips
- Always specify the error type in catch blocks: `catch (error: any) { ... }`
- For "Property does not exist on type 'never'" errors in functions like useEffect cleanups:
  - Use explicit type assertions: `if (socket && (socket as WebSocket).readyState === WebSocket.OPEN)`
  - This is particularly important for variables that TypeScript might not correctly track through closures
- For event handlers, explicitly type the event parameter: `(event: React.ChangeEvent<HTMLInputElement>)`
- When using generics with React useState, always provide explicit type: `useState<Record<string, VideoStatus>>({})`

## Project Structure
- `src/api/` - Controllers, routes, middlewares
- `src/config/` - Environment variables, logging
- `src/db/` - Sequelize models
- `src/services/` - Business logic
- `src/types/` - TypeScript type definitions
- `src/utils/` - Helper functions
- `src/views/` - React frontend components (integrated frontend, used in development)
- `database/` - PostgreSQL schema and migrations
  - `init.sql` - Full schema (for new DB initialization)
  - `migrate.ts` - Migration runner
  - `migrations/` - Versioned SQL migration files

## Application Architecture & Frontend Structure

### Overall Architecture
This application consists of 5 main services when deployed:
1. **Frontend (Landing Page)** - Public marketing site (port 3003)
2. **API Service** - Combined API + Dashboard UI (port 3001)
3. **PostgreSQL** - Main database (port 5432)
4. **Qdrant** - Vector database (port 6333)
5. **Chat Copilot WebAPI** - Semantic kernel service (port 3080)

### Frontend Applications
This project has TWO separate frontend applications serving different purposes:

### 1. Dashboard UI (`/home/rgann/rag-widget/src/views/`)
- **Location**: Part of the main rag-widget repository
- **Purpose**: Full-featured admin dashboard and management interface
- **Components**: App.tsx, Dashboard, Channel management, Video processing, Chat interface, etc.
- **How it's served**: By the api-service container on port 3001
- **Access**: 
  - Development: `http://localhost:3001` after running `npm run dev`
  - Docker-compose: `http://localhost:3001` after login
  - Kubernetes: Through the api-service deployment
- **Build process**: 
  - TypeScript compiled to `dist/`
  - React components bundled to `public/js/bundle.js` via webpack
  - Served by Express through SPA fallback routes in app.ts
- **IMPORTANT**: This IS the main application interface - DO NOT DELETE

### 2. Marketing Landing Page (`/home/rgann/test-landing-page/`)
- **Location**: Separate repository outside the main project
- **Purpose**: Public-facing marketing/landing page
- **Components**: Hero section, Navbar, Pricing, Features, etc.
- **Function**: Entry point for users - contains login/signup buttons that redirect to api-service auth
- **How it's served**: As a separate nginx container on port 3003
- **Docker Image**: `rag-widget-frontend:latest`
- **Configuration Issue**: Has hardcoded API URLs that need to be environment-aware

### Authentication Flow
1. User visits landing page at `http://localhost:3003`
2. User clicks "Login" or "Get Started" button
3. Landing page redirects to `http://localhost:3001/api/auth/login` (api-service)
4. Auth0 handles authentication
5. After successful auth, user is redirected to dashboard at `http://localhost:3001/dashboard`
6. User now uses the dashboard UI served by api-service

### Common Issues & Solutions
- **Redirect URL Issue**: Landing page uses `API_URL=http://api-service:3001` which browsers can't resolve
  - Solution: Use `API_URL=http://localhost:3001` for browser-accessible URLs
- **Dashboard Not Loading**: Ensure webpack has built `public/js/bundle.js`
  - Run `npm run build` to compile both server and client code
- **Changes Not Reflecting**: Remember which frontend you're modifying
  - Dashboard changes: Edit files in `src/views/`
  - Landing page changes: Edit files in the test-landing-page repo

### Important Architecture Notes
- The api-service serves BOTH the API endpoints AND the dashboard UI
- The landing page is just a marketing site - all app functionality is in the dashboard
- Both frontends are essential - landing page for marketing, dashboard for functionality
- In production deployments, ensure both are properly configured and accessible

## Configuration API Endpoint
### Purpose
The `/api/config` endpoint provides environment-specific configuration to the frontend. This is the recommended pattern for passing backend-only environment variables to the React frontend.

### Usage
```javascript
// Frontend code
fetch('/api/config')
  .then(res => res.json())
  .then(result => {
    if (result.success && result.data) {
      // Use configuration values
      const { environment, showDebug } = result.data;
    }
  });
```

### Adding New Configuration Values
When you need to expose backend environment variables to the frontend:

1. **Update the config controller** (`src/api/controllers/configController.ts`):
```typescript
const config = {
  environment,
  showDebug: !isProduction,
  // Add new config values here
  apiUrl: process.env.EXTERNAL_API_URL,
  featureFlags: {
    enableNewFeature: process.env.ENABLE_NEW_FEATURE === 'true'
  }
};
```

2. **Use in React components**:
```typescript
const [config, setConfig] = useState({});
useEffect(() => {
  fetch('/api/config').then(/* ... */);
}, []);
```

### Benefits
- **Security**: Backend secrets never exposed to frontend
- **Runtime Configuration**: Changes without rebuilding
- **Environment Separation**: Different configs per deployment
- **Type Safety**: Can add TypeScript interfaces for config shape

## Kubernetes Deployment Architecture

### Critical URL Configuration Principle
In Kubernetes deployments, there are two distinct types of communication that require different URL configurations:

#### 1. Internal Cluster Communication (Pod-to-Pod)
- **Used for**: Backend services communicating with each other
- **URL Format**: `http://service-name:port` (e.g., `http://chat-copilot-webapi:3080`)
- **Examples**: 
  - Kernel service API calls
  - Database connections
  - Service-to-service communication
- **Environment Variables**: Use internal URLs like `KERNEL_API_URL=http://chat-copilot-webapi:3080`

#### 2. Browser/Frontend Communication
- **Used for**: JavaScript running in browsers (including dashboard UI)
- **URL Format**: External ingress URLs (e.g., `https://rag-widget.local/chat-copilot`)
- **Examples**:
  - SignalR connections from frontend
  - API calls from dashboard JavaScript
  - WebSocket connections
- **Implementation**: Use `/api/config/chat` endpoint to provide external URLs to frontend

#### Why This Distinction Matters
- **Browsers cannot resolve internal Kubernetes service names** like `chat-copilot-webapi`
- **Internal cluster URLs will cause CSP violations** and DNS resolution failures in browsers
- **The same service needs different URLs** depending on whether it's accessed from backend code vs. frontend JavaScript

#### SignalR Configuration Example
```typescript
// Backend kernel service (internal communication)
KERNEL_API_URL=http://chat-copilot-webapi:3080

// Frontend SignalR (external communication via config endpoint)
GET /api/config/chat → {"chatApiUrl": "https://rag-widget.local/chat-copilot"}
```

#### Ingress Configuration for SignalR
- **Path Rewriting Required**: Use `nginx.ingress.kubernetes.io/rewrite-target: /$2` with regex paths
- **WebSocket Support**: Add `nginx.ingress.kubernetes.io/websocket-services: "chat-copilot-webapi"`
- **Separate Ingress**: Create dedicated ingress for chat-copilot to avoid path conflicts

## Lazy-Loaded Page User Authentication Pattern

### Problem
Pages loaded with `React.lazy()` may render before `authState.user` is populated through the main authentication flow, causing "Failed to load user data" errors.

### Solution Pattern
For any new lazy-loaded pages that require user authentication, use this pattern:

```typescript
interface PageProps {
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  user?: UserProfileResponse['user'] | null;
}

const PageComponent: React.FC<PageProps> = ({ authenticatedFetch, user: initialUser }) => {
  // Local user state with fallback to prop
  const [user, setUser] = useState<UserProfileResponse['user'] | null>(initialUser || null);
  
  // User profile fetch function
  const fetchUserProfile = async (): Promise<UserProfileResponse['user']> => {
    try {
      const response = await authenticatedFetch('/api/auth/profile');
      
      if (!response.ok) {
        throw new Error(`Failed to fetch user profile: ${response.status} ${response.statusText}`);
      }
      
      const data = await response.json();
      
      // Handle different response formats from profile endpoint
      if (data.data && data.data.user) {
        return data.data.user;
      } else if (data.data) {
        return data.data;
      } else if (data.user) {
        return data.user;
      } else {
        throw new Error('Invalid user profile data structure');
      }
    } catch (error) {
      console.error('Error fetching user profile:', error);
      throw error;
    }
  };
  
  // Auto-fetch user profile if not provided as prop
  useEffect(() => {
    if (!user) {
      fetchUserProfile()
        .then(userData => {
          setUser(userData);
        })
        .catch(error => {
          console.error('Failed to fetch user profile:', error);
        });
    }
  }, []);
  
  // Show error if user still not available
  if (!user) {
    return <div className="error">Failed to load user data. Please refresh the page.</div>;
  }
  
  // Rest of component...
};
```

### Key Points
1. **Rename prop**: `user` → `user: initialUser` to avoid naming conflicts
2. **Local state**: Use `useState` with fallback to prop value
3. **Fetch function**: Implement `fetchUserProfile` with proper error handling
4. **Auto-fetch**: Use `useEffect` to fetch user data if not provided
5. **Error fallback**: Show error message if user data cannot be loaded

### Examples
- Library page: `src/views/library/index.tsx`
- Upload page: `src/views/upload/index.tsx`
- Channels page: `src/views/channels/index.tsx`

## Adding New Pages Checklist

When adding a new page/route to the dashboard (e.g., `/new-feature`), you must update **THREE** locations:

### 1. React Router Route (`src/views/App.tsx`)
Declare the lazy page once at **module scope** (next to the other `React.lazy` pages at the top of
`App.tsx`) — never inside the render callback. A `React.lazy` created during render is a new component
type on every `App` re-render, so the page remounts and re-suspends and can sit on its Suspense
fallback indefinitely (this left `/channels/:id` stuck on "Loading channel details..." until reload).
```tsx
const NewFeaturePage = React.lazy(() => import('./newFeature'));
```
Then add a route for the page:
```tsx
<Route exact path="/new-feature" render={(props) => {
  return (
    <React.Suspense fallback={<div>Loading new feature page...</div>}>
      <NewFeaturePage
        {...props}
        authenticatedFetch={authenticatedFetch}
        user={authState.user}
      />
    </React.Suspense>
  );
}} />
```

### 2. Express SPA Fallback Routes (`src/app.ts`)
Add the route to the SPA fallback array (around line 260):
```typescript
app.get(['/', '/dashboard', '/dashboard/*', '/channels', '/channels/*',
  // ... existing routes ...
  '/new-feature', '/new-feature/*'  // Add your new route here
], (req: Request, res: Response) => {
  res.sendFile(path.join(__dirname, '../public/index.html'));
});
```

### 3. Kubernetes Ingress — **BOTH** `kubernetes/ingress.yml` AND `kubernetes/overlays/production/ingress-prod.yaml`

> ⚠️ **`kubernetes/ingress.yml` is NOT what deploys production.** The live `rag-widget-ingress` on Vultr is
> rendered from **`kubernetes/overlays/production/ingress-prod.yaml`**. This checklist used to name only
> `ingress.yml`, and that cost us: the `/knowledge` page (KC-23) was added there, every automated check
> confirmed the path was present and correctly ordered before the catch-all — and the page would still have
> served the **landing page** in prod, because the overlay never got the entry. Add the path to **both**
> files. Verify against the cluster, not the repo:
> `kubectl get ingress rag-widget-ingress -n rag-widget -o jsonpath='{range .spec.rules[*].http.paths[*]}{.path}{"\n"}{end}'`
>
> Also: do **not** `kubectl apply -f kubernetes/ingress.yml` against prod — it lacks the live annotations
> (cert-manager TLS issuer, ingress class, CORS, rate limits) and applying it **strips them**. Run
> `kubectl diff` first, always.

Add a path entry **before** the catch-all `/` route (which goes to the landing page):
```yaml
      - path: /new-feature
        pathType: Prefix
        backend:
          service:
            name: api-service
            port:
              number: 3001
      # Landing page (catch-all, must be last)
      - path: /
        pathType: Prefix
        backend:
          service:
            name: frontend
            port:
              number: 3003
```

### Why All Three Are Required
| Location | Purpose | What Happens If Missing |
|----------|---------|------------------------|
| App.tsx | React Router handles client-side navigation | 404 error when navigating within the app |
| app.ts | Express serves index.html for direct URL access | Falls through to API routes or 404 |
| ingress.yml | Kubernetes routes traffic to correct service | Request goes to landing page (port 3003) instead of api-service (port 3001) |

### After Making Changes
1. Rebuild the Docker image: `docker build -t rag-widget-api-service:latest ...`
2. Apply ingress changes: `kubectl apply -f kubernetes/ingress.yml`
3. Restart the deployment: `kubectl rollout restart deployment/api-service`