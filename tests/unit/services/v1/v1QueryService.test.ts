import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * v1QueryService billing modes (T1-P3). 'tokens' (default) is the existing token metering
 * with the model multiplier; 'flat' (collection query) charges queryFee() once and never
 * touches the multiplier path.
 */

const tx = { id: 'tx' };
jest.mock('../../../../src/config/db', () => ({
  __esModule: true,
  default: { transaction: (cb: (t: unknown) => unknown) => Promise.resolve(cb(tx)) },
}));
jest.mock('../../../../src/config/environment', () => ({ __esModule: true, config: { kernelApi: { defaultModel: 'gpt-4' } } }));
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
  class InsufficientTokensError extends Error {}
  return {
    __esModule: true,
    InsufficientTokensError,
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
  tokensToUsd: (t: number) => Math.round(t * 0.316) / 1000,
  recordSpendInRedis: (...a: unknown[]) => mockRecordSpend(...(a as [])),
}));

import { v1QueryService } from '../../../../src/services/v1/v1QueryService';
import { InsufficientTokensError } from '../../../../src/services/billing/tokenTrackingService';
import type Channel from '../../../../src/db/models/Channel';
import type { ProgrammaticPrincipal } from '../../../../src/types/programmaticApi';

const principal: ProgrammaticPrincipal = {
  keyId: 'key-1', publicKeyId: 'pub', ownerUserId: 'user-1', scopes: ['query'], allChannels: true,
  allowedChannelIds: [], rateLimitPerMinute: 60, tokenBudgetPeriod: null,
};
const channel = { id: 'col-1', userId: 'user-1' } as unknown as Channel;

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.PRICE_QUERY_USD;
  mockConsume.mockImplementation(() => Promise.resolve({ success: true, tokensConsumed: 7500 }));
  mockDebitUsd.mockImplementation(() => Promise.resolve({ tokens: 159, alreadyDebited: false }));
});

describe('v1QueryService billing', () => {
  it("flat: debits queryFee ($0.05) exactly once as 'consumption', never the token multiplier", async () => {
    const result = await v1QueryService.query({ principal, channel, question: 'how?', billing: 'flat' });

    expect(mockConsume).not.toHaveBeenCalled();
    expect(mockDebitUsd).toHaveBeenCalledTimes(1);
    expect(mockDebitUsd).toHaveBeenCalledWith('user-1', 50_000, 'v1 collection query col-1', 'key-1', null, tx, 'consumption');
    expect(mockRecordSpend).toHaveBeenCalledWith('key-1', 159);
    expect(result.answer).toBe('Store at half charge.');
    expect(result.usage).toEqual({ input_tokens: 1000, output_tokens: 500, cost_usd: 0.05, fee_usd: '0.05' });
  });

  it('flat: follows PRICE_QUERY_USD', async () => {
    process.env.PRICE_QUERY_USD = '0.02';
    const result = await v1QueryService.query({ principal, channel, question: 'how?', billing: 'flat' });
    expect(mockDebitUsd).toHaveBeenCalledWith('user-1', 20_000, expect.any(String), 'key-1', null, tx, 'consumption');
    expect(result.usage.fee_usd).toBe('0.02');
  });

  it('flat: a wallet that cannot cover the fee still gets its answer (overshoot policy), charged 0', async () => {
    mockDebitUsd.mockImplementation(() => Promise.reject(new InsufficientTokensError('short', { required: 159, available: 0, trialTokens: 0, paidTokens: 0 })));
    const result = await v1QueryService.query({ principal, channel, question: 'how?', billing: 'flat' });
    expect(result.answer).toBe('Store at half charge.');
    expect(result.usage).toMatchObject({ cost_usd: 0, fee_usd: '0.00' });
    expect(mockRecordSpend).not.toHaveBeenCalled();
  });

  it('tokens (default): unchanged token metering, no flat fee, no fee_usd', async () => {
    const result = await v1QueryService.query({ principal, channel, question: 'how?' });

    expect(mockDebitUsd).not.toHaveBeenCalled();
    expect(mockConsume).toHaveBeenCalledWith('user-1', 1500, 'gpt-4', 'sess-1', 'v1 query on channel col-1', 'key-1');
    expect(result.usage).toEqual({ input_tokens: 1000, output_tokens: 500, cost_usd: 2.37 });
    expect(result.usage).not.toHaveProperty('fee_usd');
  });
});

describe('F13: an x402 payer principal (T3-P3)', () => {
  const payer = { ...principal, authMode: 'x402' as const, keyId: 'x402', publicKeyId: 'x402', ownerUserId: 'user-1' };

  it('flat fee: debitUsd with api_key_id NULL, and no key spend counter', async () => {
    await v1QueryService.query({ principal: payer, channel, question: 'how?', billing: 'flat' });
    expect(mockDebitUsd).toHaveBeenCalledWith('user-1', 50_000, 'v1 collection query col-1', null, null, tx, 'consumption');
    expect(mockRecordSpend).not.toHaveBeenCalled();
  });

  it('metered: consumption attributed to no key, and no key spend counter', async () => {
    await v1QueryService.query({ principal: payer, channel, question: 'how?' });
    const args = mockConsume.mock.calls[0] as unknown[];
    expect(args[5]).toBeUndefined();
    expect(mockRecordSpend).not.toHaveBeenCalled();
  });
});

describe('issue #26: an answered query clears a stale kernel failure', () => {
  const failed = { id: 'col-1', userId: 'user-1', kernelStatus: 'failed' } as unknown as Channel;

  it('kernelStatus failed: one guarded update to created / null', async () => {
    mockChannelUpdate.mockResolvedValue([1]);
    const result = await v1QueryService.query({ principal, channel: failed, question: 'how?' });
    expect(result.answer).toBe('Store at half charge.');
    expect(mockChannelUpdate).toHaveBeenCalledTimes(1);
    expect(mockChannelUpdate).toHaveBeenCalledWith({ kernelStatus: 'created', kernelError: null }, { where: { id: 'col-1', kernelStatus: 'failed' } });
  });

  it.each(['created', undefined])('kernelStatus %p: no update, no DB round-trip', async (kernelStatus) => {
    await v1QueryService.query({ principal, channel: { ...failed, kernelStatus } as unknown as Channel, question: 'how?', billing: 'flat' });
    expect(mockChannelUpdate).not.toHaveBeenCalled();
  });

  it.each(['tokens', 'flat'] as const)('%s: the answer is unchanged when the update throws', async (billing) => {
    const plain = await v1QueryService.query({ principal, channel, question: 'how?', billing });
    mockChannelUpdate.mockRejectedValue(new Error('db down'));
    const cleared = await v1QueryService.query({ principal, channel: failed, question: 'how?', billing });
    expect(mockChannelUpdate).toHaveBeenCalledTimes(1);
    expect(cleared).toEqual(plain);
  });
});
