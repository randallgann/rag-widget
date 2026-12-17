import type { IncrementResponse, Store } from 'express-rate-limit';

/**
 * A clock-free express-rate-limit Store for tests (TEST_FLAKES R2): hits are counted in a Map and never expire,
 * so a limit holds for the life of the test however slow the machine is. resetTime is one fixed instant an hour
 * after the store is created, only so the RateLimit-Reset header is still sent; nothing is reset by it.
 */
export class CountingStore implements Store {
  private readonly hits = new Map<string, number>();
  private readonly resetTime = new Date(Date.now() + 60 * 60 * 1000);

  increment(key: string): IncrementResponse {
    const totalHits = (this.hits.get(key) ?? 0) + 1;
    this.hits.set(key, totalHits);
    return { totalHits, resetTime: this.resetTime };
  }

  decrement(key: string): void {
    this.hits.set(key, Math.max(0, (this.hits.get(key) ?? 0) - 1));
  }

  resetKey(key: string): void {
    this.hits.delete(key);
  }
}
