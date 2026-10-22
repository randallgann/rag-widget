import { describe, it, expect, jest, beforeEach } from '@jest/globals';

jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: { findOne: jest.fn() }
}));

import Channel from '../../../../src/db/models/Channel';
import { authorizeChannelAccess, authorizeCollectionAccess, authorizeCollectionQuery, requireScope } from '../../../../src/services/programmaticApiKey/authorization';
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
  budgetUsdMicrosPeriod: null,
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

describe('authorizeCollectionQuery (TC1 D2)', () => {
  const owner = principal({ ownerUserId: 'house', allowedChannelIds: ['col-pub', 'col-priv'] });
  const stranger = principal({ ownerUserId: 'user-9', allowedChannelIds: ['chan-9'] });
  const rows: Record<string, unknown> = {
    'col-pub': { id: 'col-pub', userId: 'house', kind: 'collection', visibility: 'public' },
    'col-priv': { id: 'col-priv', userId: 'house', kind: 'collection', visibility: 'private' },
    'chan-pub': { id: 'chan-pub', userId: 'house', kind: 'channel', visibility: 'public' },
  };
  beforeEach(() => {
    jest.clearAllMocks();
    findOneMock.mockImplementation((opts: unknown) => Promise.resolve(rows[(opts as { where: { id: string } }).where.id] ?? null));
  });

  it.each([
    ['owner', 'public', owner, 'col-pub', 200],
    ['owner', 'private', owner, 'col-priv', 200],
    ['non-owner', 'public', stranger, 'col-pub', 200],
    ['non-owner', 'private', stranger, 'col-priv', 404],
  ])('%s × %s → %s', async (_who, _vis, who, id, expected) => {
    const run = authorizeCollectionQuery(who as ProgrammaticPrincipal, id as string);
    if (expected === 200) {
      await expect(run).resolves.toMatchObject({ id });
    } else {
      await expectProblem(run, expected as number);
    }
  });

  it('a key without the query scope: 403 on a public collection, before any lookup', async () => {
    await expectProblem(authorizeCollectionQuery(principal({ ownerUserId: 'user-9', scopes: ['read', 'write'] }), 'col-pub'), 403);
    expect(findOneMock).not.toHaveBeenCalled();
  });

  it("an allowlisted key may query a public collection its allowlist does not name; on a private one the allowlist still applies", async () => {
    await expect(authorizeCollectionQuery(principal({ ownerUserId: 'user-9', allChannels: false, allowedChannelIds: [] }), 'col-pub'))
      .resolves.toMatchObject({ id: 'col-pub' });
    await expectProblem(authorizeCollectionQuery(principal({ ownerUserId: 'house', allChannels: false, allowedChannelIds: [] }), 'col-priv'), 403);
  });

  it('a ct_ collection token (read only) is refused: 403', async () => {
    const token = principal({ authMode: 'x402', keyId: 'ct', publicKeyId: 'ct', scopes: ['read'], allowedChannelIds: ['col-pub'] });
    await expectProblem(authorizeCollectionQuery(token, 'col-pub'), 403);
  });

  it('missing or malformed id → 404; a public kind=channel row → 404', async () => {
    await expectProblem(authorizeCollectionQuery(stranger, 'col-missing'), 404);
    findOneMock.mockImplementation(() => Promise.reject(new Error('invalid input syntax for type uuid')));
    await expectProblem(authorizeCollectionQuery(stranger, 'not-a-uuid'), 404);
    findOneMock.mockImplementation((opts: unknown) => Promise.resolve(rows[(opts as { where: { id: string } }).where.id] ?? null));
    await expectProblem(authorizeCollectionQuery(stranger, 'chan-pub'), 404);
  });

  it('regression: authorizeChannelAccess and authorizeCollectionAccess ignore visibility (every read, /v1/query, transcripts)', async () => {
    for (const action of ['query', 'read', 'write'] as const) {
      await expectProblem(authorizeChannelAccess(principal({ ownerUserId: 'user-9', scopes: ['query', 'read', 'write'] }), 'col-pub', action), 404);
      await expectProblem(authorizeCollectionAccess(principal({ ownerUserId: 'user-9', scopes: ['query', 'read', 'write'] }), 'col-pub', action), 404);
    }
  });
});
