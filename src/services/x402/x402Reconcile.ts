import sequelize from '../../config/db';
import { X402_NETWORKS } from '../../config/x402';
import X402Payment from '../../db/models/X402Payment';
import { tokenTrackingService } from '../billing/tokenTrackingService';
import { microsToUsdString } from '../pricing/pricingService';
import { x402Ledger } from './x402Ledger';

/**
 * Reconciliation of an x402 payment whose outcome we do not know (T3-P3, rulings R8, R16),
 * for src/scripts/x402-reconcile-credit.ts. Two kinds of row qualify:
 *
 *   unknown          settle was attempted and its outcome not confirmed (the payer got 502,
 *                    or a 500 "do not pay again" when the credit failed after settle, R17)
 *   verified, stale  the nonce was claimed before settle and the process never finished (a
 *                    crash mid-settle); stale = past the authorization window + skew, so no
 *                    live request can still be working on it
 *
 * The chain decides, through the USDC contract's EIP-3009 `authorizationState(payer, nonce)`:
 *   used    -> the nonce is spent, but not necessarily on THIS payment (the payer chooses the
 *              nonce and could have signed another authorization with it). With --tx, the same
 *              receipt must carry, from the USDC contract, AuthorizationUsed(payer, nonce) AND
 *              Transfer(payer -> pay_to, amount_atomic) (ruling 19c); --apply then moves the row
 *              -> settled -> credited and credits the payer's shadow wallet once, in one
 *              transaction. Never a job. Without that binding: never credited ("nonce used
 *              elsewhere"; a stale verified row becomes unknown).
 *   unused  -> if the authorization window has passed it can never settle: --apply marks
 *              the row failed (nothing moved, nothing credited). Inside the window: refused.
 *
 * Dry run by default. Refuses, writing nothing: any other status, a fresh verified row, a
 * still-open window, an RPC failure, a used authorization without a matching --tx, a hash
 * different from one the facilitator reported, an unusable amount.
 */

const TX_HASH = /^0x[0-9a-fA-F]{64}$/;
const NONCE = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
/** Clock skew allowed around the authorization window. */
export const RECONCILE_SKEW_SECONDS = 120;

export interface ChainReader {
  /** EIP-3009 authorizationState(authorizer, nonce): true once the authorization was used. */
  authorizationUsed(network: string, asset: string, authorizer: string, nonce: string): Promise<boolean>;
  /**
   * Whether a successful transaction's receipt carries, both from the asset (USDC) contract,
   * AuthorizationUsed(authorizer, nonce) AND Transfer(from = authorizer, to = payTo, value =
   * amountAtomic) (ruling 19c): the nonce was spent on THIS payment, not on another
   * authorization the payer signed with the same nonce. False when payTo or the amount is not
   * given (nothing to bind to).
   */
  transactionUsedAuthorization(
    network: string, asset: string, txHash: string, authorizer: string, nonce: string,
    payTo?: string, amountAtomic?: string
  ): Promise<boolean>;
}

export interface ReconcileInput {
  paymentId: string;
  /** Required to credit a used authorization; ignored when it is unused. */
  txHash?: string;
  apply: boolean;
  now?: Date;
}

export interface ReconcileResult {
  ok: boolean;
  applied: boolean;
  outcome?: 'credit' | 'fail' | 'unbound';
  lines: string[];
}

const AUTHORIZATION_STATE_ABI = [{
  type: 'function', name: 'authorizationState', stateMutability: 'view',
  inputs: [{ name: 'authorizer', type: 'address' }, { name: 'nonce', type: 'bytes32' }],
  outputs: [{ name: '', type: 'bool' }],
}] as const;

/** The chain reader over viem and the network's public RPC (X402_RPC_URL overrides it). */
export function viemChainReader(rpcUrl?: string): ChainReader {
  const client = async (network: string) => {
    const info = X402_NETWORKS[network];
    if (!info) throw new Error(`unsupported network ${network}`);
    const { createPublicClient, http } = await import('viem');
    return createPublicClient({ transport: http(rpcUrl || process.env.X402_RPC_URL || info.defaultRpcUrl, { timeout: 15_000 }) });
  };
  return {
    async authorizationUsed(network, asset, authorizer, nonce) {
      return (await client(network)).readContract({
        address: asset as `0x${string}`, abi: AUTHORIZATION_STATE_ABI, functionName: 'authorizationState',
        args: [authorizer as `0x${string}`, nonce as `0x${string}`],
      });
    },
    async transactionUsedAuthorization(network, asset, txHash, authorizer, nonce, payTo, amountAtomic) {
      if (!payTo || !ADDRESS.test(payTo) || !amountAtomic || !/^\d{1,78}$/.test(amountAtomic)) return false;
      const { keccak256, toBytes, pad, toHex } = await import('viem');
      const receipt = await (await client(network)).getTransactionReceipt({ hash: txHash as `0x${string}` });
      if (receipt.status !== 'success') return false;
      const usdc = asset.toLowerCase();
      const word = (address: string) => pad(address.toLowerCase() as `0x${string}`, { size: 32 }).toLowerCase();
      const authorizationUsed = keccak256(toBytes('AuthorizationUsed(address,bytes32)'));
      const transfer = keccak256(toBytes('Transfer(address,address,uint256)'));
      const value = pad(toHex(BigInt(amountAtomic)), { size: 32 }).toLowerCase();
      const fromUsdc = receipt.logs.filter(log => log.address.toLowerCase() === usdc);
      const used = fromUsdc.some(log =>
        log.topics[0]?.toLowerCase() === authorizationUsed
        && log.topics[1]?.toLowerCase() === word(authorizer)
        && log.topics[2]?.toLowerCase() === nonce.toLowerCase());
      const paid = fromUsdc.some(log =>
        log.topics[0]?.toLowerCase() === transfer
        && log.topics[1]?.toLowerCase() === word(authorizer)
        && log.topics[2]?.toLowerCase() === word(payTo)
        && (log.data ?? '').toLowerCase() === value);
      return used && paid;
    },
  };
}

/** The end of the signed window in unix seconds: validBefore when recorded, else claim + maxTimeoutSeconds. */
function windowEnd(row: X402Payment): number {
  const raw = (row.rawRequirements ?? {}) as { maxTimeoutSeconds?: unknown; authorization_window?: { valid_before?: unknown } | null };
  const claimed = Math.floor(new Date(row.createdAt).getTime() / 1000);
  const maxTimeout = typeof raw.maxTimeoutSeconds === 'number' ? raw.maxTimeoutSeconds : 120;
  const fallback = claimed + maxTimeout;
  const signed = Number(raw.authorization_window?.valid_before);
  return Number.isFinite(signed) && signed > 0 ? Math.max(signed, fallback) : fallback;
}

export async function reconcileCredit(input: ReconcileInput, chain: ChainReader = viemChainReader()): Promise<ReconcileResult> {
  const lines: string[] = [];
  const refuse = (why: string): ReconcileResult => ({ ok: false, applied: false, lines: [...lines, `REFUSED ${why}`] });
  if (input.txHash !== undefined && !TX_HASH.test(input.txHash)) return refuse('--tx must be 0x followed by 64 hex characters');

  const row = await X402Payment.findByPk(input.paymentId);
  if (!row) return refuse(`no x402 payment ${input.paymentId}`);
  const now = Math.floor((input.now ?? new Date()).getTime() / 1000);
  const end = windowEnd(row);
  lines.push(
    `payment ${row.id}: status ${row.status}, network ${row.network}, payer ${row.payerAddress}, pay_to ${row.payTo}`,
    `amount_atomic ${row.amountAtomic}, nonce ${row.nonce}, recorded tx ${row.txHash ?? '(none)'}, window ends ${new Date(end * 1000).toISOString()}`
  );
  if (row.status !== 'unknown' && row.status !== 'verified') {
    return refuse(`status is ${row.status}; only an unknown or a stale verified payment is reconciled`);
  }
  const from = row.status;
  const windowPassed = now > end + RECONCILE_SKEW_SECONDS;
  if (from === 'verified' && !windowPassed) {
    return refuse('the payment is verified and its authorization window is still open: a request may still be settling it');
  }
  if (!ADDRESS.test(row.payerAddress) || !NONCE.test(row.nonce)) return refuse('the recorded payer or nonce is malformed');
  const micros = Number(row.amountAtomic);
  if (!Number.isSafeInteger(micros) || micros <= 0) return refuse('the recorded amount is not a positive whole number of atomic units');

  let used: boolean;
  try {
    used = await chain.authorizationUsed(row.network, row.asset, row.payerAddress, row.nonce);
  } catch {
    return refuse('could not read authorizationState on chain; nothing written');
  }
  lines.push(`chain: authorization ${used ? 'USED (money moved)' : 'unused'}`);

  if (used) {
    if (!input.txHash) return refuse('the authorization is used: pass --tx with the transaction that used it (basescan: AuthorizationUsed for this nonce)');
    if (row.txHash && row.txHash.toLowerCase() !== input.txHash.toLowerCase()) {
      return refuse('--tx differs from the transaction the facilitator reported for this payment');
    }
    let matches: boolean;
    try {
      matches = await chain.transactionUsedAuthorization(
        row.network, row.asset, input.txHash, row.payerAddress, row.nonce, row.payTo, String(row.amountAtomic)
      );
    } catch {
      return refuse('could not read the transaction receipt; nothing written');
    }
    if (!matches) {
      // Ruling 19c: the nonce is used, but this receipt does not show it paying THIS payment
      // (AuthorizationUsed + Transfer(payer -> pay_to, amount) from USDC). Never credit; a
      // stale verified row becomes unknown with that reason (on --apply), an unknown row stays.
      const why = 'nonce used elsewhere: --tx does not carry AuthorizationUsed(payer, nonce) and Transfer(payer -> pay_to, amount) from USDC';
      if (input.apply && from === 'verified') {
        await x402Ledger.markUnknown(row.id, { error: 'nonce used elsewhere' });
        return { ok: false, applied: true, outcome: 'unbound', lines: [...lines, `REFUSED ${why}`, 'APPLIED: verified -> unknown ("nonce used elsewhere"); nothing credited.'] };
      }
      return { ...refuse(why), outcome: 'unbound' };
    }
    if (!input.apply) {
      return { ok: true, applied: false, outcome: 'credit', lines: [...lines, `DRY RUN: would mark settled and credit ${micros} USD micros to user ${row.payerUserId}. Nothing written; rerun with --apply.`] };
    }
    const txHash = input.txHash;
    const credit = await sequelize.transaction(async (t) => {
      if (!(await x402Ledger.markReconciledSettled(row.id, txHash, t, from))) {
        throw new Error(`the payment left the ${from} state while reconciling`);
      }
      const result = await tokenTrackingService.creditUsd(row.payerUserId, micros, `x402-reconcile:${row.id}`, row.id, t);
      if (!(await x402Ledger.markCredited(row.id, t, null, 'reconciled by hand'))) {
        throw new Error('the payment could not be marked credited');
      }
      return result;
    });
    return {
      ok: true, applied: true, outcome: 'credit',
      lines: [...lines, `APPLIED: ${from} -> settled -> credited; $${microsToUsdString(credit.usdMicros)} credited to user ${row.payerUserId}${credit.alreadyCredited ? ' (already credited before; nothing added)' : ''}.`],
    };
  }

  if (!windowPassed) {
    return refuse('the authorization is unused but its window is still open: it could still settle; retry after the window ends');
  }
  if (!input.apply) {
    return { ok: true, applied: false, outcome: 'fail', lines: [...lines, 'DRY RUN: unused and the window has passed: would mark failed (nothing moved, nothing credited). Rerun with --apply.'] };
  }
  if (!(await x402Ledger.markFailed(row.id, 'reconciled: authorization unused and expired', undefined, from))) {
    throw new Error(`the payment left the ${from} state while reconciling`);
  }
  return { ok: true, applied: true, outcome: 'fail', lines: [...lines, `APPLIED: ${from} -> failed; nothing was credited.`] };
}
