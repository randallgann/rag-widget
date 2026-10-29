import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { Request, Response } from 'express';

const mockVerifyKey = jest.fn();
const mockRequireScope = jest.fn();
const mockCheckQueryBudget = jest.fn();
const mockConsumeRateLimit = jest.fn();

jest.mock('../../../../src/services/programmaticApiKey/programmaticApiKeyService', () => ({
  __esModule: true,
  programmaticApiKeyService: { verifyKey: (...args: unknown[]) => mockVerifyKey(...args) },
}));
jest.mock('../../../../src/services/programmaticApiKey/authorization', () => ({
  __esModule: true,
  requireScope: (...args: unknown[]) => mockRequireScope(...args),
}));
jest.mock('../../../../src/services/programmaticApiKey/costGovernance', () => ({
  __esModule: true,
  checkQueryBudget: (...args: unknown[]) => mockCheckQueryBudget(...args),
  // Issue #34: the pre-gate names the flat fee on query routes; the denial maps to the real 402s.
  preGatePriceUsdMicros: (method: string, path: string) =>
    method === 'POST' && /^(?:\/v1)?\/(?:query|chat|collections\/[^/]+\/query|search\/[^/]+)\/?$/.test(path) ? 20_000 : null,
  budgetDenialProblem: (result: { reason?: string; detail?: string; requiredUsdMicros?: number | null; balanceUsdMicros?: number }) => {
    const { problems } = jest.requireActual('../../../../src/api/middlewares/problemDetails') as typeof import('../../../../src/api/middlewares/problemDetails');
    return result.reason === 'key_budget_exhausted'
      ? problems.spendCapExceeded(result.detail || 'cap')
      : problems.insufficientBalance({ requiredUsdMicros: result.requiredUsdMicros ?? null, balanceUsdMicros: result.balanceUsdMicros ?? 0 });
  },
}));
jest.mock('../../../../src/services/programmaticApiKey/rateLimit', () => ({
  __esModule: true,
  consumeRateLimit: (...args: unknown[]) => mockConsumeRateLimit(...args),
  rateLimitExceededDetail: () => 'over rate',
}));
// TC1: the public-collection free-allowance peek (its own suite covers it; here only the decision).
const mockFreeAvailable = jest.fn((..._a: unknown[]) => Promise.resolve(false));
jest.mock('../../../../src/services/v1/publicAllowance', () => ({
  __esModule: true,
  COLLECTION_QUERY_PATH: /^(?:\/v1)?\/collections\/([^/]+)\/query\/?$/,
  // TC3: the real path decision (a collection query, or a search slug's house collection from env).
  publicQueryTarget: (path: string) =>
    /^(?:\/v1)?\/collections\/([^/]+)\/query\/?$/.exec(path)?.[1]
    ?? jest.requireActual<typeof import('../../../../src/services/search/houseCollections')>('../../../../src/services/search/houseCollections').searchTargetCollectionId(path),
  freePublicQueryAvailable: (...args: unknown[]) => mockFreeAvailable(...args),
}));
jest.mock('../../../../src/api/middlewares/v1GatewayTrust', () => ({
  __esModule: true,
  verifyGatewaySecret: () => true,
  PRINCIPAL_HEADERS: {
    keyId: 'X-LLM-Key-Id', publicKeyId: 'X-LLM-Public-Key-Id', owner: 'X-LLM-Owner', scopes: 'X-LLM-Scopes',
    channels: 'X-LLM-Channels', rateLimit: 'X-LLM-Rate-Limit', budget: 'X-LLM-Budget',
  },
  ALL_CHANNELS_MARKER: '*',
}));

import {
  authenticateGatewayRequest,
  isSpendingRoute,
  requiredScopeFor,
} from '../../../../src/api/controllers/v1/v1ForwardAuthController';

describe('requiredScopeFor', () => {
  it.each([
    ['POST', '/v1/query', 'query'],
    ['POST', '/v1/chat', 'query'],
    ['POST', '/v1/collections/col-1/query', 'query'],
    ['POST', '/v1/quote', 'read'],
    ['POST', '/v1/collections', 'write'],
    ['POST', '/v1/collections/col-1/sources', 'write'],
    ['POST', '/v1/transcribe', 'write'],
    ['POST', '/v1/channels', 'write'],
    ['DELETE', '/v1/collections/col-1', 'write'],
    ['GET', '/v1/jobs/job-1', 'read'],
    ['GET', '/v1/collections', 'read'],
    // T2-P4: the transcript endpoint is a read
    ['GET', '/v1/videos/abcdefghijk/transcript', 'read'],
    // a nested path must not be mistaken for a collection query
    ['POST', '/v1/collections/col-1/query/extra', 'write'],
    // TC3: a house-collection search is a query
    ['POST', '/v1/search/talks', 'query'],
    ['POST', '/v1/search/talks/extra', 'write'],
  ])('%s %s -> %s', (method, path, scope) => {
    expect(requiredScopeFor(method, path)).toBe(scope);
  });
});

describe('isSpendingRoute', () => {
  it.each([
    ['POST', '/v1/query', true],
    ['POST', '/v1/chat', true],
    ['POST', '/v1/channels', true],
    ['POST', '/v1/channels/ch-1/sources', true],
    ['POST', '/v1/collections', true],
    ['POST', '/v1/collections/col-1/sources', true],
    ['POST', '/v1/transcribe', true],
    ['POST', '/v1/collections/col-1/query', true],
    // free: a quote and a job status read
    ['POST', '/v1/quote', false],
    ['GET', '/v1/jobs/job-1', false],
    ['GET', '/v1/collections/col-1/sources', false],
    ['GET', '/v1/videos/abcdefghijk/transcript', false],
    ['POST', '/v1/collections/col-1/sources/extra', false],
    // TC3
    ['POST', '/v1/search/talks', true],
    ['GET', '/v1/search/talks', false],
  ])('%s %s -> %s', (method, path, spending) => {
    expect(isSpendingRoute(method, path)).toBe(spending);
  });
});

describe('authenticateGatewayRequest pre-gate on the new routes', () => {
  const principal = {
    keyId: 'k', publicKeyId: 'p', ownerUserId: 'u', scopes: ['write', 'read', 'query'], allChannels: true,
    allowedChannelIds: [], rateLimitPerMinute: 60, budgetUsdMicrosPeriod: null,
  };

  const run = async (method: string, uri: string) => {
    const headers: Record<string, string> = { 'X-API-Key': 'llm_live_x_y', 'X-Forwarded-Method': method, 'X-Forwarded-Uri': uri };
    const req = { header: (name: string) => headers[name] } as unknown as Request;
    const res = { setHeader: jest.fn(), set: jest.fn(), status: jest.fn(), end: jest.fn() };
    res.status.mockReturnValue(res);
    const next = jest.fn();
    await authenticateGatewayRequest(req, res as unknown as Response, next);
    return { res, next };
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockVerifyKey.mockImplementation(() => Promise.resolve({ principal }));
    mockConsumeRateLimit.mockImplementation(() => Promise.resolve({ allowed: true, remaining: 59 }));
    mockCheckQueryBudget.mockImplementation(() => Promise.resolve({ allowed: true }));
  });

  it('runs the coarse budget pre-gate on POST /v1/transcribe', async () => {
    const { res } = await run('POST', '/v1/transcribe');
    expect(mockRequireScope).toHaveBeenCalledWith(principal, 'write');
    expect(mockCheckQueryBudget).toHaveBeenCalledWith(principal, null); // ingest: price not known yet
    expect(res.status).toHaveBeenCalledWith(204);
  });

  it('does not budget-check POST /v1/quote, and asks only for read scope', async () => {
    await run('POST', '/v1/quote?x=1');
    expect(mockRequireScope).toHaveBeenCalledWith(principal, 'read');
    expect(mockCheckQueryBudget).not.toHaveBeenCalled();
  });

  it('answers 402 at the edge for a collection query when the wallet is empty', async () => {
    mockCheckQueryBudget.mockImplementation(() => Promise.resolve({ allowed: false, reason: 'wallet_exhausted', detail: 'empty' }));
    const { next, res } = await run('POST', '/v1/collections/col-1/query/');
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 402 }));
    expect(res.status).not.toHaveBeenCalled();
  });
});

describe('TC1: a public collection with free allowance left skips the wallet check at the edge', () => {
  const principal = {
    keyId: 'k', publicKeyId: 'p', ownerUserId: 'u', scopes: ['write', 'read', 'query'], allChannels: true,
    allowedChannelIds: [], rateLimitPerMinute: 60, budgetUsdMicrosPeriod: null,
  };
  const run = async (method: string, uri: string) => {
    const headers: Record<string, string> = { 'X-API-Key': 'llm_live_x_y', 'X-Forwarded-Method': method, 'X-Forwarded-Uri': uri };
    const req = { header: (name: string) => headers[name] } as unknown as Request;
    const res = { setHeader: jest.fn(), set: jest.fn(), status: jest.fn(), end: jest.fn() };
    res.status.mockReturnValue(res);
    const next = jest.fn();
    await authenticateGatewayRequest(req, res as unknown as Response, next);
    return { res, next };
  };
  beforeEach(() => {
    jest.clearAllMocks();
    mockVerifyKey.mockImplementation(() => Promise.resolve({ principal }));
    mockConsumeRateLimit.mockImplementation(() => Promise.resolve({ allowed: true, remaining: 59 }));
    mockCheckQueryBudget.mockImplementation(() => Promise.resolve({ allowed: false, reason: 'wallet_exhausted', detail: 'empty' }));
  });

  it('an empty wallet passes (204) when the target is public and allowance remains', async () => {
    mockFreeAvailable.mockImplementation(() => Promise.resolve(true));
    const { res, next } = await run('POST', '/v1/collections/col-pub/query');
    expect(mockFreeAvailable).toHaveBeenCalledWith('col-pub', 'u');
    expect(mockCheckQueryBudget).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(204);
    expect(next).not.toHaveBeenCalled();
  });

  it('a private target or an exhausted allowance: today\'s 402', async () => {
    mockFreeAvailable.mockImplementation(() => Promise.resolve(false));
    const { next } = await run('POST', '/v1/collections/col-priv/query');
    expect(mockCheckQueryBudget).toHaveBeenCalledWith(principal, 20_000); // a query: the flat fee
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 402 }));
  });

  it('TC3: a house-collection search peeks at its collection; an empty wallet gets the free answer', async () => {
    const talks = '4282d397-a7f1-4e9f-bd3a-cdb4fc81887f';
    process.env.TALKS_COLLECTION_ID = talks;
    try {
      mockFreeAvailable.mockImplementation(() => Promise.resolve(true));
      const { res } = await run('POST', '/v1/search/talks');
      expect(mockFreeAvailable).toHaveBeenCalledWith(talks, 'u');
      expect(mockCheckQueryBudget).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(204);

      mockFreeAvailable.mockImplementation(() => Promise.resolve(false));
      const { next } = await run('POST', '/v1/search/talks');
      expect(mockCheckQueryBudget).toHaveBeenCalledWith(principal, 20_000); // the flat fee, as a query
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 402 }));
    } finally {
      delete process.env.TALKS_COLLECTION_ID;
    }
  });

  it('only the collection query route peeks', async () => {
    await run('POST', '/v1/collections/col-pub/sources');
    await run('POST', '/v1/query');
    expect(mockFreeAvailable).not.toHaveBeenCalled();
    expect(mockCheckQueryBudget).toHaveBeenCalledTimes(2);
  });
});
