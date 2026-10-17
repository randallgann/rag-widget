import sequelize from '../../config/db';
import X402Payment from '../../db/models/X402Payment';
import { tokenTrackingService } from '../billing/tokenTrackingService';
import { x402Ledger } from './x402Ledger';

/**
 * Reconciliation of an `unknown` x402 payment (T3-P3, ruling R8), for
 * scripts/x402-reconcile-credit.ts. The settle outcome was not confirmed, so the payer got a
 * 502 and nothing was created. Once the operator has found the transaction on chain (basescan:
 * the tx, or the nonce's AuthorizationUsed on the USDC contract), --apply moves the row
 * unknown -> settled -> credited and credits the payer's shadow wallet once, in one
 * transaction. It never creates a job: whether to re-run the request is the payer's call, with
 * the credit.
 *
 * Dry run by default. Refuses: a missing row, any status but `unknown`, a malformed hash, a
 * hash different from one the facilitator already reported, an unusable amount.
 */

const TX_HASH = /^0x[0-9a-fA-F]{64}$/;

export interface ReconcileInput {
  paymentId: string;
  txHash: string;
  apply: boolean;
}

export interface ReconcileResult {
  ok: boolean;
  applied: boolean;
  lines: string[];
}

export async function reconcileCredit(input: ReconcileInput): Promise<ReconcileResult> {
  const lines: string[] = [];
  const refuse = (why: string): ReconcileResult => ({ ok: false, applied: false, lines: [...lines, `REFUSED ${why}`] });
  if (!TX_HASH.test(input.txHash)) return refuse('--tx must be 0x followed by 64 hex characters');

  const row = await X402Payment.findByPk(input.paymentId);
  if (!row) return refuse(`no x402 payment ${input.paymentId}`);
  lines.push(
    `payment ${row.id}: status ${row.status}, network ${row.network}, payer ${row.payerAddress}, pay_to ${row.payTo}`,
    `amount_atomic ${row.amountAtomic}, nonce ${row.nonce}, recorded tx ${row.txHash ?? '(none)'}, resource ${row.resource}`
  );
  if (row.status !== 'unknown') return refuse(`status is ${row.status}; only an unknown payment is reconciled`);
  if (row.txHash && row.txHash.toLowerCase() !== input.txHash.toLowerCase()) {
    return refuse('--tx differs from the transaction the facilitator reported for this payment');
  }
  const micros = Number(row.amountAtomic);
  if (!Number.isSafeInteger(micros) || micros <= 0) return refuse('the recorded amount is not a positive whole number of atomic units');

  if (!input.apply) {
    return { ok: true, applied: false, lines: [...lines, `DRY RUN: would credit ${micros} USD micros to user ${row.payerUserId}. Nothing written; verify the transaction on chain, then rerun with --apply.`] };
  }

  const credit = await sequelize.transaction(async (t) => {
    if (!(await x402Ledger.markReconciledSettled(row.id, input.txHash, t))) {
      throw new Error('the payment left the unknown state while reconciling');
    }
    const result = await tokenTrackingService.creditUsd(row.payerUserId, micros, `x402-reconcile:${row.id}`, row.id, t);
    if (!(await x402Ledger.markCredited(row.id, t, null, 'reconciled by hand'))) {
      throw new Error('the payment could not be marked credited');
    }
    return result;
  });
  return {
    ok: true,
    applied: true,
    lines: [...lines, `APPLIED: unknown -> settled -> credited; ${credit.tokens} tokens credited to user ${row.payerUserId}${credit.alreadyCredited ? ' (already credited before; nothing added)' : ''}.`],
  };
}
