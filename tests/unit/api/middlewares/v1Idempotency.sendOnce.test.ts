import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { Request, Response, NextFunction } from 'express';
import { FakeRedis } from '../../../helpers/fakeRedis';

/** T3-P1: a collection token is sent once; the idempotency store never keeps it. */

const fake = new FakeRedis();
jest.mock('../../../../src/config/redis', () => ({ __esModule: true, getRedisClient: () => fake }));
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

import { v1Idempotency } from '../../../../src/api/middlewares/v1Idempotency';

const TOKEN = `ct_${'Z'.repeat(43)}`;

function exchange(handler?: (res: Response) => void) {
  const out: { status: number; body?: unknown; headers: Record<string, string>; handled: boolean } = { status: 200, headers: {}, handled: false };
  const fakeRes: { statusCode: number; [k: string]: unknown } = { statusCode: 200 };
  fakeRes.status = (s: number) => { out.status = s; fakeRes.statusCode = s; return fakeRes; };
  fakeRes.json = (b: unknown) => { out.body = b; return fakeRes; };
  fakeRes.setHeader = (k: string, v: string) => { out.headers[k] = v; };
  const res = fakeRes as unknown as Response;
  const req = {
    header: (name: string) => (name === 'Idempotency-Key' ? 'idem-1' : undefined),
    principal: { keyId: 'key-1' },
  } as unknown as Request;
  return new Promise<typeof out>(resolve => {
    const next: NextFunction = () => {
      out.handled = true;
      handler?.(res);
      setImmediate(() => resolve(out));
    };
    void Promise.resolve(v1Idempotency(req, res, next)).then(() => { if (!out.handled) resolve(out); });
  });
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('v1Idempotency send-once fields', () => {
  it('the first answer carries the token; the stored copy and the replay do not', async () => {
    const first = await exchange(res => { res.status(202).json({ job_id: 'job-1', collection_token: TOKEN }); });
    expect(first.body).toEqual({ job_id: 'job-1', collection_token: TOKEN });

    const store = (fake as unknown as { store: Map<string, unknown> }).store;
    expect(store.size).toBe(1); // the answer WAS stored for replay
    const stored = JSON.stringify(Object.fromEntries(store));
    expect(stored).toContain('job-1');
    expect(stored).not.toContain(TOKEN);

    const replay = await exchange(() => { throw new Error('the handler must not run on a replay'); });
    expect(replay.handled).toBe(false);
    expect(replay.status).toBe(202);
    expect(replay.headers['X-Idempotency-Replayed']).toBe('true');
    expect(replay.body).toEqual({ job_id: 'job-1' });
  });
});
