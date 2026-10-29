import { Router, Request, Response } from 'express';
import { requestId, problemErrorHandler, sendProblem, problems } from '../middlewares/problemDetails';
import { v1EdgeAuth, v1EdgeRateLimiter, v1EdgeSpendPreGate } from '../middlewares/v1GatewayTrust';
import { v1Idempotency } from '../middlewares/v1Idempotency';
import { x402Payment } from '../middlewares/x402Payment';
import { postQuery } from '../controllers/v1/v1QueryController';
import { postChat } from '../controllers/v1/v1ChatController';
import {
  listChannels,
  getChannel,
  listChannelSources,
  getSource
} from '../controllers/v1/v1ChannelController';
import { createChannel, addSource } from '../controllers/v1/v1WriteController';
import { getUsage } from '../controllers/v1/v1UsageController';
import {
  postQuote,
  transcribe,
  listCollections,
  createCollection,
  getCollection,
  addSources,
  queryCollection,
  getJob
} from '../controllers/v1/v1CollectionController';
import { getVideoTranscript } from '../controllers/v1/v1TranscriptController';
import { postSearch } from '../controllers/v1/v1SearchController';

/**
 * The /v1 programmatic API surface (contract: openapi/openapi-v1.yaml).
 * Auth is API-key only (B3); every response error is RFC 9457
 * application/problem+json (G4).
 *
 * Edge enforcement (M3, B2): the v1Edge* middlewares dispatch on
 * V1_TRUST_GATEWAY_AUTH. When the APISIX gateway fronts /v1 it has already
 * authenticated, scope-checked, rate-limited, and spend-gated via
 * /internal/v1/authenticate, so they pass through and only fine-grained
 * channel authorization (in the controllers) runs here; when off, the M1/M2
 * in-process chain runs unchanged.
 *
 * Spending routes (query + writes) run: idempotency replay first (a replay
 * was already paid for and performs no new work), then the B5 spend
 * pre-gate (402 before any LLM/pipeline spend), then the controller.
 */
const router = Router();

router.use(requestId);
// x402 rail (T3): inert unless the APISIX x402 route sent the request; must run before auth.
router.use(x402Payment);
router.use(v1EdgeAuth);
router.use(v1EdgeRateLimiter);

// Query
router.post('/query', v1Idempotency, v1EdgeSpendPreGate, postQuery);

// Chat (streaming-only SSE; ADR-0023). Same spend pre-gate as /query. No
// idempotency middleware: the client sends no Idempotency-Key and a streamed
// response is not cleanly replayable, so a stored-response replay would be a
// no-op at best.
router.post('/chat', v1EdgeSpendPreGate, postChat);

// Channels
router.get('/channels', listChannels);
router.get('/channels/:channelId', getChannel);
router.post('/channels', v1Idempotency, v1EdgeSpendPreGate, createChannel);

// Sources
router.get('/channels/:channelId/sources', listChannelSources);
router.get('/sources/:sourceId', getSource);
router.post('/channels/:channelId/sources', v1Idempotency, v1EdgeSpendPreGate, addSource);

// Transcription API (T1). Static paths before :params. /quote is free: no
// idempotency, no spend pre-gate. The exact price check happens in the service
// (checkIngestBudget -> 402 with the quote); the pre-gate here is the coarse one.
router.post('/quote', postQuote);
router.post('/transcribe', v1Idempotency, v1EdgeSpendPreGate, transcribe);
router.get('/collections', listCollections);
router.post('/collections', v1Idempotency, v1EdgeSpendPreGate, createCollection);
router.get('/collections/:collectionId', getCollection);
router.post('/collections/:collectionId/sources', v1Idempotency, v1EdgeSpendPreGate, addSources);
router.post('/collections/:collectionId/query', v1Idempotency, v1EdgeSpendPreGate, queryCollection);
router.get('/jobs/:jobId', getJob);
// Transcript of a video in one of the key's collections (T2): a read, no spend gate.
router.get('/videos/:youtubeId/transcript', getVideoTranscript);

// House-collection search (TC3): a collection query of a curated collection, with filters.
router.post('/search/:slug', v1Idempotency, v1EdgeSpendPreGate, postSearch);

// Usage
router.get('/usage', getUsage);

// Unknown /v1 paths are problem+json 404s, not the SPA fallback
router.use((req: Request, res: Response) => {
  sendProblem(res, problems.notFound(`No such endpoint: ${req.method} ${req.originalUrl}`));
});

router.use(problemErrorHandler);

export default router;
