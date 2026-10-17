import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { Op } from 'sequelize';

/** T3-P3 (R4): touchAccess is one conditional UPDATE: throttled, payer-owned only, silent. */

const mockUpdate = jest.fn<(...a: unknown[]) => Promise<[number]>>();
const mockWarn = jest.fn();
jest.mock('../../../../src/db/models/Channel', () => ({ __esModule: true, default: { update: (...a: unknown[]) => mockUpdate(...a) } }));
jest.mock('../../../../src/config/logger', () => ({ __esModule: true, logger: { warn: (...a: unknown[]) => mockWarn(...a), info: jest.fn(), error: jest.fn() } }));

import { touchAccess, TOUCH_THROTTLE_MS } from '../../../../src/services/x402/collectionAccess';

beforeEach(() => {
  jest.clearAllMocks();
  mockUpdate.mockImplementation(async () => [1]);
});

describe('touchAccess', () => {
  it('sets last_accessed_at only when null or older than 5 minutes, only on a payer-owned collection, silently', async () => {
    const now = new Date('2026-10-17T20:00:00.000Z');
    expect(await touchAccess('col-1', now)).toBe(true);
    const [patch, opts] = mockUpdate.mock.calls[0] as [Record<string, unknown>, { where: Record<string | symbol, unknown>; silent: boolean }];
    expect(patch).toEqual({ lastAccessedAt: now });
    expect(opts.silent).toBe(true);
    expect(opts.where.id).toBe('col-1');
    const owner = opts.where.userId as Record<symbol, { val: string }>;
    expect(owner[Op.in].val).toBe(`(SELECT id FROM users WHERE user_kind = 'x402_payer')`);
    expect(opts.where[Op.or]).toEqual([
      { lastAccessedAt: null },
      { lastAccessedAt: { [Op.lt]: new Date(now.getTime() - TOUCH_THROTTLE_MS) } },
    ]);
    expect(TOUCH_THROTTLE_MS).toBe(5 * 60 * 1000);
  });

  it('false when the throttle (or ownership) matched nothing', async () => {
    mockUpdate.mockImplementation(async () => [0]);
    expect(await touchAccess('col-1')).toBe(false);
  });

  it('never throws: a failure is logged and the read goes on', async () => {
    mockUpdate.mockImplementation(async () => { throw new Error('db down'); });
    expect(await touchAccess('col-1')).toBe(false);
    expect(mockWarn).toHaveBeenCalled();
  });
});
