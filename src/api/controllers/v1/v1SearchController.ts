import { Request, Response, NextFunction } from 'express';
import { logger } from '../../../config/logger';
import { programmaticApiKeyService } from '../../../services/programmaticApiKey/programmaticApiKeyService';
import { requireScope } from '../../../services/programmaticApiKey/authorization';
import { authorizeSearch, prepareSearch, resolveSearch, runSearch } from '../../../services/search/searchService';
import { isSynthesizedPrincipal } from '../../../types/programmaticApi';

/**
 * POST /v1/search/{slug} (scope: query; TC3, TALKS_COLLECTION_PLAN.md §11): a house collection's
 * search, e.g. /v1/search/talks. The body is {question, filters?}. A public house collection
 * answers like a public collection query (the caller pays the public fee or uses its free
 * allowance; single-turn); a filter that matches nothing answers 200 with answer:null and costs
 * nothing. The x402 halves (x402Payment, x402PaidRequest) run the same searchService steps.
 */
export const postSearch = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const principal = req.principal!;
    requireScope(principal, 'query');
    const prepared = await prepareSearch(req.params.slug, req.body);
    await authorizeSearch(principal, prepared.collection);
    const restriction = await resolveSearch(prepared);
    const result = await runSearch(prepared, restriction, principal, {
      kind: principal.authMode === 'x402' ? 'payer' : 'key',
      ip: req.ip,
    });

    if (!isSynthesizedPrincipal(principal)) {
      programmaticApiKeyService.recordUsage(principal.keyId, req.ip).catch(err => {
        logger.warn(`Failed to record key usage: ${err.message}`);
      });
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
};
