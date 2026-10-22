import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * v1QueryService billing (Issue #16). Every route charges queryFee() ($0.02) once and never
 * touches the token multiplier: the channel route (/v1/query, /v1/chat) and the collection
 * route on a private collection both bill the owner.
 */

const tx = { id: 'tx' };
jest.mock('../../../../src/config/db', () => ({
  __esModule: true,
  default: { transaction: (cb: (t: unknown) => unknown) => Promise.resolve(cb(tx)) },
}));
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../../../src/db/models/Widget', () => ({ __esModule: true, default: { findOne: () => Promise.resolve(null) } }));
const mockChannelUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/db/models/Channel', () => ({ __esModule: true, default: { update: (...a: unknown[]) => mockChannelUpdate(...a) } }));
jest.mock('../../../../src/services/widget/widgetService', () => ({
  __esModule: true,
  widgetService: {
    getCachedSession: () => Promise.resolve(undefined),
    createChannelSession: () => Promise.resolve({ id: 'sess-1', widgetId: 'v1:col-1' }),
    executeQuery: () => Promise.resolve({
      answer: 'Store at half charge.',
      sources: [{ documentId: 'vid-1', title: 'Batteries', relevanceScore: 0.9 }],
      usage: { promptTokens: 1000, completionTokens: 500 },
    }),
  },
}));

const mockConsume = jest.fn();
const mockDebitUsd = jest.fn();
jest.mock('../../../../src/services/billing/tokenTrackingService', () => {
  class InsufficientBalanceError extends Error {}
  return {
    __esModule: true,
    InsufficientBalanceError,
    tokenTrackingService: {
      consumeTokensWithMultiplier: (...a: unknown[]) => mockConsume(...a),
      debitUsd: (...a: unknown[]) => mockDebitUsd(...a),
      broadcastBalanceUpdate: () => Promise.resolve(),
    },
  };
});
const mockRecordSpend = jest.fn(() => Promise.resolve());
jest.mock('../../../../src/services/programmaticApiKey/costGovernance', () => ({
  __esModule: true,
  recordSpendInRedis: (...a: unknown[]) => mockRecordSpend(...(a as [])),
}));

import { v1QueryService } from '../../../../src/services/v1/v1QueryService';
import { InsufficientBalanceError } from '../../../../src/services/billing/tokenTrackingService';
import type Channel from '../../../../src/db/models/Channel';
import type { ProgrammaticPrincipal } from '../../../../src/types/programmaticApi';

const principal: ProgrammaticPrincipal = {
  keyId: 'key-1', publicKeyId: 'pub', ownerUserId: 'user-1', scopes: ['query'], allChannels: true,
  allowedChannelIds: [], rateLimitPerMinute: 60, budgetUsdMicrosPeriod: null,
};
const channel = { id: 'ch-1', userId: 'user-1', kind: 'channel' } as unknown as Channel;
const collection = { id: 'col-1', userId: 'user-1', kind: 'collection', visibility: 'private' } as unknown as Channel;

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.PRICE_QUERY_USD;
  mockDebitUsd.mockImplementation(() => Promise.resolve({ usdMicros: 20_000, alreadyDebited: false }));
});

describe('v1QueryService billing', () => {
  it("channel route (default): debits queryFee ($0.02) from the owner once as 'consumption', never the token multiplier", async () => {
    const result = await v1QueryService.query({ principal, channel, question: 'how?' });

    expect(mockConsume).not.toHaveBeenCalled();
    expect(mockDebitUsd).toHaveBeenCalledTimes(1);
    expect(mockDebitUsd).toHaveBeenCalledWith('user-1', 20_000, 'v1 channel query ch-1', 'key-1', null, tx, 'consumption');
    expect(mockRecordSpend).toHaveBeenCalledWith('key-1', 20_000); // exact micros (Issue #34)
    expect(result.answer).toBe('Store at half charge.');
    expect(result.usage).toEqual({ input_tokens: 1000, output_tokens: 500, cost_usd: 0.02, fee_usd: '0.02' });
  });

  it("collection route, private collection: the same fee, described as a collection query (the dashboard counts that prefix)", async () => {
    const result = await v1QueryService.query({ principal, channel: collection, question: 'how?', route: 'collection' });
    expect(mockConsume).not.toHaveBeenCalled();
    expect(mockDebitUsd).toHaveBeenCalledWith('user-1', 20_000, 'v1 collection query col-1', 'key-1', null, tx, 'consumption');
    expect(result.usage).toEqual({ input_tokens: 1000, output_tokens: 500, cost_usd: 0.02, fee_usd: '0.02' });
  });

  it('a collection queried on the channel route keeps the collection description', async () => {
    await v1QueryService.query({ principal, channel: collection, question: 'how?' });
    expect(mockDebitUsd).toHaveBeenCalledWith('user-1', 20_000, 'v1 collection query col-1', 'key-1', null, tx, 'consumption');
  });

  it.each([undefined, 'collection'] as const)('route %p: follows PRICE_QUERY_USD', async (route) => {
    process.env.PRICE_QUERY_USD = '0.07';
    const result = await v1QueryService.query({ principal, channel: route ? collection : channel, question: 'how?', route });
    expect(mockDebitUsd).toHaveBeenCalledWith('user-1', 70_000, expect.any(String), 'key-1', null, tx, 'consumption');
    expect(result.usage).toMatchObject({ cost_usd: 0.07, fee_usd: '0.07' });
  });

  it.each([undefined, 'collection'] as const)('route %p: a wallet that cannot cover the fee still gets its answer (overshoot policy), charged 0', async (route) => {
    mockDebitUsd.mockImplementation(() => Promise.reject(new InsufficientBalanceError({ requiredUsdMicros: 20_000, balanceUsdMicros: 0, paymentRequired: false })));
    const result = await v1QueryService.query({ principal, channel: route ? collection : channel, question: 'how?', route });
    expect(result.answer).toBe('Store at half charge.');
    expect(result.usage).toEqual({ input_tokens: 1000, output_tokens: 500, cost_usd: 0, fee_usd: '0.00' });
    expect(mockRecordSpend).not.toHaveBeenCalled();
  });
});

describe('F13: an x402 payer principal (T3-P3)', () => {
  const payer = { ...principal, authMode: 'x402' as const, keyId: 'x402', publicKeyId: 'x402', ownerUserId: 'user-1' };

  it.each<['collection' | undefined, Channel, string]>([
    [undefined, channel, 'v1 channel query ch-1'],
    ['collection', collection, 'v1 collection query col-1'],
  ])('route %p: debitUsd with api_key_id NULL, and no key spend counter', async (route, target, description) => {
    await v1QueryService.query({ principal: payer, channel: target, question: 'how?', route });
    expect(mockDebitUsd).toHaveBeenCalledWith('user-1', 20_000, description, null, null, tx, 'consumption');
    expect(mockConsume).not.toHaveBeenCalled();
    expect(mockRecordSpend).not.toHaveBeenCalled();
  });
});

describe('issue #26: an answered query clears a stale kernel failure', () => {
  const failed = { id: 'col-1', userId: 'user-1', kind: 'collection', visibility: 'private', kernelStatus: 'failed' } as unknown as Channel;

  it('kernelStatus failed: one guarded update to created / null', async () => {
    mockChannelUpdate.mockResolvedValue([1]);
    const result = await v1QueryService.query({ principal, channel: failed, question: 'how?' });
    expect(result.answer).toBe('Store at half charge.');
    expect(mockChannelUpdate).toHaveBeenCalledTimes(1);
    expect(mockChannelUpdate).toHaveBeenCalledWith({ kernelStatus: 'created', kernelError: null }, { where: { id: 'col-1', kernelStatus: 'failed' } });
  });

  it.each(['created', undefined])('kernelStatus %p: no update, no DB round-trip', async (kernelStatus) => {
    await v1QueryService.query({ principal, channel: { ...failed, kernelStatus } as unknown as Channel, question: 'how?', route: 'collection' });
    expect(mockChannelUpdate).not.toHaveBeenCalled();
  });

  it.each(['channel', 'collection'] as const)('%s route: the answer is unchanged when the update throws', async (route) => {
    const plain = await v1QueryService.query({ principal, channel: collection, question: 'how?', route });
    mockChannelUpdate.mockRejectedValue(new Error('db down'));
    const cleared = await v1QueryService.query({ principal, channel: failed, question: 'how?', route });
    expect(mockChannelUpdate).toHaveBeenCalledTimes(1);
    expect(cleared).toEqual(plain);
  });
});
