import { Router, RequestHandler } from 'express';
import { requestId, problemErrorHandler } from '../middlewares/problemDetails';
import { createCustomRateLimiter } from '../middlewares/widgetRateLimiter';
import { optionalAuth0User } from '../middlewares/optionalAuth0User';
import { getPublicSearchMeta, postPublicSearch, publicSearchNotFound } from '../controllers/publicSearchController';

/**
 * /api/public/search (#51): the public search page's same-origin API. No API key: an anonymous
 * visitor, or the dashboard session's Bearer. Per-IP rate limit first (20/min), then the
 * optional sign-in, then the handler; every error is problem+json.
 */
export function createPublicSearchRouter(limiter: RequestHandler = createCustomRateLimiter(20, 60_000)): Router {
  const router = Router();
  router.use(requestId);
  router.use(limiter);
  router.use(optionalAuth0User);
  router.get('/:slug/meta', getPublicSearchMeta);
  router.post('/:slug', postPublicSearch);
  router.use(publicSearchNotFound);
  router.use(problemErrorHandler);
  return router;
}

export default createPublicSearchRouter();
