import User from '../../db/models/User';
import { programmaticApiKeyService } from './programmaticApiKeyService';
import { ProgrammaticPrincipal, PeriodWindow } from '../../types/programmaticApi';
import { getRedisClient } from '../../config/redis';
import { logger } from '../../config/logger';
import { problems, ProblemError } from '../../api/middlewares/problemDetails';
import { LEGACY_MICROS_PER_TOKEN, loadPricingConfig, microsToUsdCents, queryFee } from '../pricing/pricingService';

/**
 * Cost governance for /v1 (B5), in USD micros (Issue #34): the wallet is
 * users.balance_usd_micros and a key's period cap is budget_usd_micros_period.
 *
 * Layer order: the payment_required kill switch on the owner -> the wallet ->
 * the per-key period budget.
 *
 * Two-phase (authorize -> capture) with Redis (G1) as the fast pre-gate:
 * the key's period consumption is a Redis counter seeded from Postgres on
 * cold read and bumped after every capture; Postgres (the ledger's
 * amount_usd_micros) stays the source of truth. The counter carries a short TTL so it expires
 * and re-seeds from Postgres periodically — that TTL IS the reconcile loop.
 *
 * Degradation policy (documented per B5): spend enforcement NEVER fails
 * open. If Redis is down the check falls back to the authoritative Postgres
 * sum; if Postgres also fails, the error propagates and the request is
 * rejected. (Rate limiting, by contrast, fails open — see v1RateLimiter.)
 */

export type BudgetDenialReason = 'payment_required' | 'wallet_exhausted' | 'key_budget_exhausted';

export interface BudgetCheckResult {
  allowed: boolean;
  reason?: BudgetDenialReason;
  detail?: string;
  /** The charge being authorized, when known (null on the coarse ingest pre-gate). */
  requiredUsdMicros?: number | null;
  balanceUsdMicros?: number;
}

/** USD micros as legacy tokens (rounded down), ONLY for the deprecated /v1/usage fields (sunset 2027-01-19). */
export function usdMicrosToLegacyTokens(usdMicros: number): number {
  return usdMicros > 0 ? Math.floor(usdMicros / LEGACY_MICROS_PER_TOKEN) : 0;
}

// How long a Redis spend counter lives before it expires and re-seeds from
// Postgres (bounded drift; Postgres is truth).
const SPEND_RECONCILE_TTL_SECONDS = parseInt(process.env.V1_SPEND_RECONCILE_TTL_SECONDS || '900', 10);

// Bump the counter only when it exists — INCRBY on a missing key would mint
// a counter holding just the delta, silently forgetting all prior period
// spend until the next reseed.
const INCR_IF_EXISTS_LUA = `
if redis.call('EXISTS', KEYS[1]) == 1 then
  return redis.call('INCRBY', KEYS[1], ARGV[1])
end
return nil
`;

/**
 * Redis key for a key's period spend counter in USD micros, e.g. v1:spendusd:<keyId>:202607. A new
 * namespace (Issue #34), so no token-valued counter from the previous release is ever read; the old
 * v1:spend: keys expire on their own TTL.
 */
function spendCounterKey(keyId: string, window: PeriodWindow): string {
  const start = window.start;
  const periodKey = `${start.getUTCFullYear()}${String(start.getUTCMonth() + 1).padStart(2, '0')}`;
  return `v1:spendusd:${keyId}:${periodKey}`;
}

/**
 * The key's period consumption, Redis-first: read the counter; on a cold
 * key seed it from Postgres (SET NX so concurrent seeders don't clobber a
 * counter that just took an INCRBY). On any Redis failure fall back to the
 * authoritative Postgres sum — never fail open, never silently return 0.
 */
async function getPeriodConsumptionCached(keyId: string, window: PeriodWindow): Promise<number> {
  const redis = getRedisClient();
  if (redis) {
    const counterKey = spendCounterKey(keyId, window);
    try {
      const cached = await redis.get(counterKey);
      if (cached !== null) {
        return parseInt(cached, 10) || 0;
      }
      // Cold key: seed from the source of truth
      const consumed = await programmaticApiKeyService.getPeriodConsumption(keyId, window);
      await redis.set(counterKey, String(consumed), 'EX', SPEND_RECONCILE_TTL_SECONDS, 'NX');
      return consumed;
    } catch (error: any) {
      logger.warn(`v1 spend counter unavailable in Redis, using Postgres directly (fail-closed policy): ${error.message}`);
    }
  }
  return programmaticApiKeyService.getPeriodConsumption(keyId, window);
}

/**
 * Reconcile step of the two-phase flow: after the token engine captures
 * spend in Postgres, bump the Redis counter so the NEXT pre-gate check sees
 * it without a DB round trip. Best-effort — a miss just means the counter
 * stays stale until its TTL re-seeds it from Postgres.
 */
export async function recordSpendInRedis(keyId: string, usdMicros: number): Promise<void> {
  if (usdMicros <= 0) {
    return;
  }
  const redis = getRedisClient();
  if (!redis) {
    return;
  }
  const window = programmaticApiKeyService.getPeriodWindow('current');
  try {
    await redis.eval(INCR_IF_EXISTS_LUA, 1, spendCounterKey(keyId, window), String(usdMicros));
  } catch (error: any) {
    logger.warn(`v1 spend counter reconcile failed (Postgres remains truth; TTL will re-seed): ${error.message}`);
  }
}

const QUERY_ROUTE = /^(?:\/v1)?\/(?:query|chat|collections\/[^/]+\/query|search\/[^/]+)\/?$/;

/**
 * The charge a pre-gate can name before the handler runs: the flat query fee on a query route
 * (POST /v1/query, /v1/chat, /v1/collections/{id}/query), null on an ingest route (priced later).
 * Accepts the path with or without the /v1 prefix.
 */
export function preGatePriceUsdMicros(method: string, path: string): number | null {
  return method.toUpperCase() === 'POST' && QUERY_ROUTE.test(path) ? queryFee(loadPricingConfig()) : null;
}

/**
 * Pre-flight check before any LLM/pipeline spend (authorize half of authorize->capture). A
 * denial maps to HTTP 402 (budgetDenialProblem). priceUsdMicros is the flat query fee on a query
 * route; null on an ingest route, whose price is not known yet: then only an empty wallet or an
 * exhausted key cap is refused here, and checkIngestBudget runs the exact check once the quote
 * exists. The capture happens later via tokenTrackingService.debitUsd (SELECT ... FOR UPDATE).
 */
export async function checkQueryBudget(
  principal: ProgrammaticPrincipal,
  priceUsdMicros: number | null = null
): Promise<BudgetCheckResult> {
  return checkBudget(principal, priceUsdMicros);
}

/**
 * Exact budget check for a priced ingest job (T1). Second stage of a two-stage gate: the
 * gateway pre-gate cannot know the price; this runs in the service once the quote exists, and a
 * denial becomes 402 with the quote in the problem body. The wallet must cover the whole job,
 * and the per-key period budget must have room for it.
 */
export async function checkIngestBudget(
  principal: ProgrammaticPrincipal,
  usdMicros: number
): Promise<BudgetCheckResult> {
  return checkBudget(principal, usdMicros);
}

async function checkBudget(principal: ProgrammaticPrincipal, priceUsdMicros: number | null): Promise<BudgetCheckResult> {
  const user = await User.findByPk(principal.ownerUserId, {
    attributes: ['id', 'balanceUsdMicros', 'subscriptionStatus']
  });

  if (!user) {
    return { allowed: false, reason: 'payment_required', detail: 'Key owner account not found.', requiredUsdMicros: priceUsdMicros, balanceUsdMicros: 0 };
  }

  const balance = user.balanceUsdMicros;
  if (user.subscriptionStatus === 'payment_required') {
    return { allowed: false, reason: 'payment_required', requiredUsdMicros: priceUsdMicros, balanceUsdMicros: balance };
  }

  if (balance <= 0 || (priceUsdMicros !== null && balance < priceUsdMicros)) {
    return { allowed: false, reason: 'wallet_exhausted', requiredUsdMicros: priceUsdMicros, balanceUsdMicros: balance };
  }

  if (principal.budgetUsdMicrosPeriod !== null) {
    const cap = principal.budgetUsdMicrosPeriod;
    const window = programmaticApiKeyService.getPeriodWindow('current');
    const consumed = await getPeriodConsumptionCached(principal.keyId, window);
    const over = priceUsdMicros === null ? consumed >= cap : consumed + priceUsdMicros > cap;
    if (over) {
      const left = microsToUsdCents(Math.max(0, cap - consumed), 'down');
      return {
        allowed: false,
        reason: 'key_budget_exhausted',
        detail: priceUsdMicros === null
          ? `This key's spend cap for the current period ($${microsToUsdCents(cap, 'down')}) is used up.`
          : `This costs $${microsToUsdCents(priceUsdMicros, 'up')}; this key has $${left} of its $${microsToUsdCents(cap, 'down')} spend cap left this period.`,
        requiredUsdMicros: priceUsdMicros,
        balanceUsdMicros: balance
      };
    }
  }

  return { allowed: true, requiredUsdMicros: priceUsdMicros, balanceUsdMicros: balance };
}

/**
 * The 402 for a denied budget check: "Insufficient balance" for the wallet (and the debt flag),
 * "Spend cap exceeded" only for a real per-key cap (Issue #34 D1).
 */
export function budgetDenialProblem(result: BudgetCheckResult, extensions?: Record<string, unknown>): ProblemError {
  if (result.reason === 'key_budget_exhausted') {
    return problems.spendCapExceeded(result.detail || 'This key\'s spend cap is used up.', extensions);
  }
  return problems.insufficientBalance({
    requiredUsdMicros: result.requiredUsdMicros ?? null,
    balanceUsdMicros: result.balanceUsdMicros ?? 0,
    paymentRequired: result.reason === 'payment_required'
  }, extensions);
}
