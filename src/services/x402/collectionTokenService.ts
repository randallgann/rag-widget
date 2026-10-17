import crypto from 'crypto';
import { Transaction } from 'sequelize';
import CollectionToken from '../../db/models/CollectionToken';
import Channel from '../../db/models/Channel';
import { logger } from '../../config/logger';

/**
 * Collection tokens (T3): `ct_` + 32 random bytes base64url (43 chars). A token grants
 * read on exactly one collection (status, the collection, its sources, transcripts) and
 * never query or write. Only sha256(token) as hex is stored; the plaintext is returned
 * once, by mint, and never logged.
 */

export const COLLECTION_TOKEN_PREFIX = 'ct_';
const TOKEN_FORMAT = /^ct_[A-Za-z0-9_-]{43}$/;

export function hashCollectionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function looksLikeCollectionToken(value: string): boolean {
  return TOKEN_FORMAT.test(value);
}

export interface MintedCollectionToken {
  /** The plaintext token: hand it to the caller once, never store or log it. */
  token: string;
  id: string;
}

export interface VerifiedCollectionToken {
  id: string;
  collectionId: string;
}

class CollectionTokenService {
  async mint(collectionId: string, transaction?: Transaction): Promise<MintedCollectionToken> {
    const token = `${COLLECTION_TOKEN_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
    const row = await CollectionToken.create(
      { collectionId, tokenHash: hashCollectionToken(token) },
      { transaction }
    );
    logger.info(`Minted collection token ${row.id} for collection ${collectionId}`);
    return { token, id: row.id };
  }

  /**
   * The token's collection, or null when the token is malformed, unknown or revoked. A
   * successful read touches the token's last_used_at and the collection's
   * last_accessed_at (the x402 retention clock, ruling R4); a failure to record either
   * never fails the read.
   */
  async verify(token: string): Promise<VerifiedCollectionToken | null> {
    if (typeof token !== 'string' || !looksLikeCollectionToken(token)) {
      return null;
    }
    const row = await CollectionToken.findOne({
      where: { tokenHash: hashCollectionToken(token), revokedAt: null },
      attributes: ['id', 'collectionId'],
    });
    if (!row) {
      return null;
    }
    const now = new Date();
    try {
      await Promise.all([
        CollectionToken.update({ lastUsedAt: now }, { where: { id: row.id } }),
        // silent: a read is not an edit, so the channel's updated_at stays put.
        Channel.update({ lastAccessedAt: now }, { where: { id: row.collectionId }, silent: true }),
      ]);
    } catch (error: unknown) {
      logger.warn(`Could not record use of collection token ${row.id}: ${error instanceof Error ? error.message : error}`);
    }
    return { id: row.id, collectionId: row.collectionId };
  }

  /** Revoke one token. False when it does not exist or was already revoked. */
  async revoke(id: string): Promise<boolean> {
    const [affected] = await CollectionToken.update(
      { revokedAt: new Date() },
      { where: { id, revokedAt: null } }
    );
    if (affected > 0) {
      logger.info(`Revoked collection token ${id}`);
    }
    return affected > 0;
  }
}

export const collectionTokenService = new CollectionTokenService();
