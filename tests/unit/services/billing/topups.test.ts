import { describe, it, expect } from '@jest/globals';
import { topupAmountForTier, TOPUP_TIERS, MICROS_PER_CENT } from '../../../../src/services/billing/topups';

/** Issue #34 P2: the server's tier table is the only source of a top-up amount. */
describe('topupAmountForTier', () => {
  it.each([
    [10, 1_000, 10_000_000],
    [25, 2_500, 25_000_000],
    [100, 10_000, 100_000_000],
  ])('$%p is %p cents and %p micros', (tier, cents, micros) => {
    expect(topupAmountForTier(tier)).toEqual({ tier, amountCents: cents, usdMicros: micros });
    expect(topupAmountForTier(String(tier))).toEqual({ tier, amountCents: cents, usdMicros: micros });
  });

  it.each([0, 1, 5, 11, 50, 99, 1000, -10, 10.5, '10.0', ' 10', '1e1', '', null, undefined, {}, [10], true, Number.NaN])(
    'refuses %p',
    (tier) => {
      expect(topupAmountForTier(tier)).toBeNull();
    }
  );

  it('offers exactly $10, $25 and $100; a cent is 10,000 micros', () => {
    expect(TOPUP_TIERS).toEqual([10, 25, 100]);
    expect(MICROS_PER_CENT).toBe(10_000);
  });
});
