import { describe, it, expect, jest, beforeEach } from '@jest/globals';

// Mock the DB layer before importing the service
jest.mock('../../../../src/config/db', () => ({
  __esModule: true,
  default: { transaction: jest.fn() }
}));
jest.mock('../../../../src/db/models/ProgrammaticApiKey', () => ({
  __esModule: true,
  default: { findOne: jest.fn(), findAll: jest.fn(), create: jest.fn(), update: jest.fn() }
}));
jest.mock('../../../../src/db/models/ApiKeyChannel', () => ({
  __esModule: true,
  default: { bulkCreate: jest.fn() }
}));
jest.mock('../../../../src/db/models/ProgrammaticApiKeyAudit', () => ({
  __esModule: true,
  default: { create: jest.fn() }
}));
jest.mock('../../../../src/db/models/TokenTransaction', () => ({
  __esModule: true,
  default: { sum: jest.fn(), count: jest.fn() }
}));
jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: { findAll: jest.fn() }
}));

import sequelize from '../../../../src/config/db';
import ProgrammaticApiKey from '../../../../src/db/models/ProgrammaticApiKey';
import ApiKeyChannel from '../../../../src/db/models/ApiKeyChannel';
import ProgrammaticApiKeyAudit from '../../../../src/db/models/ProgrammaticApiKeyAudit';
import Channel from '../../../../src/db/models/Channel';
import { programmaticApiKeyService } from '../../../../src/services/programmaticApiKey/programmaticApiKeyService';
import { AppError } from '../../../../src/api/middlewares/errorHandler';

const KEY_FORMAT = /^llm_live_[0-9a-f]{16}_[0-9a-f]{64}$/;

const makeKeyRow = (overrides: Record<string, unknown> = {}, channels: Array<{ id: string }> = []) => {
  const material = programmaticApiKeyService.generateKeyMaterial();
  return {
    id: 'db-key-uuid',
    userId: 'user-1',
    keyId: material.keyId,
    secretHash: material.secretHash,
    keyPrefix: material.keyPrefix,
    scopes: ['query', 'read'],
    allChannels: false,
    budgetUsdMicrosPeriod: null,
    rateLimitPerMinute: 60,
    isActive: true,
    expiresAt: null,
    get: (attr: string) => (attr === 'channels' ? channels : undefined),
    _plaintextKey: material.plaintextKey,
    ...overrides
  };
};

describe('ProgrammaticApiKeyService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('generateKeyMaterial', () => {
    it('generates keys in the llm_live_<key_id>_<secret> format', () => {
      const material = programmaticApiKeyService.generateKeyMaterial();
      expect(material.plaintextKey).toMatch(KEY_FORMAT);
      expect(material.plaintextKey).toBe(`llm_live_${material.keyId}_${material.plaintextKey.split('_')[3]}`);
    });

    it('stores only the SHA-256 hash of the secret, never the secret itself', () => {
      const material = programmaticApiKeyService.generateKeyMaterial();
      const secret = material.plaintextKey.split('_')[3];
      expect(material.secretHash).toBe(programmaticApiKeyService.hashSecret(secret));
      expect(material.secretHash).toHaveLength(64);
      expect(material.secretHash).not.toContain(secret);
    });

    it('generates unique keys', () => {
      const a = programmaticApiKeyService.generateKeyMaterial();
      const b = programmaticApiKeyService.generateKeyMaterial();
      expect(a.plaintextKey).not.toBe(b.plaintextKey);
      expect(a.keyId).not.toBe(b.keyId);
    });

    it('produces a masked display prefix that reveals at most 4 secret chars', () => {
      const material = programmaticApiKeyService.generateKeyMaterial();
      const secret = material.plaintextKey.split('_')[3];
      expect(material.keyPrefix).toBe(`llm_live_${material.keyId}_${secret.substring(0, 4)}...`);
    });
  });

  describe('parseKey', () => {
    it('parses a well-formed key into key_id and secret', () => {
      const material = programmaticApiKeyService.generateKeyMaterial();
      const parsed = programmaticApiKeyService.parseKey(material.plaintextKey);
      expect(parsed).not.toBeNull();
      expect(parsed!.keyId).toBe(material.keyId);
    });

    it.each([
      ['empty string', ''],
      ['wrong prefix', 'rw_live_0123456789abcdef_' + 'a'.repeat(64)],
      ['short key_id', 'llm_live_0123_' + 'a'.repeat(64)],
      ['short secret', 'llm_live_0123456789abcdef_' + 'a'.repeat(10)],
      ['uppercase hex', 'llm_live_0123456789ABCDEF_' + 'A'.repeat(64)],
      ['garbage', 'not-a-key']
    ])('rejects malformed keys (%s)', (_label, key) => {
      expect(programmaticApiKeyService.parseKey(key)).toBeNull();
    });
  });

  describe('verifyKey (deterministic lookup)', () => {
    it('looks up by the indexed key_id — a single deterministic query, no scan', async () => {
      const row = makeKeyRow();
      (ProgrammaticApiKey.findOne as unknown as jest.Mock).mockReturnValue(Promise.resolve(row));

      await programmaticApiKeyService.verifyKey(row._plaintextKey as string);

      expect(ProgrammaticApiKey.findOne).toHaveBeenCalledTimes(1);
      const args = (ProgrammaticApiKey.findOne as unknown as jest.Mock).mock.calls[0][0] as { where: { keyId: string } };
      expect(args.where).toEqual({ keyId: row.keyId });
    });

    it('never hits the database for malformed keys', async () => {
      const result = await programmaticApiKeyService.verifyKey('garbage');
      expect(result.principal).toBeNull();
      expect(result.failure).toBe('malformed');
      expect(ProgrammaticApiKey.findOne).not.toHaveBeenCalled();
    });

    it('returns the principal for a valid key', async () => {
      const row = makeKeyRow({}, [{ id: 'chan-1' }, { id: 'chan-2' }]);
      (ProgrammaticApiKey.findOne as unknown as jest.Mock).mockReturnValue(Promise.resolve(row));

      const result = await programmaticApiKeyService.verifyKey(row._plaintextKey as string);

      expect(result.principal).toEqual({
        keyId: 'db-key-uuid',
        publicKeyId: row.keyId,
        ownerUserId: 'user-1',
        scopes: ['query', 'read'],
        allChannels: false,
        allowedChannelIds: ['chan-1', 'chan-2'],
        rateLimitPerMinute: 60,
        budgetUsdMicrosPeriod: null
      });
    });

    it('rejects a correct key_id with a wrong secret', async () => {
      const row = makeKeyRow();
      (ProgrammaticApiKey.findOne as unknown as jest.Mock).mockReturnValue(Promise.resolve(row));

      const tampered = `llm_live_${row.keyId}_${'f'.repeat(64)}`;
      const result = await programmaticApiKeyService.verifyKey(tampered);

      expect(result.principal).toBeNull();
      expect(result.failure).toBe('bad_secret');
    });

    it('rejects unknown key_ids', async () => {
      (ProgrammaticApiKey.findOne as unknown as jest.Mock).mockReturnValue(Promise.resolve(null));
      const material = programmaticApiKeyService.generateKeyMaterial();
      const result = await programmaticApiKeyService.verifyKey(material.plaintextKey);
      expect(result.failure).toBe('not_found');
    });

    it('rejects revoked keys', async () => {
      const row = makeKeyRow({ isActive: false });
      (ProgrammaticApiKey.findOne as unknown as jest.Mock).mockReturnValue(Promise.resolve(row));
      const result = await programmaticApiKeyService.verifyKey(row._plaintextKey as string);
      expect(result.failure).toBe('revoked');
    });

    it('rejects expired keys', async () => {
      const row = makeKeyRow({ expiresAt: new Date(Date.now() - 1000) });
      (ProgrammaticApiKey.findOne as unknown as jest.Mock).mockReturnValue(Promise.resolve(row));
      const result = await programmaticApiKeyService.verifyKey(row._plaintextKey as string);
      expect(result.failure).toBe('expired');
    });
  });

  describe('createKey', () => {
    const mockTransaction = () => {
      const tx = { commit: jest.fn(), rollback: jest.fn() };
      (sequelize.transaction as unknown as jest.Mock).mockReturnValue(Promise.resolve(tx));
      return tx;
    };

    it('rejects invalid scopes', async () => {
      await expect(programmaticApiKeyService.createKey({
        userId: 'user-1',
        scopes: ['admin' as never],
        allChannels: true
      })).rejects.toThrow(AppError);
    });

    it('rejects when neither channelIds nor allChannels is provided', async () => {
      await expect(programmaticApiKeyService.createKey({
        userId: 'user-1',
        scopes: ['read']
      })).rejects.toThrow('Provide channelIds or set allChannels to true');
    });

    it('rejects channels the user does not own (least-privilege, B4)', async () => {
      (Channel.findAll as unknown as jest.Mock).mockReturnValue(Promise.resolve([{ id: 'chan-1' }]));

      await expect(programmaticApiKeyService.createKey({
        userId: 'user-1',
        scopes: ['read'],
        channelIds: ['chan-1', 'chan-foreign']
      })).rejects.toThrow(/chan-foreign/);
    });

    it('persists the hash (not the plaintext), links channels, and audits issuance', async () => {
      mockTransaction();
      (Channel.findAll as unknown as jest.Mock).mockReturnValue(Promise.resolve([{ id: 'chan-1' }]));
      (ProgrammaticApiKey.create as unknown as jest.Mock).mockImplementation((data: unknown) =>
        Promise.resolve({ id: 'new-key-id', ...(data as Record<string, unknown>) }));

      const result = await programmaticApiKeyService.createKey({
        userId: 'user-1',
        scopes: ['query', 'read'],
        channelIds: ['chan-1']
      });

      expect(result.plaintextKey).toMatch(KEY_FORMAT);

      const createArgs = (ProgrammaticApiKey.create as unknown as jest.Mock).mock.calls[0][0] as Record<string, string>;
      const secret = result.plaintextKey.split('_')[3];
      expect(createArgs.secretHash).toBe(programmaticApiKeyService.hashSecret(secret));
      expect(JSON.stringify(createArgs)).not.toContain(secret);

      expect(ApiKeyChannel.bulkCreate).toHaveBeenCalledWith(
        [{ apiKeyId: 'new-key-id', channelId: 'chan-1' }],
        expect.anything()
      );
      expect(ProgrammaticApiKeyAudit.create).toHaveBeenCalledWith(
        expect.objectContaining({ apiKeyId: 'new-key-id', action: 'issue' }),
        expect.anything()
      );
    });

    // T1-P4: the dashboard's Developer API keys rely on this contract. A future tightening of
    // VALID_SCOPES or of allChannels handling must fail here, not silently in the UI.
    it('accepts a developer key: write scope + allChannels + empty channelIds', async () => {
      mockTransaction();
      (ProgrammaticApiKey.create as unknown as jest.Mock).mockImplementation((data: unknown) =>
        Promise.resolve({ id: 'dev-key-id', ...(data as Record<string, unknown>) }));

      const result = await programmaticApiKeyService.createKey({
        userId: 'user-1',
        name: 'pipeline',
        scopes: ['query', 'read', 'write'],
        allChannels: true,
        channelIds: [],
        rateLimitPerMinute: 60
      });

      expect(result.plaintextKey).toMatch(KEY_FORMAT);
      expect(result.apiKey).toMatchObject({ scopes: ['query', 'read', 'write'], allChannels: true });
      expect(Channel.findAll).not.toHaveBeenCalled(); // no ownership lookup for all-channels keys
      expect(ApiKeyChannel.bulkCreate).not.toHaveBeenCalled(); // no allowlist rows
      expect(ProgrammaticApiKeyAudit.create).toHaveBeenCalledWith(
        expect.objectContaining({ apiKeyId: 'dev-key-id', action: 'issue' }),
        expect.anything()
      );
    });
  });

  describe('getPeriodWindow', () => {
    it('returns the current UTC calendar month', () => {
      const window = programmaticApiKeyService.getPeriodWindow('current', new Date('2026-07-03T12:00:00Z'));
      expect(window.start.toISOString()).toBe('2026-07-01T00:00:00.000Z');
      expect(window.end.toISOString()).toBe('2026-08-01T00:00:00.000Z');
    });

    it('returns the previous UTC calendar month', () => {
      const window = programmaticApiKeyService.getPeriodWindow('previous', new Date('2026-07-03T12:00:00Z'));
      expect(window.start.toISOString()).toBe('2026-06-01T00:00:00.000Z');
      expect(window.end.toISOString()).toBe('2026-07-01T00:00:00.000Z');
    });
  });
});
