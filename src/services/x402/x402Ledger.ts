import { Transaction } from 'sequelize';
import X402Payment, { X402PaymentStatus } from '../../db/models/X402Payment';

/**
 * x402_payments row helpers (T3). P2 writes them with tests; P3's settle path is the caller.
 *
 * Every transition is ONE conditional UPDATE ... WHERE status = <expected> and returns
 * whether it won, so two racing requests for the same payment cannot both advance it (the
 * T2 R8 discipline):
 *
 *   verified -> settled -> credited
 *   verified -> failed        (verify or settle refused; nothing moved)
 *   verified -> unknown       (settle outcome not confirmed, ruling R8)
 *   settled  -> credited      (the job failed after settle: money kept as wallet credit)
 *   unknown | stale verified -> settled (reconciliation: the chain shows the authorization used)
 *   unknown | stale verified -> failed  (reconciliation: unused and its window has passed)
 *
 * (network, nonce) is UNIQUE, so recordVerified for a nonce already on file throws the
 * unique violation; P3 looks the nonce up first (findByNonce) and answers the replay.
 */

export interface VerifiedPaymentInput {
  payerUserId: string;
  network: string;
  payerAddress: string;
  asset: string;
  /** Atomic units as a decimal string (USDC: USD micros). */
  amountAtomic: string;
  payTo: string;
  resource: string;
  quoteId: string | null;
  nonce: string;
  rawRequirements: Record<string, unknown>;
}

async function transition(
  id: string,
  from: X402PaymentStatus,
  patch: Partial<Pick<X402Payment, 'status' | 'txHash' | 'error' | 'settledAt' | 'ingestJobId'>>,
  transaction?: Transaction
): Promise<boolean> {
  const [affected] = await X402Payment.update(patch, { where: { id, status: from }, transaction });
  return affected === 1;
}

export const x402Ledger = {
  findByNonce(network: string, nonce: string, transaction?: Transaction): Promise<X402Payment | null> {
    return X402Payment.findOne({ where: { network, nonce: nonce.toLowerCase() }, transaction });
  },

  recordVerified(input: VerifiedPaymentInput, transaction?: Transaction): Promise<X402Payment> {
    return X402Payment.create({
      payerUserId: input.payerUserId,
      network: input.network,
      payerAddress: input.payerAddress.toLowerCase(),
      asset: input.asset,
      amountAtomic: input.amountAtomic,
      payTo: input.payTo,
      resource: input.resource,
      quoteId: input.quoteId,
      nonce: input.nonce.toLowerCase(),
      rawRequirements: input.rawRequirements,
      status: 'verified',
    }, { transaction });
  },

  markSettled(id: string, txHash: string, transaction?: Transaction): Promise<boolean> {
    return transition(id, 'verified', { status: 'settled', txHash, settledAt: new Date() }, transaction);
  },

  /** Nothing moved. From `verified` (refused, or a stale claim reconciled unused) or `unknown` (reconciled unused). */
  markFailed(id: string, error: string, transaction?: Transaction, from: 'verified' | 'unknown' = 'verified'): Promise<boolean> {
    return transition(id, from, { status: 'failed', error }, transaction);
  },

  /** The facilitator could not confirm the settle: keep the hash when one was returned (R8). */
  markUnknown(id: string, facts: { txHash?: string | null; error: string }, transaction?: Transaction): Promise<boolean> {
    return transition(id, 'verified', { status: 'unknown', txHash: facts.txHash ?? null, error: facts.error }, transaction);
  },

  /**
   * The money was kept as wallet credit and no job holds it: the job (or query) failed after
   * settle (P3), or a reconciled unknown payment was credited by hand.
   */
  markCredited(id: string, transaction?: Transaction, ingestJobId?: string | null, error?: string | null): Promise<boolean> {
    const patch: Partial<Pick<X402Payment, 'status' | 'ingestJobId' | 'error'>> = { status: 'credited' };
    if (ingestJobId) patch.ingestJobId = ingestJobId;
    if (error) patch.error = error;
    return transition(id, 'settled', patch, transaction);
  },

  /** A settled payment's job: x402_payments.ingest_job_id (the status stays settled). */
  linkJob(id: string, ingestJobId: string, transaction?: Transaction): Promise<boolean> {
    return transition(id, 'settled', { ingestJobId }, transaction);
  },

  /**
   * Reconciliation (R8/R16, src/scripts/x402-reconcile-credit.ts): an `unknown` payment, or a stale
   * `verified` one (a crash mid-settle), whose authorization the chain shows as used.
   * -> settled with the checked hash; the caller then credits the wallet and marks it
   * credited, in the same transaction.
   */
  markReconciledSettled(id: string, txHash: string, transaction?: Transaction, from: 'unknown' | 'verified' = 'unknown'): Promise<boolean> {
    return transition(id, from, { status: 'settled', txHash, settledAt: new Date() }, transaction);
  },
};
