import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { Request, Response, NextFunction } from 'express';

/**
 * TC3: POST /v1/search/{slug} (keyed). The controller runs the searchService steps in order
 * (scope, prepare, authorize, resolve, run) with the caller as a key, answers the result, and
 * stamps the key's use; any problem goes to the error handler. The steps are covered in
 * tests/unit/services/search; this checks the wiring, and that the route is mounted.
 */

const order: string[] = [];
const mockPrepare = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockAuthorize = jest.fn<(...a: unknown[]) => Promise<void>>();
const mockResolve = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockRun = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/services/search/searchService', () => ({
  __esModule: true,
  prepareSearch: (...a: unknown[]) => { order.push('prepare'); return mockPrepare(...a); },
  authorizeSearch: (...a: unknown[]) => { order.push('authorize'); return mockAuthorize(...a); },
  resolveSearch: (...a: unknown[]) => { order.push('resolve'); return mockResolve(...a); },
  runSearch: (...a: unknown[]) => { order.push('run'); return mockRun(...a); },
}));
const mockRecordUsage = jest.fn<(...a: unknown[]) => Promise<void>>();
jest.mock('../../../../src/services/programmaticApiKey/programmaticApiKeyService', () => ({
  __esModule: true,
  programmaticApiKeyService: { recordUsage: (...a: unknown[]) => mockRecordUsage(...a) },
}));
jest.mock('../../../../src/config/logger', () => ({ __esModule: true, logger: { warn: jest.fn() } }));

import fs from 'fs';
import path from 'path';
import { postSearch } from '../../../../src/api/controllers/v1/v1SearchController';
import { problems } from '../../../../src/api/middlewares/problemDetails';

const principal = { keyId: 'k1', ownerUserId: 'u1', scopes: ['query'], allChannels: true, allowedChannelIds: [] };
const PREPARED = { collection: { id: 'col' } };
const RESTRICTION = { videoIds: ['v-1'], youtubeIds: ['aaaaaaaaaa1'] };
const RESULT = { answer: 'a', citations: [], matched: 1, usage: { fee_usd: '0.02' } };

async function call(p: Record<string, unknown> = principal) {
  const req = { params: { slug: 'talks' }, body: { question: 'q' }, principal: p, ip: '203.0.113.7' } as unknown as Request;
  const out: { body?: unknown; error?: unknown } = {};
  const res = { json(b: unknown) { out.body = b; return res; } } as unknown as Response;
  await postSearch(req, res, ((e?: unknown) => { out.error = e; }) as NextFunction);
  return out;
}

beforeEach(() => {
  jest.clearAllMocks();
  order.length = 0;
  mockPrepare.mockResolvedValue(PREPARED);
  mockAuthorize.mockResolvedValue(undefined);
  mockResolve.mockResolvedValue(RESTRICTION);
  mockRun.mockResolvedValue(RESULT);
  mockRecordUsage.mockResolvedValue(undefined);
});

describe('postSearch', () => {
  it('runs the steps in order, as a key caller, and answers the result', async () => {
    const out = await call();
    expect(order).toEqual(['prepare', 'authorize', 'resolve', 'run']);
    expect(mockPrepare).toHaveBeenCalledWith('talks', { question: 'q' });
    expect(mockAuthorize).toHaveBeenCalledWith(principal, PREPARED.collection);
    expect(mockRun).toHaveBeenCalledWith(PREPARED, RESTRICTION, principal, { kind: 'key', ip: '203.0.113.7' });
    expect(out.body).toEqual(RESULT);
    expect(mockRecordUsage).toHaveBeenCalledWith('k1', '203.0.113.7');
  });

  it('without the query scope: 403 before anything runs', async () => {
    const out = await call({ ...principal, scopes: ['read'] });
    expect(out.error).toMatchObject({ status: 403 });
    expect(order).toEqual([]);
  });

  it('a refusal (e.g. 403 on a private house collection) goes to the error handler; nothing runs after it', async () => {
    mockAuthorize.mockRejectedValue(problems.forbidden('This search is not public yet.'));
    const out = await call();
    expect(out.error).toMatchObject({ status: 403, detail: 'This search is not public yet.' });
    expect(order).toEqual(['prepare', 'authorize']);
    expect(mockRecordUsage).not.toHaveBeenCalled();
  });

  it('is mounted at POST /search/:slug behind idempotency and the spend pre-gate, before the /v1 404', () => {
    const routes = fs.readFileSync(path.resolve(__dirname, '../../../../src/api/routes/v1Routes.ts'), 'utf8');
    const mount = routes.indexOf("router.post('/search/:slug', v1Idempotency, v1EdgeSpendPreGate, postSearch);");
    expect(mount).toBeGreaterThan(-1);
    expect(mount).toBeLessThan(routes.indexOf('No such endpoint'));
  });
});
