import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { Request, Response, NextFunction } from 'express';

/**
 * Issue #34: a key's period spend cap is set and shown in dollars (budgetUsd); it is stored as
 * budget_usd_micros_period. No token figure is customer-facing.
 */

const mockCreateKey = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/services/programmaticApiKey/programmaticApiKeyService', () => ({
  __esModule: true,
  programmaticApiKeyService: { createKey: (...a: unknown[]) => mockCreateKey(...a) },
}));
jest.mock('../../../../src/utils/logger', () => ({
  __esModule: true,
  createLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));

import { createKey } from '../../../../src/api/controllers/programmaticKeyController';

type Json = { data: { apiKey: { budgetUsd: string | null } } };

async function call(body: Record<string, unknown>) {
  const req = { resolvedUser: { id: 'u1' }, body, ip: '203.0.113.1' } as unknown as Request;
  const json = jest.fn();
  const res = { status: jest.fn(() => ({ json })) } as unknown as Response;
  const next = jest.fn() as unknown as NextFunction;
  await createKey(req, res, next);
  return { json, next: next as unknown as jest.Mock };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCreateKey.mockImplementation((params: unknown) => Promise.resolve({
    plaintextKey: 'llm_live_x',
    channelIds: [],
    apiKey: { id: 'k1', name: 'n', keyPrefix: 'p', scopes: ['query'], allChannels: true, budgetUsdMicrosPeriod: (params as { budgetUsdMicrosPeriod: number | null }).budgetUsdMicrosPeriod, rateLimitPerMinute: 60, isActive: true, expiresAt: null, createdAt: 'd' },
  }));
});

describe('POST /api/keys budgetUsd', () => {
  it('"5.00" is stored as 5,000,000 micros and shown back as "5.00"', async () => {
    const { json } = await call({ scopes: ['query'], allChannels: true, budgetUsd: '5.00' });
    expect(mockCreateKey).toHaveBeenCalledWith(expect.objectContaining({ budgetUsdMicrosPeriod: 5_000_000 }));
    expect((json.mock.calls[0][0] as Json).data.apiKey.budgetUsd).toBe('5.00');
  });

  it('a number works too, and no cap is null', async () => {
    await call({ scopes: ['query'], allChannels: true, budgetUsd: 12.5 });
    expect(mockCreateKey).toHaveBeenCalledWith(expect.objectContaining({ budgetUsdMicrosPeriod: 12_500_000 }));
    const { json } = await call({ scopes: ['query'], allChannels: true });
    expect(mockCreateKey).toHaveBeenLastCalledWith(expect.objectContaining({ budgetUsdMicrosPeriod: null }));
    expect((json.mock.calls[0][0] as Json).data.apiKey.budgetUsd).toBeNull();
  });

  it.each(['-1', 'five', '1.1234567'])('%p is a 400, nothing created', async (budgetUsd) => {
    const { next } = await call({ scopes: ['query'], allChannels: true, budgetUsd });
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 400 }));
    expect(mockCreateKey).not.toHaveBeenCalled();
  });
});
