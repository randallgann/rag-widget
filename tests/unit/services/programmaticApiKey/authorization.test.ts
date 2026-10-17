import { describe, it, expect, jest, beforeEach } from '@jest/globals';

jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: { findOne: jest.fn() }
}));

import Channel from '../../../../src/db/models/Channel';
import { authorizeChannelAccess, authorizeCollectionAccess, requireScope } from '../../../../src/services/programmaticApiKey/authorization';
import { ProblemError } from '../../../../src/api/middlewares/problemDetails';
import { ProgrammaticPrincipal } from '../../../../src/types/programmaticApi';

const principal = (overrides: Partial<ProgrammaticPrincipal> = {}): ProgrammaticPrincipal => ({
  keyId: 'db-key-uuid',
  publicKeyId: '0123456789abcdef',
  ownerUserId: 'user-1',
  scopes: ['query', 'read'],
  allChannels: false,
  allowedChannelIds: ['chan-allowed'],
  rateLimitPerMinute: 60,
  tokenBudgetPeriod: null,
  ...overrides
});

const findOneMock = Channel.findOne as unknown as jest.Mock;

const expectProblem = async (promise: Promise<unknown>, status: number) => {
  try {
    await promise;
    throw new Error(`expected ProblemError ${status} but nothing was thrown`);
  } catch (error) {
    expect(error).toBeInstanceOf(ProblemError);
    expect((error as ProblemError).status).toBe(status);
  }
};

describe('authorizeChannelAccess', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('rejects with 403 when the key lacks the required action scope', async () => {
    await expectProblem(
      authorizeChannelAccess(principal({ scopes: ['read'] }), 'chan-allowed', 'query'),
      403
    );
    // Scope is checked before any DB access
    expect(findOneMock).not.toHaveBeenCalled();
  });

  it('rejects with 404 when the channel does not exist', async () => {
    findOneMock.mockReturnValue(Promise.resolve(null));
    await expectProblem(authorizeChannelAccess(principal(), 'chan-missing', 'read'), 404);
  });

  it("rejects with 404 (not 403) when the channel belongs to another user — no existence leak", async () => {
    findOneMock.mockReturnValue(Promise.resolve({ id: 'chan-foreign', userId: 'user-2' }));
    await expectProblem(authorizeChannelAccess(principal(), 'chan-foreign', 'read'), 404);
  });

  it('rejects with 404 for malformed channel ids instead of leaking a DB error', async () => {
    findOneMock.mockReturnValue(Promise.reject(new Error('invalid input syntax for type uuid')));
    await expectProblem(authorizeChannelAccess(principal(), 'not-a-uuid', 'read'), 404);
  });

  it('rejects with 403 when the owned channel is not in the key allowlist', async () => {
    findOneMock.mockReturnValue(Promise.resolve({ id: 'chan-owned-unlisted', userId: 'user-1' }));
    await expectProblem(authorizeChannelAccess(principal(), 'chan-owned-unlisted', 'read'), 403);
  });

  it('grants access to an owned, allowlisted channel', async () => {
    const channel = { id: 'chan-allowed', userId: 'user-1' };
    findOneMock.mockReturnValue(Promise.resolve(channel));
    await expect(authorizeChannelAccess(principal(), 'chan-allowed', 'read')).resolves.toBe(channel);
  });

  it('all_channels bypasses the allowlist but NOT ownership', async () => {
    const owned = { id: 'chan-any', userId: 'user-1' };
    findOneMock.mockReturnValue(Promise.resolve(owned));
    await expect(
      authorizeChannelAccess(principal({ allChannels: true, allowedChannelIds: [] }), 'chan-any', 'read')
    ).resolves.toBe(owned);

    findOneMock.mockReturnValue(Promise.resolve({ id: 'chan-foreign', userId: 'user-2' }));
    await expectProblem(
      authorizeChannelAccess(principal({ allChannels: true, allowedChannelIds: [] }), 'chan-foreign', 'read'),
      404
    );
  });

  it('enforces each action scope independently', async () => {
    const channel = { id: 'chan-allowed', userId: 'user-1' };
    findOneMock.mockReturnValue(Promise.resolve(channel));

    const queryOnly = principal({ scopes: ['query'] });
    await expect(authorizeChannelAccess(queryOnly, 'chan-allowed', 'query')).resolves.toBe(channel);
    await expectProblem(authorizeChannelAccess(queryOnly, 'chan-allowed', 'read'), 403);
    await expectProblem(authorizeChannelAccess(queryOnly, 'chan-allowed', 'write'), 403);
  });
});

describe('requireScope', () => {
  it('throws 403 for a missing scope and passes for a present one', () => {
    expect(() => requireScope(principal({ scopes: ['read'] }), 'read')).not.toThrow();
    try {
      requireScope(principal({ scopes: ['read'] }), 'query');
      throw new Error('expected ProblemError');
    } catch (error) {
      expect(error).toBeInstanceOf(ProblemError);
      expect((error as ProblemError).status).toBe(403);
    }
  });
});

describe('a collection-token principal through the unchanged gate (T3)', () => {
  const token = principal({
    authMode: 'x402', keyId: 'ct', publicKeyId: 'ct', scopes: ['read'], allChannels: false, allowedChannelIds: ['col-1'],
  });
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('reads its own collection', async () => {
    findOneMock.mockReturnValue(Promise.resolve({ id: 'col-1', userId: 'user-1', kind: 'collection' }));
    await expect(authorizeCollectionAccess(token, 'col-1', 'read')).resolves.toMatchObject({ id: 'col-1' });
  });

  it("403 for the same owner's other collection (allowlist), 404 for another owner's", async () => {
    findOneMock.mockReturnValue(Promise.resolve({ id: 'col-2', userId: 'user-1', kind: 'collection' }));
    await expectProblem(authorizeCollectionAccess(token, 'col-2', 'read'), 403);
    findOneMock.mockReturnValue(Promise.resolve({ id: 'col-9', userId: 'user-9', kind: 'collection' }));
    await expectProblem(authorizeCollectionAccess(token, 'col-9', 'read'), 404);
  });

  it('403 for query or write even on its own collection', async () => {
    findOneMock.mockReturnValue(Promise.resolve({ id: 'col-1', userId: 'user-1', kind: 'collection' }));
    await expectProblem(authorizeCollectionAccess(token, 'col-1', 'query'), 403);
    await expectProblem(authorizeCollectionAccess(token, 'col-1', 'write'), 403);
  });
});
