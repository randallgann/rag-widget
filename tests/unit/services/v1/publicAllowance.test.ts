import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * TC1 D4: the daily free allowance on public collections. The fake Redis below runs the two
 * scripts' semantics in JS (keyed on the exported script text); the Lua itself was checked
 * against a real redis:7 in a throwaway container (handoff evidence).
 */

jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

class FakeRedis {
  store = new Map<string, number>();
  ttl = new Map<string, number>();
  fail = false;
  calls: string[] = [];
  async mget(...keys: string[]) {
    this.calls.push('mget');
    if (this.fail) throw new Error('ECONNREFUSED');
    return keys.map(k => (this.store.has(k) ? String(this.store.get(k)) : null));
  }
  async eval(script: string, _n: number, k1: string, k2: string, ...args: string[]) {
    this.calls.push('eval');
    if (this.fail) throw new Error('ECONNREFUSED');
    if (script === FREE_CONSUME_LUA) {
      const c = (this.store.get(k1) ?? 0) + 1;
      this.store.set(k1, c);
      if (c === 1) this.ttl.set(k1, Number(args[2]));
      const g = (this.store.get(k2) ?? 0) + 1;
      this.store.set(k2, g);
      if (g === 1) this.ttl.set(k2, Number(args[2]));
      if (c > Number(args[0]) || g > Number(args[1])) {
        this.store.set(k1, c - 1);
        this.store.set(k2, g - 1);
        return 0;
      }
      return 1;
    }
    if (script === FREE_REFUND_LUA) {
      for (const k of [k1, k2]) {
        const v = this.store.get(k) ?? 0;
        if (v > 0) this.store.set(k, v - 1);
      }
      return 1;
    }
    throw new Error('unknown script');
  }
}

let redis: FakeRedis | null = new FakeRedis();
jest.mock('../../../../src/config/redis', () => ({ __esModule: true, getRedisClient: () => redis }));

const mockChannelFindOne = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/db/models/Channel', () => ({ __esModule: true, default: { findOne: (...a: unknown[]) => mockChannelFindOne(...a) } }));

import {
  allowanceLimits,
  consumeFree,
  COLLECTION_QUERY_PATH,
  FREE_CONSUME_LUA,
  FREE_COUNTER_TTL_SECONDS,
  FREE_REFUND_LUA,
  freePublicQueryAvailable,
  ipHash,
  peekFree,
  refundFree,
  utcDay,
} from '../../../../src/services/v1/publicAllowance';

const NOW = new Date('2026-10-21T12:00:00Z');
const user = (userId: string) => ({ kind: 'user' as const, userId });
const ip = (address: string) => ({ kind: 'ip' as const, ip: address });

async function consumeTimes(n: number, caller: Parameters<typeof consumeFree>[0], env: NodeJS.ProcessEnv = {}) {
  const granted: boolean[] = [];
  for (let i = 0; i < n; i++) granted.push((await consumeFree(caller, NOW, env)) !== null);
  return granted;
}

beforeEach(() => {
  jest.clearAllMocks();
  redis = new FakeRedis();
});

describe('limits', () => {
  it('default to 20 per user, 3 per IP, 500 global', () => {
    expect(allowanceLimits({})).toEqual({ perUser: 20, perIp: 3, global: 500 });
  });

  it('read the env, and a malformed value turns that tier off (never more free)', () => {
    expect(allowanceLimits({ PUBLIC_FREE_QUERIES_PER_USER_DAY: '5', PUBLIC_FREE_QUERIES_PER_IP_DAY: '0', PUBLIC_FREE_QUERIES_GLOBAL_DAY: ' 9 ' }))
      .toEqual({ perUser: 5, perIp: 0, global: 9 });
    expect(allowanceLimits({ PUBLIC_FREE_QUERIES_PER_USER_DAY: 'lots', PUBLIC_FREE_QUERIES_PER_IP_DAY: '-1', PUBLIC_FREE_QUERIES_GLOBAL_DAY: '2.5' }))
      .toEqual({ perUser: 0, perIp: 0, global: 0 });
  });
});

describe('consumeFree', () => {
  it('the 21st keyed call in a day is paid', async () => {
    const granted = await consumeTimes(21, user('u1'));
    expect(granted.filter(Boolean)).toHaveLength(20);
    expect(granted[20]).toBe(false);
  });

  it("the counter is per account: two keys of one user share it, another user has its own", async () => {
    await consumeTimes(20, user('u1'));
    expect(await consumeFree(user('u1'), NOW, {})).toBeNull();
    expect(await consumeFree(user('u2'), NOW, {})).not.toBeNull();
    expect(redis!.store.get('v1:free:u:u1:20261021')).toBe(20);
  });

  it('the IP limit is 3, and two IPs have separate counters', async () => {
    expect(await consumeTimes(4, ip('203.0.113.7'))).toEqual([true, true, true, false]);
    expect(await consumeFree(ip('203.0.113.8'), NOW, {})).not.toBeNull();
    expect(redis!.store.get(`v1:free:ip:${ipHash('203.0.113.7')}:20261021`)).toBe(3);
  });

  it('the global cap stops both kinds', async () => {
    const env = { PUBLIC_FREE_QUERIES_GLOBAL_DAY: '2' };
    expect(await consumeFree(user('u1'), NOW, env)).not.toBeNull();
    expect(await consumeFree(ip('203.0.113.7'), NOW, env)).not.toBeNull();
    expect(await consumeFree(user('u2'), NOW, env)).toBeNull();
    expect(await consumeFree(ip('203.0.113.9'), NOW, env)).toBeNull();
  });

  it('when either side is over, both counters roll back', async () => {
    await consumeTimes(3, ip('203.0.113.7'));
    expect(redis!.store.get('v1:free:all:20261021')).toBe(3);
    expect(await consumeFree(ip('203.0.113.7'), NOW, {})).toBeNull();
    expect(redis!.store.get('v1:free:all:20261021')).toBe(3); // the refused call left the global count alone
    redis!.store.set('v1:free:all:20261021', 500);
    expect(await consumeFree(user('u1'), NOW, {})).toBeNull();
    expect(redis!.store.get('v1:free:u:u1:20261021')).toBe(0); // and the caller's
  });

  it('counters live 48 h', async () => {
    await consumeFree(user('u1'), NOW, {});
    expect(redis!.ttl.get('v1:free:u:u1:20261021')).toBe(FREE_COUNTER_TTL_SECONDS);
    expect(FREE_COUNTER_TTL_SECONDS).toBe(172_800);
  });

  it('a limit of 0 disables its tier without asking Redis', async () => {
    expect(await consumeFree(user('u1'), NOW, { PUBLIC_FREE_QUERIES_PER_USER_DAY: '0' })).toBeNull();
    expect(await consumeFree(ip('203.0.113.7'), NOW, { PUBLIC_FREE_QUERIES_PER_IP_DAY: '0' })).toBeNull();
    expect(await consumeFree(user('u1'), NOW, { PUBLIC_FREE_QUERIES_GLOBAL_DAY: '0' })).toBeNull();
    expect(redis!.calls).toEqual([]);
    // the other tier still works
    expect(await consumeFree(ip('203.0.113.7'), NOW, { PUBLIC_FREE_QUERIES_PER_USER_DAY: '0' })).not.toBeNull();
  });

  it('Redis down means paid: no client, or a failing call', async () => {
    redis = null;
    expect(await consumeFree(user('u1'), NOW, {})).toBeNull();
    redis = new FakeRedis();
    redis.fail = true;
    expect(await consumeFree(user('u1'), NOW, {})).toBeNull();
    expect(await peekFree(user('u1'), NOW, {})).toBe(false);
  });

  it('a keyless caller without an IP gets nothing free', async () => {
    expect(await consumeFree(ip(undefined as unknown as string), NOW, {})).toBeNull();
    expect(await consumeFree(user(''), NOW, {})).toBeNull();
  });

  it('the day key rolls at UTC midnight', async () => {
    expect(utcDay(new Date('2026-10-21T23:59:59.999Z'))).toBe('20261021');
    expect(utcDay(new Date('2026-10-22T00:00:00.000Z'))).toBe('20261022');
    for (let i = 0; i < 3; i++) await consumeFree(ip('203.0.113.7'), new Date('2026-10-21T23:59:59Z'), {});
    expect(await consumeFree(ip('203.0.113.7'), new Date('2026-10-21T23:59:59Z'), {})).toBeNull();
    expect(await consumeFree(ip('203.0.113.7'), new Date('2026-10-22T00:00:00Z'), {})).toEqual({
      callerKey: `v1:free:ip:${ipHash('203.0.113.7')}:20261022`, globalKey: 'v1:free:all:20261022',
    });
  });
});

describe('refundFree and peekFree', () => {
  it('a refund gives the unit back on the keys it was taken from', async () => {
    const units = [];
    for (let i = 0; i < 3; i++) units.push(await consumeFree(ip('203.0.113.7'), NOW, {}));
    await refundFree(units[2]!);
    expect(await consumeFree(ip('203.0.113.7'), NOW, {})).not.toBeNull();
  });

  it('a refund never goes below zero and never throws', async () => {
    await refundFree({ callerKey: 'v1:free:u:x:20261021', globalKey: 'v1:free:all:20261021' });
    expect(redis!.store.get('v1:free:u:x:20261021')).toBeUndefined();
    redis!.fail = true;
    await expect(refundFree({ callerKey: 'a', globalKey: 'b' })).resolves.toBeUndefined();
  });

  it('peek reports without consuming', async () => {
    expect(await peekFree(ip('203.0.113.7'), NOW, {})).toBe(true);
    expect(redis!.store.size).toBe(0);
    await consumeTimes(3, ip('203.0.113.7'));
    expect(await peekFree(ip('203.0.113.7'), NOW, {})).toBe(false);
    redis!.store.set('v1:free:all:20261021', 500);
    expect(await peekFree(user('u1'), NOW, {})).toBe(false);
  });
});

describe('freePublicQueryAvailable (the pre-gates)', () => {
  it('true only for a public collection with allowance left', async () => {
    mockChannelFindOne.mockResolvedValue({ id: 'col-pub', kind: 'collection', visibility: 'public' });
    expect(await freePublicQueryAvailable('col-pub', 'u1')).toBe(true);
    expect(mockChannelFindOne).toHaveBeenCalledWith({ where: { id: 'col-pub' }, attributes: ['id', 'kind', 'visibility'] });
    redis!.store.set(`v1:free:u:u1:${utcDay()}`, 20);
    expect(await freePublicQueryAvailable('col-pub', 'u1')).toBe(false);
  });

  it.each([
    ['private', { id: 'c', kind: 'collection', visibility: 'private' }],
    ['a channel row', { id: 'c', kind: 'channel', visibility: 'public' }],
    ['missing', null],
  ])('false for %s', async (_label, row) => {
    mockChannelFindOne.mockResolvedValue(row);
    expect(await freePublicQueryAvailable('c', 'u1')).toBe(false);
    expect(redis!.calls).toEqual([]);
  });

  it('false when the lookup throws (a malformed id)', async () => {
    mockChannelFindOne.mockRejectedValue(new Error('invalid input syntax for type uuid'));
    expect(await freePublicQueryAvailable('nope', 'u1')).toBe(false);
  });

  it.each([
    ['/v1/collections/col-1/query', 'col-1'],
    ['/collections/col-1/query', 'col-1'],
    ['/collections/col-1/query/', 'col-1'],
    ['/v1/collections/col-1/sources', null],
    ['/v1/collections/col-1/query/extra', null],
  ])('COLLECTION_QUERY_PATH %p', (path, id) => {
    expect(COLLECTION_QUERY_PATH.exec(path)?.[1] ?? null).toBe(id);
  });
});

describe('ipHash', () => {
  it('is the sha256 hex of the address', () => {
    expect(ipHash('203.0.113.7')).toMatch(/^[0-9a-f]{64}$/);
    expect(ipHash('203.0.113.7')).not.toBe(ipHash('203.0.113.8'));
  });
});
