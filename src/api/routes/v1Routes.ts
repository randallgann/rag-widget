import { Router, Request, Response } from 'express';
import { requestId, problemErrorHandler, sendProblem, problems } from '../middlewares/problemDetails';
import { v1ApiKeyAuth } from '../middlewares/v1Auth';
import { v1RateLimiter } from '../middlewares/v1RateLimiter';
import { v1Idempotency } from '../middlewares/v1Idempotency';
import { postQuery } from '../controllers/v1/v1QueryController';
import {
  listChannels,
  getChannel,
  listChannelSources,
  getSource
} from '../controllers/v1/v1ChannelController';
import { getUsage } from '../controllers/v1/v1UsageController';

/**
 * The /v1 programmatic API surface (contract: openapi/openapi-v1.yaml).
 * Auth is API-key only (B3); every response error is RFC 9457
 * application/problem+json (G4). Enforcement lives here as Express
 * middleware until the APISIX gateway lands (B2).
 */
const router = Router();

router.use(requestId);
router.use(v1ApiKeyAuth);
router.use(v1RateLimiter);

// Query
router.post('/query', v1Idempotency, postQuery);

// Channels
router.get('/channels', listChannels);
router.get('/channels/:channelId', getChannel);

// Sources
router.get('/channels/:channelId/sources', listChannelSources);
router.get('/sources/:sourceId', getSource);

// Usage
router.get('/usage', getUsage);

// Write endpoints (POST /channels, POST /channels/:id/sources) are a later
// slice — respond 501 so the contract's reserved operations are explicit
router.post('/channels', (_req: Request, res: Response) => {
  sendProblem(res, problems.notImplemented('Channel creation via /v1 is not yet available.'));
});
router.post('/channels/:channelId/sources', (_req: Request, res: Response) => {
  sendProblem(res, problems.notImplemented('Source ingestion via /v1 is not yet available.'));
});

// Unknown /v1 paths are problem+json 404s, not the SPA fallback
router.use((req: Request, res: Response) => {
  sendProblem(res, problems.notFound(`No such endpoint: ${req.method} ${req.originalUrl}`));
});

router.use(problemErrorHandler);

export default router;
