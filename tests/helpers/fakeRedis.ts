/**
 * In-memory stand-in for the shared ioredis client, covering exactly the
 * command surface the /v1 pre-gate uses (v1RateLimiter, v1Idempotency,
 * costGovernance). Inject with setRedisClientForTests(fake as any).
 *
 * Set `failEverything = true` to make every command reject — simulates a
 * Redis outage so tests can assert the documented degradation policy
 * (rate limit fails open, spend falls back to Postgres, idempotency skips).
 */

interface Entry {
  value: string;
  expiresAtMs: number | null;
}

class FakeMulti {
  private ops: Array<() => Promise<unknown>> = [];

  constructor(private fake: FakeRedis) {}

  incr(key: string): FakeMulti {
    this.ops.push(() => this.fake.incr(key));
    return this;
  }

  pexpire(key: string, ttlMs: number): FakeMulti {
    this.ops.push(() => this.fake.pexpire(key, ttlMs));
    return this;
  }

  async exec(): Promise<Array<[Error | null, unknown]>> {
    this.fake.assertUp();
    const results: Array<[Error | null, unknown]> = [];
    for (const op of this.ops) {
      try {
        results.push([null, await op()]);
      } catch (error: any) {
        results.push([error, null]);
      }
    }
    return results;
  }
}

export class FakeRedis {
  public failEverything = false;
  private store = new Map<string, Entry>();

  assertUp(): void {
    if (this.failEverything) {
      throw new Error('connection refused (simulated Redis outage)');
    }
  }

  private live(key: string): Entry | undefined {
    const entry = this.store.get(key);
    if (entry && entry.expiresAtMs !== null && entry.expiresAtMs <= Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    return entry;
  }

  multi(): FakeMulti {
    return new FakeMulti(this);
  }

  async get(key: string): Promise<string | null> {
    this.assertUp();
    return this.live(key)?.value ?? null;
  }

  // set(key, value, 'EX', ttlSeconds [, 'NX'])
  async set(key: string, value: string, ...args: Array<string | number>): Promise<'OK' | null> {
    this.assertUp();
    const upper = args.map(a => String(a).toUpperCase());
    if (upper.includes('NX') && this.live(key)) {
      return null;
    }
    const exIndex = upper.indexOf('EX');
    const expiresAtMs = exIndex >= 0 ? Date.now() + Number(args[exIndex + 1]) * 1000 : null;
    this.store.set(key, { value, expiresAtMs });
    return 'OK';
  }

  async incr(key: string): Promise<number> {
    this.assertUp();
    return this.incrBy(key, 1);
  }

  async incrby(key: string, delta: number | string): Promise<number> {
    this.assertUp();
    return this.incrBy(key, Number(delta));
  }

  private incrBy(key: string, delta: number): number {
    const entry = this.live(key);
    const next = (entry ? parseInt(entry.value, 10) : 0) + delta;
    this.store.set(key, { value: String(next), expiresAtMs: entry?.expiresAtMs ?? null });
    return next;
  }

  async pexpire(key: string, ttlMs: number): Promise<number> {
    this.assertUp();
    const entry = this.live(key);
    if (!entry) {
      return 0;
    }
    entry.expiresAtMs = Date.now() + ttlMs;
    return 1;
  }

  async exists(key: string): Promise<number> {
    this.assertUp();
    return this.live(key) ? 1 : 0;
  }

  // The only script the app evals is INCR-the-counter-if-it-exists
  // (costGovernance.INCR_IF_EXISTS_LUA); emulate that semantic.
  async eval(_script: string, _numKeys: number, key: string, delta: string): Promise<number | null> {
    this.assertUp();
    if (!this.live(key)) {
      return null;
    }
    return this.incrBy(key, Number(delta));
  }

  async quit(): Promise<'OK'> {
    return 'OK';
  }

  disconnect(): void {
    // no-op
  }
}
