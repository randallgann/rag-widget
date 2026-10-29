import { Request, Response, NextFunction } from 'express';
import { budgetDenialProblem, checkQueryBudget, preGatePriceUsdMicros } from '../../services/programmaticApiKey/costGovernance';
import { freePublicQueryAvailable, publicQueryTarget } from '../../services/v1/publicAllowance';
import { problems } from './problemDetails';

/**
 * Spend pre-gate for /v1 (B5, authorize half of authorize->capture): rejects
 * requests with 402 BEFORE any LLM or ingestion-pipeline work when the key's
 * period budget or the tenant wallet is exhausted, or the owner is in
 * payment_required. Backed by Redis counters (costGovernance) so it is
 * correct under concurrent agent traffic; falls back to Postgres — never
 * open — when Redis is down.
 *
 * Mounted on POST /v1/query and the /v1 write endpoints, mirroring where the
 * APISIX gateway will enforce it in M3 (before app-level channel authz, so a
 * denial reveals only the caller's own account state).
 *
 * Must run after v1ApiKeyAuth (needs req.principal). A budget-check failure
 * (e.g. Postgres also down) propagates as a 5xx: fail closed, per the
 * documented policy.
 *
 * TC1: a query on a PUBLIC collection while the caller's free allowance lasts (peek only)
 * skips the budget check, so an empty wallet still gets its free answers. Everything else
 * is unchanged.
 */
export const v1SpendPreGate = async (req: Request, _res: Response, next: NextFunction) => {
  try {
    const principal = req.principal;
    if (!principal) {
      throw problems.unauthorized('Missing X-API-Key header.');
    }

    // A collection query, or a house-collection search (TC3), of a public collection.
    const target = req.method === 'POST' ? publicQueryTarget(req.path) : null;
    if (target && await freePublicQueryAvailable(target, principal.ownerUserId)) {
      return next();
    }

    const budget = await checkQueryBudget(principal, preGatePriceUsdMicros(req.method, req.path));
    if (!budget.allowed) {
      throw budgetDenialProblem(budget);
    }

    next();
  } catch (error) {
    next(error);
  }
};
