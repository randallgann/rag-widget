import { Request, Response, NextFunction } from 'express';
import { programmaticApiKeyService } from '../../../services/programmaticApiKey/programmaticApiKeyService';
import { requireScope } from '../../../services/programmaticApiKey/authorization';
import { checkQueryBudget } from '../../../services/programmaticApiKey/costGovernance';
import { consumeRateLimit, rateLimitExceededDetail } from '../../../services/programmaticApiKey/rateLimit';
import { problems } from '../../middlewares/problemDetails';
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
function requiredScopeFor(method: string, path: string): ProgrammaticApiKeyScope {
  // /query and /chat are both generative READ operations (scope: query), not writes.
  if (method === 'POST' && (path === '/v1/query' || path === '/v1/chat')) {
    return 'query';
  }
  if (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') {
    return 'write';
  }
  return 'read';
}

/** The routes that spend tokens — mirror of where v1SpendPreGate is mounted. */
function isSpendingRoute(method: string, path: string): boolean {
  return method === 'POST' && (
    path === '/v1/query' ||
    path === '/v1/chat' ||
    path === '/v1/channels' ||
    /^\/v1\/channels\/[^/]+\/sources$/.test(path)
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

    if (isSpendingRoute(method, path)) {
      const budget = await checkQueryBudget(principal);
      if (!budget.allowed) {
        throw problems.paymentRequired(budget.detail || 'Spend cap exceeded.');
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
      ...(principal.tokenBudgetPeriod !== null && {
        [PRINCIPAL_HEADERS.budget]: String(principal.tokenBudgetPeriod)
      })
    });
    res.status(204).end();
  } catch (error) {
    next(error);
  }
};
