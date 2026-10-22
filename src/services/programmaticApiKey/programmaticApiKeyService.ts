import crypto from 'crypto';
import { Op } from 'sequelize';
import sequelize from '../../config/db';
import ProgrammaticApiKey, { ProgrammaticApiKeyScope } from '../../db/models/ProgrammaticApiKey';
import ApiKeyChannel from '../../db/models/ApiKeyChannel';
import ProgrammaticApiKeyAudit, { ProgrammaticApiKeyAuditAction } from '../../db/models/ProgrammaticApiKeyAudit';
import TokenTransaction from '../../db/models/TokenTransaction';
import Channel from '../../db/models/Channel';
import { AppError } from '../../api/middlewares/errorHandler';
import { logger } from '../../config/logger';
import { ProgrammaticPrincipal, PeriodWindow } from '../../types/programmaticApi';
import { microsToUsdString } from '../pricing/pricingService';

const KEY_PREFIX = 'llm_live';
const KEY_ID_BYTES = 8; // 16 hex chars
const SECRET_BYTES = 32; // 64 hex chars

// llm_live_<key_id:16 hex>_<secret:64 hex>
const KEY_PATTERN = /^llm_live_([0-9a-f]{16})_([0-9a-f]{64})$/;

export const VALID_SCOPES: ProgrammaticApiKeyScope[] = ['query', 'read', 'write'];

export interface GeneratedKeyMaterial {
  /** Full plaintext key — shown to the user exactly once */
  plaintextKey: string;
  /** Public lookup identifier (stored, indexed) */
  keyId: string;
  /** SHA-256 hex digest of the secret (stored; plaintext secret is discarded) */
  secretHash: string;
  /** Masked display form, e.g. llm_live_ab12cd34ef56ab78_1a2b... */
  keyPrefix: string;
}

export interface CreateKeyParams {
  userId: string;
  name?: string;
  scopes: ProgrammaticApiKeyScope[];
  allChannels?: boolean;
  channelIds?: string[];
  budgetUsdMicrosPeriod?: number | null;
  rateLimitPerMinute?: number;
  expiresAt?: Date | null;
  ip?: string;
}

export interface CreateKeyResult {
  apiKey: ProgrammaticApiKey;
  channelIds: string[];
  /** Full key — the only time it is ever available */
  plaintextKey: string;
}

export type KeyVerificationFailure = 'malformed' | 'not_found' | 'bad_secret' | 'revoked' | 'expired';

export interface KeyVerificationResult {
  principal: ProgrammaticPrincipal | null;
  failure?: KeyVerificationFailure;
}

export class ProgrammaticApiKeyService {
  /**
   * Generate key material: llm_live_<key_id>_<secret>.
   * The secret is high-entropy (256 bits), so a single SHA-256 (not bcrypt)
   * is sufficient and keeps verification cheap and deterministic.
   */
  generateKeyMaterial(): GeneratedKeyMaterial {
    const keyId = crypto.randomBytes(KEY_ID_BYTES).toString('hex');
    const secret = crypto.randomBytes(SECRET_BYTES).toString('hex');
    const plaintextKey = `${KEY_PREFIX}_${keyId}_${secret}`;
    return {
      plaintextKey,
      keyId,
      secretHash: this.hashSecret(secret),
      keyPrefix: `${KEY_PREFIX}_${keyId}_${secret.substring(0, 4)}...`
    };
  }

  hashSecret(secret: string): string {
    return crypto.createHash('sha256').update(secret).digest('hex');
  }

  /**
   * Parse a full key into its public key_id and secret halves.
   * Returns null when the key does not match the expected shape.
   */
  parseKey(fullKey: string): { keyId: string; secret: string } | null {
    const match = KEY_PATTERN.exec(fullKey);
    if (!match) {
      return null;
    }
    return { keyId: match[1], secret: match[2] };
  }

  /**
   * Create a new programmatic key for a user. Validates that every allowlisted
   * channel is owned by the user (least-privilege, B4) and audits the issuance.
   */
  async createKey(params: CreateKeyParams): Promise<CreateKeyResult> {
    const {
      userId,
      name = 'default',
      scopes,
      allChannels = false,
      channelIds = [],
      budgetUsdMicrosPeriod = null,
      rateLimitPerMinute = 60,
      expiresAt = null,
      ip
    } = params;

    if (!Array.isArray(scopes) || scopes.length === 0) {
      throw new AppError('At least one scope is required', 400);
    }
    const invalidScopes = scopes.filter(s => !VALID_SCOPES.includes(s));
    if (invalidScopes.length > 0) {
      throw new AppError(`Invalid scopes: ${invalidScopes.join(', ')}. Valid scopes: ${VALID_SCOPES.join(', ')}`, 400);
    }
    if (!allChannels && channelIds.length === 0) {
      throw new AppError('Provide channelIds or set allChannels to true', 400);
    }
    if (budgetUsdMicrosPeriod !== null && (!Number.isSafeInteger(budgetUsdMicrosPeriod) || budgetUsdMicrosPeriod <= 0)) {
      throw new AppError('budgetUsd must be a positive dollar amount', 400);
    }
    if (!Number.isInteger(rateLimitPerMinute) || rateLimitPerMinute <= 0) {
      throw new AppError('rateLimitPerMinute must be a positive integer', 400);
    }

    // Ownership check: every allowlisted channel must belong to the key owner
    let ownedChannelIds: string[] = [];
    if (!allChannels) {
      const uniqueChannelIds = [...new Set(channelIds)];
      const owned = await Channel.findAll({
        where: { id: { [Op.in]: uniqueChannelIds }, userId },
        attributes: ['id']
      });
      if (owned.length !== uniqueChannelIds.length) {
        const ownedSet = new Set(owned.map(c => c.id));
        const missing = uniqueChannelIds.filter(id => !ownedSet.has(id));
        throw new AppError(`Channels not found or not owned by you: ${missing.join(', ')}`, 403);
      }
      ownedChannelIds = uniqueChannelIds;
    }

    const material = this.generateKeyMaterial();

    const transaction = await sequelize.transaction();
    try {
      const apiKey = await ProgrammaticApiKey.create({
        userId,
        name,
        keyId: material.keyId,
        secretHash: material.secretHash,
        keyPrefix: material.keyPrefix,
        scopes,
        allChannels,
        budgetUsdMicrosPeriod,
        rateLimitPerMinute,
        expiresAt
      }, { transaction });

      if (ownedChannelIds.length > 0) {
        await ApiKeyChannel.bulkCreate(
          ownedChannelIds.map(channelId => ({ apiKeyId: apiKey.id, channelId })),
          { transaction }
        );
      }

      await ProgrammaticApiKeyAudit.create({
        apiKeyId: apiKey.id,
        action: 'issue',
        ip: ip || null
      }, { transaction });

      await transaction.commit();

      logger.info(`Issued programmatic API key ${apiKey.keyPrefix} (${apiKey.id}) for user ${userId}`);

      return { apiKey, channelIds: ownedChannelIds, plaintextKey: material.plaintextKey };
    } catch (error: any) {
      await transaction.rollback();
      logger.error('Error creating programmatic API key:', error);
      throw error;
    }
  }

  /**
   * List a user's keys, masked — the secret hash is never exposed.
   */
  async listKeys(userId: string): Promise<Array<Record<string, unknown>>> {
    const keys = await ProgrammaticApiKey.findAll({
      where: { userId },
      include: [{ model: Channel, as: 'channels', attributes: ['id', 'name'], through: { attributes: [] } }],
      order: [['createdAt', 'DESC']]
    });

    return keys.map(key => this.toSafeDto(key));
  }

  /**
   * Revoke a key (idempotent: revoking an already-revoked key succeeds).
   */
  async revokeKey(userId: string, id: string, ip?: string): Promise<ProgrammaticApiKey> {
    const apiKey = await ProgrammaticApiKey.findOne({ where: { id, userId } });
    if (!apiKey) {
      throw new AppError('API key not found', 404);
    }

    if (apiKey.isActive) {
      await apiKey.update({ isActive: false });
      await ProgrammaticApiKeyAudit.create({
        apiKeyId: apiKey.id,
        action: 'revoke',
        ip: ip || null
      });
      logger.info(`Revoked programmatic API key ${apiKey.keyPrefix} (${apiKey.id}) for user ${userId}`);
    }

    return apiKey;
  }

  /**
   * Verify a presented key: deterministic lookup by the indexed key_id, then a
   * constant-time hash comparison — never an O(n) scan over hashed keys (B4).
   */
  async verifyKey(fullKey: string): Promise<KeyVerificationResult> {
    const parsed = this.parseKey(fullKey);
    if (!parsed) {
      return { principal: null, failure: 'malformed' };
    }

    const apiKey = await ProgrammaticApiKey.findOne({
      where: { keyId: parsed.keyId },
      include: [{ model: Channel, as: 'channels', attributes: ['id'], through: { attributes: [] } }]
    });

    if (!apiKey) {
      return { principal: null, failure: 'not_found' };
    }

    const presented = Buffer.from(this.hashSecret(parsed.secret), 'hex');
    const stored = Buffer.from(apiKey.secretHash, 'hex');
    if (presented.length !== stored.length || !crypto.timingSafeEqual(presented, stored)) {
      return { principal: null, failure: 'bad_secret' };
    }

    if (!apiKey.isActive) {
      return { principal: null, failure: 'revoked' };
    }

    if (apiKey.expiresAt && apiKey.expiresAt.getTime() <= Date.now()) {
      return { principal: null, failure: 'expired' };
    }

    const channels = (apiKey.get('channels') as Array<{ id: string }> | undefined) || [];

    return {
      principal: {
        keyId: apiKey.id,
        publicKeyId: apiKey.keyId,
        ownerUserId: apiKey.userId,
        scopes: apiKey.scopes,
        allChannels: apiKey.allChannels,
        allowedChannelIds: channels.map(c => c.id),
        rateLimitPerMinute: apiKey.rateLimitPerMinute,
        budgetUsdMicrosPeriod: apiKey.budgetUsdMicrosPeriod
      }
    };
  }

  /**
   * Record key usage: bump last_used_at and append a 'use' audit row.
   * Fire-and-forget safe — failures are logged, never thrown.
   */
  async recordUsage(apiKeyId: string, ip?: string): Promise<void> {
    try {
      await ProgrammaticApiKey.update(
        { lastUsedAt: new Date() },
        { where: { id: apiKeyId } }
      );
      await ProgrammaticApiKeyAudit.create({
        apiKeyId,
        action: 'use',
        ip: ip || null
      });
    } catch (error: any) {
      logger.warn(`Failed to record usage for API key ${apiKeyId}: ${error.message}`);
    }
  }

  async audit(apiKeyId: string, action: ProgrammaticApiKeyAuditAction, ip?: string): Promise<void> {
    try {
      await ProgrammaticApiKeyAudit.create({ apiKeyId, action, ip: ip || null });
    } catch (error: any) {
      logger.warn(`Failed to audit ${action} for API key ${apiKeyId}: ${error.message}`);
    }
  }

  /**
   * Billing window for per-key budgets (calendar month, UTC).
   */
  getPeriodWindow(period: 'current' | 'previous' = 'current', now: Date = new Date()): PeriodWindow {
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth();
    if (period === 'previous') {
      return {
        start: new Date(Date.UTC(year, month - 1, 1)),
        end: new Date(Date.UTC(year, month, 1))
      };
    }
    return {
      start: new Date(Date.UTC(year, month, 1)),
      end: new Date(Date.UTC(year, month + 1, 1))
    };
  }

  /**
   * Native tokens a key spent within a window (per-key attribution, B5) — the
   * authoritative figure behind the per-key period budget and the Redis counter seed.
   *
   * Spend = query consumption + Transcription API ingest debits (T1), net of ingest
   * refunds (a failed video's refund carries the job's apiKeyId and ingestJobId, so the
   * key gets that budget back). Debits store negative amounts, refunds positive; the net
   * is floored at zero. Other refunds/adjustments are not key spend. Query COUNTS stay
   * consumption-only (getPeriodQueryCount).
   */
  async getPeriodConsumption(apiKeyId: string, window: PeriodWindow): Promise<number> {
    // USD micros (Issue #34): debits are negative amount_usd_micros, ingest refunds positive.
    const net = await TokenTransaction.sum('amountUsdMicros', {
      where: {
        apiKeyId,
        createdAt: { [Op.gte]: window.start, [Op.lt]: window.end },
        [Op.or]: [
          { transactionType: { [Op.in]: ['consumption', 'ingest'] } },
          { transactionType: 'refund', ingestJobId: { [Op.ne]: null } }
        ]
      }
    });
    return Math.max(0, -(Number(net) || 0));
  }

  /**
   * Count of query transactions attributed to a key within a window.
   */
  async getPeriodQueryCount(apiKeyId: string, window: PeriodWindow): Promise<number> {
    return TokenTransaction.count({
      where: {
        apiKeyId,
        transactionType: 'consumption',
        createdAt: { [Op.gte]: window.start, [Op.lt]: window.end }
      }
    });
  }

  private toSafeDto(key: ProgrammaticApiKey): Record<string, unknown> {
    const channels = (key.get('channels') as Array<{ id: string; name: string }> | undefined) || [];
    return {
      id: key.id,
      name: key.name,
      keyPrefix: key.keyPrefix,
      scopes: key.scopes,
      allChannels: key.allChannels,
      channels: channels.map(c => ({ id: c.id, name: c.name })),
      budgetUsd: key.budgetUsdMicrosPeriod === null ? null : microsToUsdString(key.budgetUsdMicrosPeriod),
      rateLimitPerMinute: key.rateLimitPerMinute,
      isActive: key.isActive,
      expiresAt: key.expiresAt,
      lastUsedAt: key.lastUsedAt,
      createdAt: key.createdAt
    };
  }
}

export const programmaticApiKeyService = new ProgrammaticApiKeyService();
