import crypto from 'crypto';
import { describe, it, expect, jest, beforeEach } from '@jest/globals';

const mockTokenCreate = jest.fn();
const mockTokenFindOne = jest.fn();
const mockTokenUpdate = jest.fn();
const mockChannelUpdate = jest.fn();
jest.mock('../../../../src/db/models/CollectionToken', () => ({
  __esModule: true,
  default: {
    create: (...a: unknown[]) => mockTokenCreate(...a),
    findOne: (...a: unknown[]) => mockTokenFindOne(...a),
    update: (...a: unknown[]) => mockTokenUpdate(...a),
  },
}));
jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: { update: (...a: unknown[]) => mockChannelUpdate(...a) },
}));
const mockLogger = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
jest.mock('../../../../src/config/logger', () => ({ __esModule: true, logger: mockLogger }));

import {
  collectionTokenService, hashCollectionToken, looksLikeCollectionToken,
} from '../../../../src/services/x402/collectionTokenService';

type Row = Record<string, unknown>;
const sha256 = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

beforeEach(() => {
  jest.clearAllMocks();
  mockTokenCreate.mockImplementation(async (row: unknown) => ({ id: 'tok-1', ...(row as Row) }));
  mockTokenUpdate.mockImplementation(async () => [1]);
  mockChannelUpdate.mockImplementation(async () => [1]);
});

describe('collectionTokenService.mint', () => {
  it('returns ct_ + 43 base64url chars and stores only the sha256 hex of it', async () => {
    const tx = { id: 'tx' };
    const minted = await collectionTokenService.mint('col-1', tx as never);

    expect(minted.token).toMatch(/^ct_[A-Za-z0-9_-]{43}$/);
    expect(minted.id).toBe('tok-1');
    const [row, opts] = mockTokenCreate.mock.calls[0] as [Row, Row];
    expect(row).toEqual({ collectionId: 'col-1', tokenHash: sha256(minted.token) });
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(minted.token);
    expect(opts).toEqual({ transaction: tx });
  });

  it('never logs the plaintext', async () => {
    const minted = await collectionTokenService.mint('col-1');
    const logged = JSON.stringify(Object.values(mockLogger).flatMap(fn => (fn as jest.Mock).mock.calls));
    expect(logged).not.toContain(minted.token);
  });

  it('mints a different token every time', async () => {
    const a = await collectionTokenService.mint('col-1');
    const b = await collectionTokenService.mint('col-1');
    expect(a.token).not.toBe(b.token);
  });
});

describe('collectionTokenService.verify', () => {
  const TOKEN = `ct_${'A'.repeat(43)}`;

  it('finds a live token by hash, then touches last_used_at and the collection last_accessed_at', async () => {
    mockTokenFindOne.mockImplementation(async () => ({ id: 'tok-1', collectionId: 'col-1' }));

    expect(await collectionTokenService.verify(TOKEN)).toEqual({ id: 'tok-1', collectionId: 'col-1' });

    const [query] = mockTokenFindOne.mock.calls[0] as [{ where: Row }];
    expect(query.where).toEqual({ tokenHash: hashCollectionToken(TOKEN), revokedAt: null });
    const [tokenPatch, tokenWhere] = mockTokenUpdate.mock.calls[0] as [Row, Row];
    expect(tokenPatch.lastUsedAt).toBeInstanceOf(Date);
    expect(tokenWhere).toEqual({ where: { id: 'tok-1' } });
    // T3-P3: through touchAccess (throttled, payer-owned only; see collectionAccess.test.ts)
    const [channelPatch, channelOpts] = mockChannelUpdate.mock.calls[0] as [Row, { where: Row; silent: boolean }];
    expect(channelPatch.lastAccessedAt).toBeInstanceOf(Date);
    expect(channelOpts.where.id).toBe('col-1');
    expect(channelOpts.where.userId).toBeDefined();
    expect(channelOpts.silent).toBe(true);
  });

  it('null for an unknown or revoked token (the revoked_at IS NULL filter finds nothing), and touches nothing', async () => {
    mockTokenFindOne.mockImplementation(async () => null);
    expect(await collectionTokenService.verify(TOKEN)).toBeNull();
    expect(mockTokenUpdate).not.toHaveBeenCalled();
    expect(mockChannelUpdate).not.toHaveBeenCalled();
  });

  it.each([['ct_short'], [`ck_${'A'.repeat(43)}`], [`ct_${'A'.repeat(42)}!`], [''], [`ct_${'A'.repeat(44)}`]])(
    'null for a malformed token %p without a DB lookup',
    async (token) => {
      expect(await collectionTokenService.verify(token)).toBeNull();
      expect(mockTokenFindOne).not.toHaveBeenCalled();
    }
  );

  it('still verifies when recording the use fails', async () => {
    mockTokenFindOne.mockImplementation(async () => ({ id: 'tok-1', collectionId: 'col-1' }));
    mockChannelUpdate.mockImplementation(async () => { throw new Error('db hiccup'); });
    expect(await collectionTokenService.verify(TOKEN)).toEqual({ id: 'tok-1', collectionId: 'col-1' });
    expect(mockLogger.warn).toHaveBeenCalled();
  });

  it('format helper accepts exactly what mint produces', async () => {
    const minted = await collectionTokenService.mint('col-1');
    expect(looksLikeCollectionToken(minted.token)).toBe(true);
  });
});

describe('collectionTokenService.revoke', () => {
  it('sets revoked_at only on a live token', async () => {
    expect(await collectionTokenService.revoke('tok-1')).toBe(true);
    const [patch, opts] = mockTokenUpdate.mock.calls[0] as [Row, Row];
    expect(patch.revokedAt).toBeInstanceOf(Date);
    expect(opts).toEqual({ where: { id: 'tok-1', revokedAt: null } });
  });

  it('false when the token is unknown or already revoked', async () => {
    mockTokenUpdate.mockImplementation(async () => [0]);
    expect(await collectionTokenService.revoke('tok-1')).toBe(false);
  });
});
