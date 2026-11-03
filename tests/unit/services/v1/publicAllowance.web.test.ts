import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * #51: the web allowance (anonymous /talks searches) is its own tier: its own env limits
 * (10 per IP, 1,000 global by default), its own keys (v1:free:web:…), fail-closed like the API's,
 * and the page's "remaining" read never consumes.
 */

const store = new Map<string, number>();
let redisUp = true;
const mockEval = jest.fn(async (script: string, _n: number, k1: string, k2: string, l1: string, l2: string) => {
  const c = (store.get(k1) ?? 0) + 1;
  const g = (store.get(k2) ?? 0) + 1;
  if (c > Number(l1) || g > Number(l2)) return 0;
  store.set(k1, c);
  store.set(k2, g);
  return script ? 1 : 0;
});
jest.mock('../../../../src/config/redis', () => ({
  __esModule: true,
  getRedisClient: () => (redisUp ? { eval: (...a: unknown[]) => (mockEval as (...x: unknown[]) => unknown)(...a), mget: async (...keys: string[]) => keys.map(k => (store.has(k) ? String(store.get(k)) : null)) } : null),
}));
jest.mock('../../../../src/config/logger', () => ({ __esModule: true, logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

import {
  allowanceResetsAt, consumeFreeWeb, DEFAULT_WEB_ALLOWANCE, FREE_CONSUME_LUA, ipHash, remainingFree, utcDay, webAllowanceLimits,
} from '../../../../src/services/v1/publicAllowance';

const NOW = new Date('2026-11-03T15:00:00Z');
const day = utcDay(NOW);

beforeEach(() => {
  jest.clearAllMocks();
  store.clear();
  redisUp = true;
});

describe('web allowance limits', () => {
  it('defaults to 10 per IP and 1,000 a day, from their own env names', () => {
    expect(DEFAULT_WEB_ALLOWANCE).toEqual({ perIp: 10, global: 1000 });
    expect(webAllowanceLimits({})).toEqual({ perIp: 10, global: 1000 });
    expect(webAllowanceLimits({ PUBLIC_FREE_QUERIES_WEB_PER_IP_DAY: '25', PUBLIC_FREE_QUERIES_WEB_GLOBAL_DAY: '5000' })).toEqual({ perIp: 25, global: 5000 });
    // The API's own names do not change the web tier.
    expect(webAllowanceLimits({ PUBLIC_FREE_QUERIES_PER_IP_DAY: '1' })).toEqual({ perIp: 10, global: 1000 });
  });

  it('a malformed value turns the tier off (never more free searches than configured)', () => {
    expect(webAllowanceLimits({ PUBLIC_FREE_QUERIES_WEB_PER_IP_DAY: 'lots' }).perIp).toBe(0);
  });
});

describe('consumeFreeWeb', () => {
  it('increments the web keys with the shared Lua and returns them as the unit', async () => {
    const unit = await consumeFreeWeb('203.0.113.7', NOW, {});
    expect(unit).toEqual({ callerKey: `v1:free:web:ip:${ipHash('203.0.113.7')}:${day}`, globalKey: `v1:free:web:all:${day}` });
    expect(mockEval).toHaveBeenCalledWith(FREE_CONSUME_LUA, 2, unit!.callerKey, unit!.globalKey, '10', '1000', String(48 * 3600));
  });

  it('null past the limit, without an IP, with the tier off, or with Redis down', async () => {
    for (let i = 0; i < 2; i++) expect(await consumeFreeWeb('203.0.113.7', NOW, { PUBLIC_FREE_QUERIES_WEB_PER_IP_DAY: '2' })).not.toBeNull();
    expect(await consumeFreeWeb('203.0.113.7', NOW, { PUBLIC_FREE_QUERIES_WEB_PER_IP_DAY: '2' })).toBeNull();
    expect(await consumeFreeWeb(undefined, NOW, {})).toBeNull();
    expect(await consumeFreeWeb('203.0.113.8', NOW, { PUBLIC_FREE_QUERIES_WEB_PER_IP_DAY: '0' })).toBeNull();
    redisUp = false;
    expect(await consumeFreeWeb('203.0.113.9', NOW, {})).toBeNull();
  });

  it('an eval error is "none left", not free', async () => {
    mockEval.mockRejectedValueOnce(new Error('NOSCRIPT'));
    expect(await consumeFreeWeb('203.0.113.7', NOW, {})).toBeNull();
  });
});

describe('remainingFree (the page\'s read; never consumes)', () => {
  it('anonymous: the IP\'s web counter; 0 when the global web cap is reached', async () => {
    expect(await remainingFree({ kind: 'anon', ip: '203.0.113.7' }, NOW, {})).toEqual({ kind: 'anon', limit: 10, remaining: 10 });
    await consumeFreeWeb('203.0.113.7', NOW, {});
    expect(await remainingFree({ kind: 'anon', ip: '203.0.113.7' }, NOW, {})).toEqual({ kind: 'anon', limit: 10, remaining: 9 });
    store.set(`v1:free:web:all:${day}`, 1000);
    expect((await remainingFree({ kind: 'anon', ip: '198.51.100.1' }, NOW, {})).remaining).toBe(0);
    expect(mockEval).toHaveBeenCalledTimes(1);
  });

  it('signed in: the account counter against the API\'s per-user limit', async () => {
    store.set(`v1:free:u:user-1:${day}`, 5);
    expect(await remainingFree({ kind: 'account', userId: 'user-1' }, NOW, {})).toEqual({ kind: 'account', limit: 20, remaining: 15 });
  });

  it('Redis down or no IP: 0 left, matching consume', async () => {
    expect((await remainingFree({ kind: 'anon', ip: undefined }, NOW, {})).remaining).toBe(0);
    redisUp = false;
    expect((await remainingFree({ kind: 'anon', ip: '203.0.113.7' }, NOW, {})).remaining).toBe(0);
  });

  it('allowanceResetsAt is the next UTC midnight', () => {
    expect(allowanceResetsAt(NOW)).toBe('2026-11-04T00:00:00.000Z');
  });
});
