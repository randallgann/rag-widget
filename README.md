# LLMExpert API and dashboard

This is the main service behind [llmexpert.io](https://llmexpert.io). It turns
YouTube channels, single videos and uploaded documents into a searchable
knowledge base, then answers questions about them with timestamped sources.

I built and run it alone. The site is in early access.

## What it does

- **Ingest.** Add a YouTube channel, a video URL, or a PDF, DOCX or TXT file.
  Videos are transcribed with Whisper; everything is chunked and embedded.
- **Chat widget.** An embeddable widget answers visitor questions from that
  content and links each answer to the moment in the video it came from.
- **API.** A versioned `/v1` REST API with API keys, scopes, rate limits and a
  prepaid dollar balance.
- **MCP server.** `mcp-shim/` exposes the same API to AI agents as MCP tools.
- **Pay per call.** Some endpoints accept USDC payments over x402, with no
  account needed.
- **Talks search.** A public collection of conference talks, searchable at
  [llmexpert.io/talks](https://llmexpert.io/talks).

## How it fits together

```
browser / widget / agent
        |
   nginx ingress
        |
   +----+-----------------+----------------+
   |                      |                |
landing page        APISIX gateway      dashboard + API
(static site)       (/v1, /mcp)         (this repo)
                          |                |
                      mcp-shim         PostgreSQL
                                           |
                        Pub/Sub  <---------+--------->  chat service + Qdrant
                           |                            (retrieval and answers)
                  transcription worker
                  (yt-dlp + Whisper)
```

- **This repo:** the Express API, the React dashboard, the widget bundles, the
  MCP shim, database migrations and the Kubernetes manifests.
- **Transcription worker:**
  [video-processing-service](https://github.com/randallgann/video-processing-service).
- **Landing page:** a separate Next.js static site.
- **Chat service:** a .NET service built on Semantic Kernel, with Qdrant as the
  vector store. It is not in this repo.

## Stack

- TypeScript, Node.js, Express, Sequelize, PostgreSQL
- React, Tailwind, webpack
- Auth0 for sign-in
- Google Cloud Pub/Sub and Cloud Storage for the ingest pipeline
- Apache APISIX as the API gateway
- Kubernetes (k3s on a single VM) in production
- Jest for tests

## Layout

| Path | What is there |
|---|---|
| `src/api/` | Routes, controllers and middleware |
| `src/services/` | Business logic: ingest, billing, x402, transcription, demo widgets |
| `src/components/`, `src/views/` | The React dashboard |
| `widget/`, `widget-vanilla/` | The embeddable chat widget |
| `mcp-shim/` | The MCP server |
| `database/` | `init.sql` and numbered migrations |
| `kubernetes/` | Manifests and overlays |
| `tests/` | Unit and integration tests |
| `docs/` | Design notes and guides written along the way. Some describe earlier versions of the system. |

## Running it

```bash
npm ci
npm test          # jest
npm run lint
npm run build     # server, workers and client bundles
npm run dev       # API on :3001 plus webpack in watch mode
```

The API needs PostgreSQL, an Auth0 tenant and Google Cloud credentials to do
anything useful. `SetupGuide.md` and `docker-compose.local.yml` cover the local
setup. The files under `kubernetes/` named `*-template.yml` show which secrets
are expected; none of them hold real values.

## License

MIT. See [LICENSE](LICENSE).
