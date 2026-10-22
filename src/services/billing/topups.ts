/**
 * Top-ups (Issue #34 P2, D2): the only way to add money. Three fixed amounts, one-time Stripe
 * Checkout payments (card only), credited once per Checkout session. The SERVER maps the tier to
 * the amount; a client never sends an amount.
 */

export const TOPUP_TIERS = [10, 25, 100] as const;
export type TopupTier = typeof TOPUP_TIERS[number];

export interface TopupAmount {
  tier: TopupTier;
  /** Stripe unit_amount, in US cents. */
  amountCents: number;
  usdMicros: number;
}

/** Stripe amounts are in cents; the wallet is in micros (1 cent = 10,000 micros). */
export const MICROS_PER_CENT = 10_000;

export const TOPUP_PRODUCT_NAME = 'LLMExpert balance top-up';

/**
 * The amount for a tier, or null for anything that is not exactly 10, 25 or 100 (a number, or
 * its plain decimal string).
 */
export function topupAmountForTier(tier: unknown): TopupAmount | null {
  const n = typeof tier === 'number' ? tier : typeof tier === 'string' && /^\d+$/.test(tier) ? Number(tier) : NaN;
  const match = TOPUP_TIERS.find(t => t === n);
  if (match === undefined) return null;
  return { tier: match, amountCents: match * 100, usdMicros: match * 100 * MICROS_PER_CENT };
}
