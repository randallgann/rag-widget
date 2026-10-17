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

  markFailed(id: string, error: string, transaction?: Transaction): Promise<boolean> {
    return transition(id, 'verified', { status: 'failed', error }, transaction);
  },

  /** The facilitator could not confirm the settle: keep the hash when one was returned (R8). */
  markUnknown(id: string, facts: { txHash?: string | null; error: string }, transaction?: Transaction): Promise<boolean> {
    return transition(id, 'verified', { status: 'unknown', txHash: facts.txHash ?? null, error: facts.error }, transaction);
  },

  /** The settled amount reached the payer's shadow wallet (creditUsd); links the job when one was created. */
  markCredited(id: string, transaction?: Transaction, ingestJobId?: string | null): Promise<boolean> {
    const patch: Partial<Pick<X402Payment, 'status' | 'ingestJobId'>> = { status: 'credited' };
    if (ingestJobId) patch.ingestJobId = ingestJobId;
    return transition(id, 'settled', patch, transaction);
  },
};
