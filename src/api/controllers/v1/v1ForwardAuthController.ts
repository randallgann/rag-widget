import { Request, Response, NextFunction } from 'express';
import { programmaticApiKeyService } from '../../../services/programmaticApiKey/programmaticApiKeyService';
import { requireScope } from '../../../services/programmaticApiKey/authorization';
import { budgetDenialProblem, checkQueryBudget, preGatePriceUsdMicros } from '../../../services/programmaticApiKey/costGovernance';
import { consumeRateLimit, rateLimitExceededDetail } from '../../../services/programmaticApiKey/rateLimit';
import { problems } from '../../middlewares/problemDetails';
import { freePublicQueryAvailable, publicQueryTarget } from '../../../services/v1/publicAllowance';
import {
  verifyGatewaySecret,
  PRINCIPAL_HEADERS,
  ALL_CHANNELS_MARKER
} from '../../middlewares/v1GatewayTrust';
import { ProgrammaticApiKeyScope } from '../../../db/models/ProgrammaticApiKey';

/**
 * Forward-auth endpoint for the APISIX gateway (M3, blocker B2).
 *
 * APISIX's forward-auth plugin calls GET /internal/v1/authenticate for every
 * /v1 request, passing the original request's headers plus
 * X-Forwarded-Method / X-Forwarded-Uri. This endpoint reuses the M1/M2
 * enforcement stack — deterministic key lookup, active/expiry checks, the
 * action-scope check, the Redis rate-limit window, and the B5 spend
 * pre-gate — so the app stays the single source of truth for auth while the
 * gateway rejects early:
 *
 *   204 + X-LLM-* principal headers  -> APISIX copies them upstream
 *   401 bad/missing key              -> rejected at the edge
 *   403 missing action scope         -> rejected at the edge
 *   429 over rate (+ Retry-After)    -> rejected at the edge
 *   402 over budget / wallet debt    -> rejected at the edge (spending routes)
 *
 * Internal-only: requires the same X-Gateway-Secret APISIX injects, and the
 * ingress never routes /internal here. Keys are never forwarded upstream —
 * only the derived principal headers are.
 */

/** Coarse action scope demanded at the edge (B4 enforcement split). */
export function requiredScopeFor(method: string, path: string): ProgrammaticApiKeyScope {
  // /query, /chat and a collection query are generative READ operations (scope: query), not writes.
  if (method === 'POST' && (
    path === '/v1/query' ||
    path === '/v1/chat' ||
    /^\/v1\/collections\/[^/]+\/query$/.test(path) ||
    /^\/v1\/search\/[^/]+$/.test(path)
  )) {
    return 'query';
  }
  // A price quote changes nothing and costs nothing (T1).
  if (method === 'POST' && path === '/v1/quote') {
    return 'read';
  }
  if (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') {
    return 'write';
  }
  return 'read';
}

/**
 * The routes that spend tokens — mirror of where v1SpendPreGate is mounted.
 *
 * Transcription API routes (T1) use a TWO-STAGE gate. Here, at the edge, the price is
 * not known yet, so a spending route only gets the coarse checkQueryBudget pre-gate
 * (owner not blocked, wallet not empty, key budget not exhausted). The exact
 * checkIngestBudget runs in the service after the quote and answers 402 with the quote
 * in the problem body. So a nearly empty wallet passes here and is refused there.
 * POST /v1/quote and GET /v1/jobs/{id} are free and deliberately not listed.
 */
export function isSpendingRoute(method: string, path: string): boolean {
  return method === 'POST' && (
    path === '/v1/query' ||
    path === '/v1/chat' ||
    path === '/v1/channels' ||
    /^\/v1\/channels\/[^/]+\/sources$/.test(path) ||
    path === '/v1/collections' ||
    path === '/v1/transcribe' ||
    /^\/v1\/collections\/[^/]+\/(sources|query)$/.test(path) ||
    /^\/v1\/search\/[^/]+$/.test(path)
  );
}

export const authenticateGatewayRequest = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!verifyGatewaySecret(req)) {
      throw problems.unauthorized('Missing or invalid gateway credentials.');
    }

    const presented = req.header('X-API-Key');
    if (!presented) {
      throw problems.unauthorized('Missing X-API-Key header.');
    }

    const { principal, failure } = await programmaticApiKeyService.verifyKey(presented.trim());
    if (!principal) {
      if (failure === 'revoked') {
        throw problems.unauthorized('API key has been revoked.');
      }
      if (failure === 'expired') {
        throw problems.unauthorized('API key has expired.');
      }
      // malformed / not_found / bad_secret are deliberately indistinguishable
      throw problems.unauthorized('Invalid API key.');
    }

    const method = (req.header('X-Forwarded-Method') || 'GET').toUpperCase();
    const path = (req.header('X-Forwarded-Uri') || '/').split('?')[0].replace(/\/+$/, '') || '/';

    requireScope(principal, requiredScopeFor(method, path));

    const rate = await consumeRateLimit(principal);
    if (!rate.allowed) {
      res.setHeader('X-RateLimit-Remaining', '0');
      throw problems.rateLimited(rateLimitExceededDetail(principal), rate.retryAfterSeconds ?? 1);
    }
    if (rate.remaining !== null) {
      res.setHeader('X-RateLimit-Remaining', String(rate.remaining));
    }

    // TC1: a public collection's query (or a house-collection search, TC3) while the account's free
    // allowance lasts (peek) skips the wallet check.
    const publicTarget = method === 'POST' ? publicQueryTarget(path) : null;
    const freeAhead = publicTarget !== null && await freePublicQueryAvailable(publicTarget, principal.ownerUserId);
    if (isSpendingRoute(method, path) && !freeAhead) {
      const budget = await checkQueryBudget(principal, preGatePriceUsdMicros(method, path));
      if (!budget.allowed) {
        throw budgetDenialProblem(budget);
      }
    }

    res.set({
      [PRINCIPAL_HEADERS.keyId]: principal.keyId,
      [PRINCIPAL_HEADERS.publicKeyId]: principal.publicKeyId,
      [PRINCIPAL_HEADERS.owner]: principal.ownerUserId,
      [PRINCIPAL_HEADERS.scopes]: principal.scopes.join(','),
      [PRINCIPAL_HEADERS.channels]: principal.allChannels
        ? ALL_CHANNELS_MARKER
        : principal.allowedChannelIds.join(','),
      [PRINCIPAL_HEADERS.rateLimit]: String(principal.rateLimitPerMinute),
      ...(principal.budgetUsdMicrosPeriod !== null && {
        [PRINCIPAL_HEADERS.budget]: String(principal.budgetUsdMicrosPeriod)
      })
    });
    res.status(204).end();
  } catch (error) {
    next(error);
  }
};
