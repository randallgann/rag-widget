import { Router, Request, Response } from 'express';
import { requestId, problemErrorHandler, sendProblem, problems } from '../middlewares/problemDetails';
import { v1EdgeAuth, v1EdgeRateLimiter, v1EdgeSpendPreGate } from '../middlewares/v1GatewayTrust';
import { v1Idempotency } from '../middlewares/v1Idempotency';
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
router.use(v1EdgeAuth);
router.use(v1EdgeRateLimiter);

// Query
router.post('/query', v1Idempotency, v1EdgeSpendPreGate, postQuery);

// Channels
router.get('/channels', listChannels);
router.get('/channels/:channelId', getChannel);
router.post('/channels', v1Idempotency, v1EdgeSpendPreGate, createChannel);

// Sources
router.get('/channels/:channelId/sources', listChannelSources);
router.get('/sources/:sourceId', getSource);
router.post('/channels/:channelId/sources', v1Idempotency, v1EdgeSpendPreGate, addSource);

// Usage
router.get('/usage', getUsage);

// Unknown /v1 paths are problem+json 404s, not the SPA fallback
router.use((req: Request, res: Response) => {
  sendProblem(res, problems.notFound(`No such endpoint: ${req.method} ${req.originalUrl}`));
});

router.use(problemErrorHandler);

export default router;
