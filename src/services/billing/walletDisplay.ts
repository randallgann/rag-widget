import { microsToUsdCents, microsToUsdString } from '../pricing/pricingService';

/**
 * How the dashboard shows money (Issue #34 D1): dollars only. A balance is floored to the cent
 * (the dashboard never shows more than the user has), a price is rounded up, and every figure
 * also carries its exact value.
 */

/** The wallet for the dashboard's JSON. */
export function walletView(balanceUsdMicros: number, subscriptionStatus: string) {
  return {
    balanceUsdMicros,
    balanceUsd: microsToUsdCents(balanceUsdMicros, 'down'),
    balanceUsdExact: microsToUsdString(balanceUsdMicros),
    subscriptionStatus
  };
}

/** A ledger amount as signed exact dollars: 20000 -> "0.02", -20000 -> "-0.02". */
export function signedUsd(micros: number): string {
  return micros < 0 ? `-${microsToUsdString(-micros)}` : microsToUsdString(micros);
}

/**
 * The dashboard 402 body when the balance cannot cover a chat answer: "Insufficient balance",
 * "This costs $X.XX; your balance is $Y.YY.", with exact price_usd / balance_usd.
 */
export function insufficientBalanceBody(feeUsdMicros: number, balanceUsdMicros: number, paymentRequired = false) {
  const balance = `$${microsToUsdCents(balanceUsdMicros, 'down')}`;
  return {
    status: 'error',
    code: 'INSUFFICIENT_BALANCE',
    title: 'Insufficient balance',
    message: paymentRequired
      ? `Your account needs a top-up before it can be charged; your balance is ${balance}.`
      : `This costs $${microsToUsdCents(feeUsdMicros, 'up')}; your balance is ${balance}.`,
    data: {
      price_usd: microsToUsdString(feeUsdMicros),
      balance_usd: microsToUsdString(balanceUsdMicros)
    }
  };
}
