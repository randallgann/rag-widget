import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';

/** T3-P3 (R4): the retention sweep selects only stale payer-owned collections and deletes them through channelService. */

const mockQuery = jest.fn<(...a: unknown[]) => Promise<unknown[]>>();
const mockDelete = jest.fn<(...a: unknown[]) => Promise<void>>();
jest.mock('../../../../src/config/db', () => ({ __esModule: true, default: { query: (...a: unknown[]) => mockQuery(...a) } }));
jest.mock('../../../../src/services/youtube/channelService', () => ({
  __esModule: true,
  ChannelService: jest.fn().mockImplementation(() => ({ deleteChannel: (...a: unknown[]) => mockDelete(...a) })),
}));
const mockLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.mock('../../../../src/config/logger', () => ({ __esModule: true, logger: mockLogger }));

import { x402RetentionSweep, STALE_PAYER_COLLECTIONS_SQL } from '../../../../src/services/x402/x402RetentionSweep';

const ENV = { ...process.env };
beforeEach(() => {
  jest.clearAllMocks();
  mockDelete.mockImplementation(async () => undefined);
});
afterEach(() => { process.env = { ...ENV }; x402RetentionSweep.stop(); });

describe('selection', () => {
  it('joins users and requires user_kind x402_payer (a keyed user\'s collection is never selected), kind collection, stale by last access or creation', () => {
    const sql = STALE_PAYER_COLLECTIONS_SQL.replace(/\s+/g, ' ');
    expect(sql).toContain('JOIN users u ON u.id = c.user_id');
    expect(sql).toContain("u.user_kind = 'x402_payer'");
    expect(sql).toContain("c.kind = 'collection'");
    expect(sql).toContain('COALESCE(c.last_accessed_at, c.created_at) < :cutoff');
    expect(sql).toContain('LIMIT :batch');
  });

  it('cutoff = now - X402_RETENTION_DAYS (30 default), batch X402_RETENTION_BATCH (50 default)', async () => {
    mockQuery.mockImplementation(async () => []);
    const now = new Date('2026-10-17T00:00:00.000Z');
    await x402RetentionSweep.runOnce(now);
    expect((mockQuery.mock.calls[0][1] as { replacements: Record<string, unknown> }).replacements)
      .toEqual({ cutoff: new Date('2026-09-17T00:00:00.000Z'), batch: 50 });

    process.env.X402_RETENTION_DAYS = '7';
    process.env.X402_RETENTION_BATCH = '5';
    await x402RetentionSweep.runOnce(now);
    expect((mockQuery.mock.calls[1][1] as { replacements: Record<string, unknown> }).replacements)
      .toEqual({ cutoff: new Date('2026-10-10T00:00:00.000Z'), batch: 5 });
  });
});

describe('deletion', () => {
  it('deletes each selected collection with its owner id; logs ids only; a failure does not stop the batch', async () => {
    mockQuery.mockImplementation(async () => [{ id: 'col-a', userId: 'payer-a' }, { id: 'col-b', userId: 'payer-b' }, { id: 'col-c', userId: 'payer-c' }]);
    mockDelete.mockImplementation(async (id: unknown) => { if (id === 'col-b') throw new Error('qdrant down'); });
    const counts = await x402RetentionSweep.runOnce();
    expect(mockDelete.mock.calls).toEqual([['col-a', 'payer-a'], ['col-b', 'payer-b'], ['col-c', 'payer-c']]);
    expect(counts).toEqual({ selected: 3, deleted: 2, failed: 1 });
    expect(mockLogger.info).toHaveBeenCalledWith('x402 retention sweep: deleted payer collection', { channelId: 'col-a', userId: 'payer-a' });
  });

  it('a database refusal logs the Postgres constraint name; a plain error logs none (RETENTION_FIX R3)', async () => {
    const { DatabaseError } = await import('sequelize');
    const pgError = Object.assign(
      new Error('new row for relation "chat_sessions" violates check constraint "chat_session_context_check"'),
      { code: '23514', constraint: 'chat_session_context_check' },
    );
    mockQuery.mockImplementation(async () => [{ id: 'col-a', userId: 'payer-a' }, { id: 'col-b', userId: 'payer-b' }]);
    mockDelete.mockImplementation(async (id: unknown) => {
      if (id === 'col-a') throw new DatabaseError(pgError as never);
      throw new Error('qdrant down');
    });
    expect(await x402RetentionSweep.runOnce()).toEqual({ selected: 2, deleted: 0, failed: 2 });
    expect(mockLogger.error).toHaveBeenNthCalledWith(1, 'x402 retention sweep: could not delete payer collection', {
      channelId: 'col-a',
      error: 'new row for relation "chat_sessions" violates check constraint "chat_session_context_check"',
      constraint: 'chat_session_context_check',
    });
    expect(mockLogger.error).toHaveBeenNthCalledWith(2, 'x402 retention sweep: could not delete payer collection', {
      channelId: 'col-b', error: 'qdrant down',
    });
  });

  it('nothing stale: no channel service is loaded', async () => {
    mockQuery.mockImplementation(async () => []);
    expect(await x402RetentionSweep.runOnce()).toEqual({ selected: 0, deleted: 0, failed: 0 });
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('a query failure is logged, not thrown', async () => {
    mockQuery.mockImplementation(async () => { throw new Error('db down'); });
    await expect(x402RetentionSweep.runOnce()).resolves.toEqual({ selected: 0, deleted: 0, failed: 0 });
    expect(mockLogger.error).toHaveBeenCalled();
  });
});

it('start() is a no-op under NODE_ENV=test', () => {
  const spy = jest.spyOn(global, 'setInterval');
  x402RetentionSweep.start();
  expect(spy).not.toHaveBeenCalled();
  spy.mockRestore();
});
