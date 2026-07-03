import User from '../../db/models/User';
import { programmaticApiKeyService } from './programmaticApiKeyService';
import { ProgrammaticPrincipal } from '../../types/programmaticApi';

/**
 * Cost governance for /v1 (B5): layered limits enforced in the native token
 * unit. USD is a derived view only, never the billing unit.
 *
 * Layer order: per-key period budget -> per-tenant wallet (tokenBalance +
 * trialTokensRemaining) -> the payment_required kill switch on the owner.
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

export function tokensToUsd(tokens: number): number {
  return Math.round(tokens * USD_PER_1K_TOKENS) / 1000;
}

/**
 * Pre-flight check before any LLM spend (authorize half of authorize->capture).
 * A denial maps to HTTP 402. The actual capture happens post-query via
 * tokenTrackingService.consumeTokensWithMultiplier, which is the source of
 * truth; an in-flight overshoot completes and blocks the NEXT call here.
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
    const consumed = await programmaticApiKeyService.getPeriodConsumption(principal.keyId, window);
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
