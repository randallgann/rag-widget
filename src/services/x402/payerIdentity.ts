import User from '../../db/models/User';
import { logger } from '../../config/logger';

/**
 * Shadow users for x402 payers (T3). A wallet that pays through the x402 rail has no
 * signup, so the app creates one users row per (network, address) the first time it pays:
 *
 *   auth0_id  x402|<network>:<address>      the natural key (never a real Auth0 subject)
 *   email     x402+<chainId>.<address>@x402.invalid
 *             users.email is UNIQUE, so it carries the chain as the auth0_id does: the
 *             same wallet on Sepolia and on Base mainnet is two payers, not a collision.
 *             .invalid (RFC 2606) can never receive mail.
 *   user_kind 'x402_payer'
 *   trial     0 — the column default is 10000 (real users keep their trial); a payer
 *             has none, so it is passed explicitly.
 *
 * The address is lower-cased before use, so a checksummed and a lower-case spelling of
 * one wallet resolve to the same user. Pure DB: no chain or facilitator call.
 */

const NETWORK = /^eip155:(\d{1,12})$/;
const ADDRESS = /^0x[0-9a-f]{40}$/;

export class InvalidPayerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidPayerError';
  }
}

export interface PayerKey {
  network: string;
  chainId: string;
  address: string;
}

/** Validates and normalizes (network, address); throws InvalidPayerError. */
export function payerKey(network: string, address: string): PayerKey {
  const networkMatch = typeof network === 'string' ? NETWORK.exec(network) : null;
  if (!networkMatch) {
    throw new InvalidPayerError(`Unsupported network '${network}': expected eip155:<chainId>`);
  }
  const normalized = typeof address === 'string' ? address.trim().toLowerCase() : '';
  if (!ADDRESS.test(normalized)) {
    throw new InvalidPayerError('Payer address must be 0x followed by 40 hex characters');
  }
  return { network, chainId: networkMatch[1], address: normalized };
}

export function payerAuth0Id(key: PayerKey): string {
  return `x402|${key.network}:${key.address}`;
}

export function payerEmail(key: PayerKey): string {
  return `x402+${key.chainId}.${key.address}@x402.invalid`;
}

/** Find or create the payer's shadow user. Idempotent per (network, address). */
export async function ensurePayerUser(network: string, address: string): Promise<User> {
  const key = payerKey(network, address);
  const short = `${key.address.slice(0, 6)}…${key.address.slice(-4)}`;
  const [user, created] = await User.findOrCreate({
    where: { auth0Id: payerAuth0Id(key) },
    defaults: {
      auth0Id: payerAuth0Id(key),
      email: payerEmail(key),
      name: `x402 ${short}`,
      role: 'user',
      isActive: true,
      userKind: 'x402_payer',
      trialTokensRemaining: 0,
    },
  });
  if (created) {
    logger.info(`x402: created payer user ${user.id} for ${key.network} ${short}`);
  } else if (user.userKind !== 'x402_payer') {
    // Only this function writes x402| auth0 ids, so this means hand-edited data.
    throw new InvalidPayerError(`User ${user.id} holds an x402 identity but is not an x402 payer`);
  }
  return user;
}
