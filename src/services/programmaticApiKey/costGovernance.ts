import User from '../../db/models/User';
import { programmaticApiKeyService } from './programmaticApiKeyService';
import { ProgrammaticPrincipal, PeriodWindow } from '../../types/programmaticApi';
import { getRedisClient } from '../../config/redis';
import { logger } from '../../config/logger';

/**
 * Cost governance for /v1 (B5): layered limits enforced in the native token
 * unit. USD is a derived view only, never the billing unit.
 *
 * Layer order: per-key period budget -> per-tenant wallet (tokenBalance +
 * trialTokensRemaining) -> the payment_required kill switch on the owner.
 *
 * Two-phase (authorize -> capture) with Redis (G1) as the fast pre-gate:
 * the key's period consumption is a Redis counter seeded from Postgres on
 * cold read and bumped after every capture; Postgres (TokenTransaction)
 * stays the source of truth. The counter carries a short TTL so it expires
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
}

// USD per 1,000 native tokens, for the derived-USD view (default tracks the
// Pro plan: $79 / 250k tokens)
const USD_PER_1K_TOKENS = parseFloat(process.env.V1_USD_PER_1K_TOKENS || '0.316');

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

export function tokensToUsd(tokens: number): number {
  return Math.round(tokens * USD_PER_1K_TOKENS) / 1000;
}

/**
 * Exact inverse of tokensToUsd for the Transcription API (T1): integer USD micros
 * -> whole native tokens, rounded UP so the wallet is never undercharged.
 * ingest_jobs.price_usd_micros is the source of truth; tokens are derived from it
 * at debit (and refund) time and never stored as the price. At the default
 * 0.316 USD / 1k tokens, $0.10 (100_000 micros) = 317 tokens.
 */
export function usdMicrosToTokens(usdMicros: number): number {
  if (usdMicros <= 0) {
    return 0;
  }
  const microsPerToken = USD_PER_1K_TOKENS * 1000;
  // The epsilon keeps an exact multiple (e.g. 316 micros) from rounding up on float noise.
  return Math.ceil(usdMicros / microsPerToken - 1e-9);
}

/**
 * Whole native tokens -> integer USD micros, rounded DOWN so a wallet is never overstated
 * (issue #25: wallet_usd on a quote). The counterpart of usdMicrosToTokens.
 */
export function tokensToUsdMicros(tokens: number): number {
  if (tokens <= 0) {
    return 0;
  }
  const microsPerToken = USD_PER_1K_TOKENS * 1000;
  // The epsilon keeps an exact product from rounding down on float noise.
  return Math.floor(tokens * microsPerToken + 1e-9);
}

/** Redis key for a key's period spend counter, e.g. v1:spend:<keyId>:202607 */
function spendCounterKey(keyId: string, window: PeriodWindow): string {
  const start = window.start;
  const periodKey = `${start.getUTCFullYear()}${String(start.getUTCMonth() + 1).padStart(2, '0')}`;
  return `v1:spend:${keyId}:${periodKey}`;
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
export async function recordSpendInRedis(keyId: string, tokensConsumed: number): Promise<void> {
  if (tokensConsumed <= 0) {
    return;
  }
  const redis = getRedisClient();
  if (!redis) {
    return;
  }
  const window = programmaticApiKeyService.getPeriodWindow('current');
  try {
    await redis.eval(INCR_IF_EXISTS_LUA, 1, spendCounterKey(keyId, window), String(tokensConsumed));
  } catch (error: any) {
    logger.warn(`v1 spend counter reconcile failed (Postgres remains truth; TTL will re-seed): ${error.message}`);
  }
}

/**
 * Pre-flight check before any LLM/pipeline spend (authorize half of
 * authorize->capture). A denial maps to HTTP 402. The actual capture happens
 * post-query as the flat query fee via tokenTrackingService.debitUsd (which
 * holds the SELECT ... FOR UPDATE row lock); an in-flight overshoot
 * completes and blocks the NEXT call here.
 */
export async function checkQueryBudget(principal: ProgrammaticPrincipal): Promise<BudgetCheckResult> {
  const user = await User.findByPk(principal.ownerUserId, {
    attributes: ['id', 'tokenBalance', 'trialTokensRemaining', 'subscriptionStatus']
  });

  if (!user) {
    return { allowed: false, reason: 'payment_required', detail: 'Key owner account not found.' };
  }

  if (user.subscriptionStatus === 'payment_required') {
    return {
      allowed: false,
      reason: 'payment_required',
      detail: 'Account is in payment_required state. Purchase tokens to continue.'
    };
  }

  if (user.tokenBalance + user.trialTokensRemaining <= 0) {
    return {
      allowed: false,
      reason: 'wallet_exhausted',
      detail: 'Token wallet is exhausted. Purchase tokens to continue.'
    };
  }

  if (principal.tokenBudgetPeriod !== null) {
    const window = programmaticApiKeyService.getPeriodWindow('current');
    const consumed = await getPeriodConsumptionCached(principal.keyId, window);
    if (consumed >= principal.tokenBudgetPeriod) {
      return {
        allowed: false,
        reason: 'key_budget_exhausted',
        detail: `This key's token budget for the current period (${principal.tokenBudgetPeriod} tokens) is exhausted.`
      };
    }
  }

  return { allowed: true };
}

/**
 * Exact budget check for a priced ingest job (T1). Second stage of a two-stage gate:
 * the gateway pre-gate (v1ForwardAuthController -> checkQueryBudget) cannot know
 * the price, so it only rejects accounts that are already blocked or empty; this
 * runs in the service once the quote exists, and a denial becomes 402 with the
 * quote in the problem body.
 *
 * Same layers as checkQueryBudget, but against the actual cost: the wallet must
 * cover the whole job, and the per-key period budget must have room for it.
 */
export async function checkIngestBudget(
  principal: ProgrammaticPrincipal,
  usdMicros: number
): Promise<BudgetCheckResult> {
  const tokens = usdMicrosToTokens(usdMicros);
  const user = await User.findByPk(principal.ownerUserId, {
    attributes: ['id', 'tokenBalance', 'trialTokensRemaining', 'subscriptionStatus']
  });

  if (!user) {
    return { allowed: false, reason: 'payment_required', detail: 'Key owner account not found.' };
  }

  if (user.subscriptionStatus === 'payment_required') {
    return {
      allowed: false,
      reason: 'payment_required',
      detail: 'Account is in payment_required state. Purchase tokens to continue.'
    };
  }

  const available = user.tokenBalance + user.trialTokensRemaining;
  if (available < tokens || available <= 0) {
    return {
      allowed: false,
      reason: 'wallet_exhausted',
      detail: `This job costs ${tokens} tokens but the wallet holds ${available}; ${tokens - available} more needed. Purchase tokens to continue.`
    };
  }

  if (principal.tokenBudgetPeriod !== null) {
    const window = programmaticApiKeyService.getPeriodWindow('current');
    const consumed = await getPeriodConsumptionCached(principal.keyId, window);
    if (consumed + tokens > principal.tokenBudgetPeriod) {
      return {
        allowed: false,
        reason: 'key_budget_exhausted',
        detail: `This job costs ${tokens} tokens; this key has ${Math.max(0, principal.tokenBudgetPeriod - consumed)} of its ${principal.tokenBudgetPeriod}-token period budget left.`
      };
    }
  }

  return { allowed: true };
}
