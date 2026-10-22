import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import type { Request, Response, NextFunction } from 'express';

/**
 * T3-P1: v1EdgeAuth resolves a collection token (ct_...) when no key credential is
 * present, in both modes, and every other request takes its pre-T3 path.
 */

const mockVerify = jest.fn();
const mockChannelFindOne = jest.fn();
const mockApiKeyAuth = jest.fn();
jest.mock('../../../../src/services/x402/collectionTokenService', () => ({
  __esModule: true,
  collectionTokenService: { verify: (...a: unknown[]) => mockVerify(...a) },
}));
jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: { findOne: (...a: unknown[]) => mockChannelFindOne(...a) },
}));
jest.mock('../../../../src/api/middlewares/v1Auth', () => ({
  __esModule: true,
  v1ApiKeyAuth: (...a: unknown[]) => mockApiKeyAuth(...a),
}));
jest.mock('../../../../src/api/middlewares/v1RateLimiter', () => ({ __esModule: true, v1RateLimiter: jest.fn() }));
jest.mock('../../../../src/api/middlewares/v1SpendPreGate', () => ({ __esModule: true, v1SpendPreGate: jest.fn() }));
jest.mock('../../../../src/services/programmaticApiKey/programmaticApiKeyService', () => ({
  __esModule: true,
  VALID_SCOPES: ['read', 'write', 'query'],
}));
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

import { v1EdgeAuth, presentedCollectionToken } from '../../../../src/api/middlewares/v1GatewayTrust';
import { ProblemError } from '../../../../src/api/middlewares/problemDetails';
import type { ProgrammaticPrincipal } from '../../../../src/types/programmaticApi';

const TOKEN = `ct_${'Q'.repeat(43)}`;
const SECRET = 'gw-secret';

interface FakeRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  query: Record<string, unknown>;
  principal?: ProgrammaticPrincipal;
}

function request(method: string, path: string, headers: Record<string, string> = {}, query: Record<string, unknown> = {}) {
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;
  const req: FakeRequest & { header: (name: string) => string | undefined } = {
    method, path, headers: lower, query,
    header: (name: string) => lower[name.toLowerCase()],
  };
  return req;
}

async function run(req: ReturnType<typeof request>): Promise<{ error?: ProblemError; principal?: ProgrammaticPrincipal }> {
  const res = { setHeader: jest.fn() } as unknown as Response;
  return new Promise(resolve => {
    const next: NextFunction = (err?: unknown) => resolve({ error: err as ProblemError | undefined, principal: req.principal });
    void v1EdgeAuth(req as unknown as Request, res, next);
  });
}

const liveToken = () => {
  mockVerify.mockImplementation(async () => ({ id: 'tok-1', collectionId: 'col-1' }));
  mockChannelFindOne.mockImplementation(async () => ({ id: 'col-1', userId: 'owner-1', kind: 'collection' }));
};

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => {
  jest.clearAllMocks();
  mockApiKeyAuth.mockImplementation((...a: unknown[]) => (a[2] as NextFunction)());
});
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe.each([
  ['in-process (no gateway)', false],
  ['gateway trust mode', true],
])('collection token, %s', (_label, trust) => {
  const base = (): Record<string, string> => (trust ? { 'X-Gateway-Secret': SECRET } : {});
  beforeEach(() => {
    process.env.V1_TRUST_GATEWAY_AUTH = trust ? 'true' : 'false';
    process.env.V1_GATEWAY_SHARED_SECRET = SECRET;
  });

  it('a valid bearer token becomes a read-only principal for exactly its collection', async () => {
    liveToken();
    const { error, principal } = await run(request('GET', '/jobs/job-1', { ...base(), Authorization: `Bearer ${TOKEN}` }));

    expect(error).toBeUndefined();
    expect(mockVerify).toHaveBeenCalledWith(TOKEN);
    expect(principal).toEqual({
      authMode: 'x402', keyId: 'ct', publicKeyId: 'ct', ownerUserId: 'owner-1',
      scopes: ['read'], allChannels: false, allowedChannelIds: ['col-1'],
      rateLimitPerMinute: 60, budgetUsdMicrosPeriod: null,
    });
    expect(mockApiKeyAuth).not.toHaveBeenCalled();
  });

  it('R13: ?collection_token= is never read — a query-only token is no credential and is never looked up', async () => {
    liveToken();
    const { error, principal } = await run(request('GET', '/videos/abcdefghijk/transcript', base(), { collection_token: TOKEN }));
    expect(mockVerify).not.toHaveBeenCalled();
    expect(principal).toBeUndefined();
    if (trust) {
      expect(error?.status).toBe(401); // no principal headers: the unchanged trust-mode answer
    } else {
      expect(mockApiKeyAuth).toHaveBeenCalled(); // the key path, whose own 401 applies
    }
  });

  it.each([
    ['/jobs/job-1'], ['/collections/col-1'], ['/channels/col-1'], ['/channels/col-1/sources'],
    ['/sources/src-1'], ['/videos/abcdefghijk/transcript'],
  ])('GET %s is a token route', async (path) => {
    liveToken();
    expect((await run(request('GET', path, { ...base(), Authorization: `Bearer ${TOKEN}` }))).error).toBeUndefined();
  });

  it('401 for an unknown or revoked token', async () => {
    mockVerify.mockImplementation(async () => null);
    const { error, principal } = await run(request('GET', '/jobs/job-1', { ...base(), Authorization: `Bearer ${TOKEN}` }));
    expect(error?.status).toBe(401);
    expect(error?.detail).toMatch(/collection token/i);
    expect(principal).toBeUndefined();
  });

  it('401 when the token row now points at a plain channel', async () => {
    mockVerify.mockImplementation(async () => ({ id: 'tok-1', collectionId: 'ch-1' }));
    mockChannelFindOne.mockImplementation(async () => ({ id: 'ch-1', userId: 'owner-1', kind: 'channel' }));
    expect((await run(request('GET', '/jobs/job-1', { ...base(), Authorization: `Bearer ${TOKEN}` }))).error?.status).toBe(401);
  });

  it.each([
    ['POST', '/transcribe'], ['POST', '/collections/col-1/query'], ['POST', '/collections/col-1/sources'],
    ['POST', '/query'], ['POST', '/quote'], ['GET', '/usage'], ['GET', '/collections'], ['GET', '/channels'],
  ])('403 on %s %s: a token never writes, queries, quotes or lists', async (method, path) => {
    liveToken();
    const { error, principal } = await run(request(method, path, { ...base(), Authorization: `Bearer ${TOKEN}` }));
    expect(error?.status).toBe(403);
    expect(principal).toBeUndefined();
  });

  it('a non-ct bearer is not a token: the pre-T3 path runs', async () => {
    const { error } = await run(request('GET', '/jobs/job-1', { ...base(), Authorization: 'Bearer eyJhbGciOi.x.y' }));
    expect(mockVerify).not.toHaveBeenCalled();
    if (trust) {
      expect(error?.status).toBe(401); // no principal headers: unchanged trust-mode answer
    } else {
      expect(mockApiKeyAuth).toHaveBeenCalled();
    }
  });
});

describe('collection token does not displace a key credential', () => {
  it('in-process: X-API-Key wins; the token is not looked up', async () => {
    process.env.V1_TRUST_GATEWAY_AUTH = 'false';
    liveToken();
    await run(request('GET', '/jobs/job-1', { 'X-API-Key': 'llm_live_k_s', Authorization: `Bearer ${TOKEN}` }));
    expect(mockApiKeyAuth).toHaveBeenCalled();
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it('trust mode: gateway principal headers win; the token is not looked up', async () => {
    process.env.V1_TRUST_GATEWAY_AUTH = 'true';
    process.env.V1_GATEWAY_SHARED_SECRET = SECRET;
    liveToken();
    const { error, principal } = await run(request('GET', '/jobs/job-1', {
      'X-Gateway-Secret': SECRET, Authorization: `Bearer ${TOKEN}`,
      'X-LLM-Key-Id': 'key-1', 'X-LLM-Public-Key-Id': 'pub', 'X-LLM-Owner': 'owner-1',
      'X-LLM-Scopes': 'read,write', 'X-LLM-Channels': '*', 'X-LLM-Rate-Limit': '60',
    }));
    expect(error).toBeUndefined();
    expect(principal?.keyId).toBe('key-1');
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it('trust mode: a token without the gateway secret is 401 and never looked up', async () => {
    process.env.V1_TRUST_GATEWAY_AUTH = 'true';
    process.env.V1_GATEWAY_SHARED_SECRET = SECRET;
    liveToken();
    const { error } = await run(request('GET', '/jobs/job-1', { Authorization: `Bearer ${TOKEN}` }));
    expect(error?.status).toBe(401);
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it('in-process: no credential at all still takes the key path (its 401)', async () => {
    process.env.V1_TRUST_GATEWAY_AUTH = 'false';
    await run(request('GET', '/jobs/job-1'));
    expect(mockApiKeyAuth).toHaveBeenCalled();
    expect(mockVerify).not.toHaveBeenCalled();
  });
});

describe('presentedCollectionToken', () => {
  it('reads Bearer ct_ (any case scheme) and nothing else; never the query string (R13)', () => {
    expect(presentedCollectionToken(request('GET', '/', { Authorization: `bearer ${TOKEN}` }) as unknown as Request)).toBe(TOKEN);
    expect(presentedCollectionToken(request('GET', '/', {}, { collection_token: TOKEN }) as unknown as Request)).toBeUndefined();
    expect(presentedCollectionToken(request('GET', '/', {}, { collection_token: [TOKEN, TOKEN] }) as unknown as Request)).toBeUndefined();
    expect(presentedCollectionToken(request('GET', '/', { Authorization: 'Basic abc' }) as unknown as Request)).toBeUndefined();
    expect(presentedCollectionToken(request('GET', '/') as unknown as Request)).toBeUndefined();
  });
});

describe('a principal set upstream passes through (T3-P2: the x402 payer)', () => {
  it.each([['in-process', 'false'], ['trust mode', 'true']])('%s: req.principal is kept; no key, gateway or token lookup', async (_label, trust) => {
    process.env.V1_TRUST_GATEWAY_AUTH = trust;
    process.env.V1_GATEWAY_SHARED_SECRET = SECRET;
    const upstream = {
      authMode: 'x402', keyId: 'x402', publicKeyId: 'x402', ownerUserId: 'payer-1', scopes: ['write'],
      allChannels: true, allowedChannelIds: [], rateLimitPerMinute: 30, budgetUsdMicrosPeriod: null,
    } as ProgrammaticPrincipal;
    const req = request('POST', '/transcribe', { Authorization: `Bearer ${TOKEN}` });
    req.principal = upstream;
    const { error, principal } = await run(req);
    expect(error).toBeUndefined();
    expect(principal).toBe(upstream);
    expect(mockApiKeyAuth).not.toHaveBeenCalled();
    expect(mockVerify).not.toHaveBeenCalled();
  });
});
