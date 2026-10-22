import { ProgrammaticPrincipal } from '../../types/programmaticApi';

/**
 * The principal a collection token (ct_...) authenticates as (T3). Kept apart from the
 * token service so the auth edge and the controllers can ask "is this a token principal,
 * and for which collection" without loading the models; principalFromCollectionToken
 * loads them lazily, only when a token is actually presented.
 */

/** keyId / publicKeyId of a collection-token principal: a sentinel, never a key row (R1). */
export const COLLECTION_TOKEN_KEY_ID = 'ct';

function collectionTokenRateLimit(): number {
  const value = Number(process.env.V1_COLLECTION_TOKEN_RATE_LIMIT_PER_MINUTE);
  return Number.isInteger(value) && value > 0 ? value : 60;
}

/**
 * Read-only, allowlisted to exactly its collection, owned by the collection's owner so
 * the existing ownership checks (authorizeChannelAccess, getJob) pass for that collection
 * and nothing else. No key row, no budget. Null when the token is unknown or revoked, or
 * its row is no longer a collection.
 */
export async function principalFromCollectionToken(token: string): Promise<ProgrammaticPrincipal | null> {
  const { collectionTokenService } = await import('./collectionTokenService');
  const verified = await collectionTokenService.verify(token);
  if (!verified) {
    return null;
  }
  const { default: Channel } = await import('../../db/models/Channel');
  const collection = await Channel.findOne({
    where: { id: verified.collectionId },
    attributes: ['id', 'userId', 'kind'],
  });
  if (!collection || collection.kind !== 'collection') {
    return null;
  }
  return {
    authMode: 'x402',
    keyId: COLLECTION_TOKEN_KEY_ID,
    publicKeyId: COLLECTION_TOKEN_KEY_ID,
    ownerUserId: collection.userId,
    scopes: ['read'],
    allChannels: false,
    allowedChannelIds: [collection.id],
    rateLimitPerMinute: collectionTokenRateLimit(),
    budgetUsdMicrosPeriod: null,
  };
}

export function isCollectionTokenPrincipal(principal: ProgrammaticPrincipal): boolean {
  return principal.authMode === 'x402' && principal.keyId === COLLECTION_TOKEN_KEY_ID;
}

/** The one collection a collection-token principal may read; null for any other principal. */
export function tokenCollectionId(principal: ProgrammaticPrincipal): string | null {
  return isCollectionTokenPrincipal(principal) ? principal.allowedChannelIds[0] ?? null : null;
}
