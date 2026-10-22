import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { Request, Response } from 'express';

/** TC1: the in-process spend pre-gate lets a public-collection query through while free allowance remains. */

const mockCheckQueryBudget = jest.fn((..._a: unknown[]) => Promise.resolve({ allowed: true } as { allowed: boolean; detail?: string }));
jest.mock('../../../../src/services/programmaticApiKey/costGovernance', () => ({
  __esModule: true,
  checkQueryBudget: (...a: unknown[]) => mockCheckQueryBudget(...a),
  // Issue #34: the pre-gate names the flat fee on query routes; the denial maps to the real 402s.
  preGatePriceUsdMicros: (method: string, path: string) =>
    method === 'POST' && /^(?:\/v1)?\/(?:query|chat|collections\/[^/]+\/query)\/?$/.test(path) ? 20_000 : null,
  budgetDenialProblem: (result: { reason?: string; detail?: string; requiredUsdMicros?: number | null; balanceUsdMicros?: number }) => {
    const { problems } = jest.requireActual('../../../../src/api/middlewares/problemDetails') as typeof import('../../../../src/api/middlewares/problemDetails');
    return result.reason === 'key_budget_exhausted'
      ? problems.spendCapExceeded(result.detail || 'cap')
      : problems.insufficientBalance({ requiredUsdMicros: result.requiredUsdMicros ?? null, balanceUsdMicros: result.balanceUsdMicros ?? 0 });
  },
}));
const mockFreeAvailable = jest.fn((..._a: unknown[]) => Promise.resolve(false));
jest.mock('../../../../src/services/v1/publicAllowance', () => ({
  __esModule: true,
  COLLECTION_QUERY_PATH: /^(?:\/v1)?\/collections\/([^/]+)\/query\/?$/,
  freePublicQueryAvailable: (...a: unknown[]) => mockFreeAvailable(...a),
}));

import { v1SpendPreGate } from '../../../../src/api/middlewares/v1SpendPreGate';

const principal = { keyId: 'k', ownerUserId: 'u-caller', scopes: ['query'] };

async function run(method: string, path: string) {
  const req = { method, path, principal } as unknown as Request;
  const next = jest.fn();
  await v1SpendPreGate(req, {} as Response, next);
  return next;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockFreeAvailable.mockImplementation(() => Promise.resolve(false));
  mockCheckQueryBudget.mockImplementation(() => Promise.resolve({ allowed: false, detail: 'Token wallet is exhausted.' }));
});

describe('v1SpendPreGate (TC1)', () => {
  it('an empty-wallet caller passes on a public collection with allowance left', async () => {
    mockFreeAvailable.mockImplementation(() => Promise.resolve(true));
    const next = await run('POST', '/collections/col-pub/query');
    expect(mockFreeAvailable).toHaveBeenCalledWith('col-pub', 'u-caller');
    expect(mockCheckQueryBudget).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith();
  });

  it('a private target or no allowance: the budget check runs and answers 402', async () => {
    const next = await run('POST', '/collections/col-priv/query');
    expect(mockCheckQueryBudget).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 402 }));
  });

  it('other spending routes never peek', async () => {
    await run('POST', '/collections/col-pub/sources');
    await run('POST', '/query');
    expect(mockFreeAvailable).not.toHaveBeenCalled();
    expect(mockCheckQueryBudget).toHaveBeenCalledTimes(2);
  });

  it('no principal: 401 as before', async () => {
    const next = jest.fn();
    await v1SpendPreGate({ method: 'POST', path: '/collections/c/query' } as unknown as Request, {} as Response, next);
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 401 }));
  });
});
