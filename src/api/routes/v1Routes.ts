import { Router, Request, Response } from 'express';
import { requestId, problemErrorHandler, sendProblem, problems } from '../middlewares/problemDetails';
import { v1ApiKeyAuth } from '../middlewares/v1Auth';
import { v1RateLimiter } from '../middlewares/v1RateLimiter';
import { v1Idempotency } from '../middlewares/v1Idempotency';
import { v1SpendPreGate } from '../middlewares/v1SpendPreGate';
import { postQuery } from '../controllers/v1/v1QueryController';
import {
  listChannels,
  getChannel,
  listChannelSources,
  getSource
} from '../controllers/v1/v1ChannelController';
import { createChannel, addSource } from '../controllers/v1/v1WriteController';
import { getUsage } from '../controllers/v1/v1UsageController';

/**
 * The /v1 programmatic API surface (contract: openapi/openapi-v1.yaml).
 * Auth is API-key only (B3); every response error is RFC 9457
 * application/problem+json (G4). Enforcement lives here as Express
 * middleware until the APISIX gateway lands (B2 — M3 relocates the
 * Redis-backed rate limit + spend pre-gate to the gateway).
 *
 * Spending routes (query + writes) run: idempotency replay first (a replay
 * was already paid for and performs no new work), then the B5 spend
 * pre-gate (402 before any LLM/pipeline spend), then the controller.
 */
const router = Router();

router.use(requestId);
router.use(v1ApiKeyAuth);
router.use(v1RateLimiter);

// Query
router.post('/query', v1Idempotency, v1SpendPreGate, postQuery);

// Channels
router.get('/channels', listChannels);
router.get('/channels/:channelId', getChannel);
router.post('/channels', v1Idempotency, v1SpendPreGate, createChannel);

// Sources
router.get('/channels/:channelId/sources', listChannelSources);
router.get('/sources/:sourceId', getSource);
router.post('/channels/:channelId/sources', v1Idempotency, v1SpendPreGate, addSource);

// Usage
router.get('/usage', getUsage);

// Unknown /v1 paths are problem+json 404s, not the SPA fallback
router.use((req: Request, res: Response) => {
  sendProblem(res, problems.notFound(`No such endpoint: ${req.method} ${req.originalUrl}`));
});

router.use(problemErrorHandler);

export default router;
