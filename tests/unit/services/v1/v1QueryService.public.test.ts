import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * TC1: a query on a PUBLIC collection (TALKS_COLLECTION_PLAN.md §8). The caller is billed the
 * public fee or uses its free allowance, never the owner; session_id is refused; snippets are
 * excerpts; every outcome writes one event. Private collections are unchanged.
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
jest.mock('../../../../src/db/models/Channel', () => ({ __esModule: true, default: { update: () => Promise.resolve([0]) } }));
jest.mock('../../../../src/db/models/Video', () => ({ __esModule: true, default: { findAll: () => Promise.resolve([]) } }));

const mockExecute = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockGetCachedSession = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/services/widget/widgetService', () => ({
  __esModule: true,
  widgetService: {
    getCachedSession: (...a: unknown[]) => mockGetCachedSession(...a),
    createChannelSession: () => Promise.resolve({ id: 'sess-new', widgetId: 'v1:col-pub' }),
    executeQuery: (...a: unknown[]) => mockExecute(...a),
  },
}));

const mockDebitUsd = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/services/billing/tokenTrackingService', () => {
  class InsufficientBalanceError extends Error {}
  return {
    __esModule: true,
    InsufficientBalanceError,
    tokenTrackingService: {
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

const UNIT = { callerKey: 'v1:free:ip:h:20261021', globalKey: 'v1:free:all:20261021' };
const mockConsumeFree = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockRefundFree = jest.fn<(...a: unknown[]) => Promise<void>>();
jest.mock('../../../../src/services/v1/publicAllowance', () => ({
  __esModule: true,
  consumeFree: (...a: unknown[]) => mockConsumeFree(...a),
  refundFree: (...a: unknown[]) => mockRefundFree(...a),
}));
const mockRecordEvent = jest.fn<(...a: unknown[]) => Promise<void>>();
jest.mock('../../../../src/services/v1/publicQueryEvents', () => ({
  __esModule: true,
  recordPublicQueryEvent: (...a: unknown[]) => mockRecordEvent(...a),
}));

import { v1QueryService, capSnippet, PUBLIC_SNIPPET_MAX_CHARS } from '../../../../src/services/v1/v1QueryService';
import { InsufficientBalanceError } from '../../../../src/services/billing/tokenTrackingService';
import { ProblemError } from '../../../../src/api/middlewares/problemDetails';
import type Channel from '../../../../src/db/models/Channel';
import type { ProgrammaticPrincipal } from '../../../../src/types/programmaticApi';

// The caller (user-caller) is not the owner (house-owner).
const keyed: ProgrammaticPrincipal = {
  keyId: 'key-caller', publicKeyId: 'pub', ownerUserId: 'user-caller', scopes: ['query'], allChannels: false,
  allowedChannelIds: [], rateLimitPerMinute: 60, budgetUsdMicrosPeriod: null,
};
const payer: ProgrammaticPrincipal = { ...keyed, authMode: 'x402', keyId: 'x402', publicKeyId: 'x402', ownerUserId: 'user-payer' };
const anon: ProgrammaticPrincipal = { ...keyed, authMode: 'x402', keyId: 'x402', publicKeyId: 'x402', ownerUserId: '' };
const pub = { id: 'col-pub', userId: 'house-owner', kind: 'collection', visibility: 'public' } as unknown as Channel;
const priv = { id: 'col-priv', userId: 'house-owner', kind: 'collection', visibility: 'private' } as unknown as Channel;

const LONG = `${'word '.repeat(150)}end`; // 753 characters
const answer = (snippet = 'A passage long enough to be cited as a substantive snippet here.') => ({
  answer: 'Use streaming.',
  sources: [{ documentId: 'content_abcdefghijk_000', title: 'Talk', relevanceScore: 0.9, snippet }],
  usage: { promptTokens: 1000, completionTokens: 500 },
});

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.PRICE_QUERY_USD;
  delete process.env.PRICE_PUBLIC_QUERY_USD;
  mockExecute.mockResolvedValue(answer());
  mockGetCachedSession.mockResolvedValue(undefined);
  mockDebitUsd.mockResolvedValue({ usdMicros: 20_000, alreadyDebited: false });
  mockConsumeFree.mockResolvedValue(null);
  mockRefundFree.mockResolvedValue(undefined);
  mockRecordEvent.mockResolvedValue(undefined);
});

describe('keyed caller on a public collection', () => {
  it('a free unit: nothing is debited, fee_usd "0.00", free: true, one free event with the key fields', async () => {
    mockConsumeFree.mockResolvedValue({ callerKey: 'v1:free:u:user-caller:20261021', globalKey: 'v1:free:all:20261021' });
    const result = await v1QueryService.query({ principal: keyed, channel: pub, question: 'q', route: 'collection', caller: { kind: 'key', ip: '203.0.113.7' } });

    expect(mockConsumeFree).toHaveBeenCalledWith({ kind: 'user', userId: 'user-caller' });
    expect(mockDebitUsd).not.toHaveBeenCalled();
    expect(mockRecordSpend).not.toHaveBeenCalled();
    expect(result.usage).toEqual({ input_tokens: 1000, output_tokens: 500, cost_usd: 0, fee_usd: '0.00', free: true });
    expect(mockRecordEvent).toHaveBeenCalledTimes(1);
    expect(mockRecordEvent).toHaveBeenCalledWith({
      collectionId: 'col-pub', callerKind: 'key', userId: 'user-caller', apiKeyId: 'key-caller', payerAddress: null,
      ip: '203.0.113.7', outcome: 'free', feeUsdMicros: 0, x402PaymentId: null,
    });
  });

  it('no allowance left: the CALLER is debited $0.02, the owner never; a paid event', async () => {
    const result = await v1QueryService.query({ principal: keyed, channel: pub, question: 'q', route: 'collection', caller: { kind: 'key' } });

    expect(mockDebitUsd).toHaveBeenCalledTimes(1);
    expect(mockDebitUsd).toHaveBeenCalledWith('user-caller', 20_000, 'v1 collection query col-pub', 'key-caller', null, tx, 'consumption');
    expect(mockDebitUsd.mock.calls.some(c => c[0] === 'house-owner')).toBe(false);
    expect(mockRecordSpend).toHaveBeenCalledWith('key-caller', 20_000); // exact micros (Issue #34)
    expect(result.usage).toEqual({ input_tokens: 1000, output_tokens: 500, cost_usd: 0.02, fee_usd: '0.02' });
    expect(result.usage).not.toHaveProperty('free');
    expect(mockRecordEvent).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'paid', feeUsdMicros: 20_000, userId: 'user-caller' }));
  });

  it('follows PRICE_PUBLIC_QUERY_USD, and PRICE_QUERY_USD does not move it', async () => {
    process.env.PRICE_PUBLIC_QUERY_USD = '0.03';
    process.env.PRICE_QUERY_USD = '0.09';
    const result = await v1QueryService.query({ principal: keyed, channel: pub, question: 'q', route: 'collection' });
    expect(mockDebitUsd).toHaveBeenCalledWith('user-caller', 30_000, expect.any(String), 'key-caller', null, tx, 'consumption');
    expect(result.usage.fee_usd).toBe('0.03');
  });

  it('a wallet that cannot cover it: answered, charged 0, an uncharged event', async () => {
    mockDebitUsd.mockRejectedValue(new InsufficientBalanceError({ requiredUsdMicros: 20_000, balanceUsdMicros: 0, paymentRequired: false }));
    const result = await v1QueryService.query({ principal: keyed, channel: pub, question: 'q', route: 'collection' });
    expect(result.answer).toBe('Use streaming.');
    expect(result.usage).toMatchObject({ cost_usd: 0, fee_usd: '0.00' });
    expect(mockRecordEvent).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'uncharged', feeUsdMicros: 0 }));
  });

  it('without a caller the principal decides: a key consumes from its account', async () => {
    await v1QueryService.query({ principal: keyed, channel: pub, question: 'q', route: 'collection' });
    expect(mockConsumeFree).toHaveBeenCalledWith({ kind: 'user', userId: 'user-caller' });
    expect(mockRecordEvent).toHaveBeenCalledWith(expect.objectContaining({ callerKind: 'key' }));
  });

  it('the owner querying its own public collection follows the public rules (D3)', async () => {
    const owner = { ...keyed, ownerUserId: 'house-owner', keyId: 'key-house' };
    await v1QueryService.query({ principal: owner, channel: pub, question: 'q', route: 'collection' });
    expect(mockConsumeFree).toHaveBeenCalledWith({ kind: 'user', userId: 'house-owner' });
    expect(mockDebitUsd).toHaveBeenCalledWith('house-owner', 20_000, expect.any(String), 'key-house', null, tx, 'consumption');
  });
});

describe('x402 callers on a public collection', () => {
  it('a signed payer always pays: no allowance, debits the payer 20_000, a paid event with the payment', async () => {
    const result = await v1QueryService.query({
      principal: payer, channel: pub, question: 'q', route: 'collection',
      caller: { kind: 'payer', ip: '198.51.100.2', payerAddress: '0xabc', x402PaymentId: 'pay-1' },
    });
    expect(mockConsumeFree).not.toHaveBeenCalled();
    expect(mockDebitUsd).toHaveBeenCalledWith('user-payer', 20_000, 'v1 collection query col-pub', null, null, tx, 'consumption');
    expect(mockRecordSpend).not.toHaveBeenCalled();
    expect(result.usage.fee_usd).toBe('0.02');
    expect(mockRecordEvent).toHaveBeenCalledWith({
      collectionId: 'col-pub', callerKind: 'payer', userId: 'user-payer', apiKeyId: null, payerAddress: '0xabc',
      ip: '198.51.100.2', outcome: 'paid', feeUsdMicros: 20_000, x402PaymentId: 'pay-1',
    });
  });

  it('an anonymous caller with its pre-consumed unit: nothing billed, free, an anon event', async () => {
    const result = await v1QueryService.query({
      principal: anon, channel: pub, question: 'q', route: 'collection', caller: { kind: 'anon', ip: '198.51.100.9', freeUnit: UNIT },
    });
    expect(mockConsumeFree).not.toHaveBeenCalled();
    expect(mockDebitUsd).not.toHaveBeenCalled();
    expect(result.usage).toMatchObject({ fee_usd: '0.00', free: true, cost_usd: 0 });
    expect(mockRecordEvent).toHaveBeenCalledWith(expect.objectContaining({ callerKind: 'anon', userId: null, apiKeyId: null, outcome: 'free', ip: '198.51.100.9' }));
    expect(mockRefundFree).not.toHaveBeenCalled();
  });
});

describe('a failed query on a public collection', () => {
  it('refunds the pre-consumed unit, writes a failed event, and rethrows', async () => {
    mockExecute.mockRejectedValue(new Error('kernel down'));
    await expect(v1QueryService.query({
      principal: anon, channel: pub, question: 'q', route: 'collection', caller: { kind: 'anon', ip: '198.51.100.9', freeUnit: UNIT },
    })).rejects.toThrow('kernel down');
    expect(mockRefundFree).toHaveBeenCalledWith(UNIT);
    expect(mockRecordEvent).toHaveBeenCalledTimes(1);
    expect(mockRecordEvent).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'failed', feeUsdMicros: 0, callerKind: 'anon' }));
    expect(mockDebitUsd).not.toHaveBeenCalled();
  });

  it('a keyed failure consumed nothing and refunds nothing, but is recorded', async () => {
    mockExecute.mockRejectedValue(new Error('kernel down'));
    await expect(v1QueryService.query({ principal: keyed, channel: pub, question: 'q', route: 'collection' })).rejects.toThrow('kernel down');
    expect(mockConsumeFree).not.toHaveBeenCalled();
    expect(mockRefundFree).not.toHaveBeenCalled();
    expect(mockRecordEvent).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'failed', callerKind: 'key' }));
  });

  it('an event write failure never fails the answer', async () => {
    mockRecordEvent.mockRejectedValue(new Error('insert failed'));
    const result = await v1QueryService.query({ principal: keyed, channel: pub, question: 'q', route: 'collection' });
    expect(result.answer).toBe('Use streaming.');
  });
});

describe('sessions (D5)', () => {
  it('a supplied session_id on a public collection is a 400 before anything runs', async () => {
    const error = await v1QueryService.query({ principal: keyed, channel: pub, question: 'q', sessionId: 'sess-of-someone', route: 'collection' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProblemError);
    expect((error as ProblemError).status).toBe(400);
    expect((error as ProblemError).message).toContain('session_id is not supported on public collections');
    expect(mockGetCachedSession).not.toHaveBeenCalled();
    expect(mockExecute).not.toHaveBeenCalled();
    expect(mockRecordEvent).not.toHaveBeenCalled();
  });

  it('a public answer still returns its new session_id', async () => {
    const result = await v1QueryService.query({ principal: keyed, channel: pub, question: 'q', route: 'collection' });
    expect(result.session_id).toBe('sess-new');
  });

  it('a private collection still reuses its session', async () => {
    mockGetCachedSession.mockResolvedValue({ id: 'sess-mine', widgetId: 'v1:col-priv' });
    const result = await v1QueryService.query({ principal: keyed, channel: priv, question: 'q', sessionId: 'sess-mine', route: 'collection' });
    expect(result.session_id).toBe('sess-mine');
  });
});

describe('private collections are unchanged', () => {
  it('the owner is debited the private fee ($0.02, Issue #16), no allowance, no event', async () => {
    const result = await v1QueryService.query({ principal: keyed, channel: priv, question: 'q', route: 'collection', caller: { kind: 'key', ip: '203.0.113.7' } });
    expect(mockDebitUsd).toHaveBeenCalledWith('house-owner', 20_000, 'v1 collection query col-priv', 'key-caller', null, tx, 'consumption');
    expect(mockConsumeFree).not.toHaveBeenCalled();
    expect(mockRecordEvent).not.toHaveBeenCalled();
    expect(result.usage).toEqual({ input_tokens: 1000, output_tokens: 500, cost_usd: 0.02, fee_usd: '0.02' });
  });

  it('follows PRICE_QUERY_USD, and PRICE_PUBLIC_QUERY_USD does not move it', async () => {
    process.env.PRICE_QUERY_USD = '0.05';
    process.env.PRICE_PUBLIC_QUERY_USD = '0.03';
    await v1QueryService.query({ principal: keyed, channel: priv, question: 'q', route: 'collection' });
    expect(mockDebitUsd).toHaveBeenCalledWith('house-owner', 50_000, expect.any(String), 'key-caller', null, tx, 'consumption');
  });

  it('a private collection cites whole passages', async () => {
    mockExecute.mockResolvedValue(answer(LONG));
    const result = await v1QueryService.query({ principal: keyed, channel: priv, question: 'q', route: 'collection' });
    expect(result.citations[0].snippet).toBe(LONG);
  });
});

describe('Issue #16 D4: the channel route (/v1/query, /v1/chat) on the owner\'s own public collection', () => {
  const owner: ProgrammaticPrincipal = { ...keyed, ownerUserId: 'house-owner', keyId: 'key-house' };

  it('the private fee to the owner, session_id accepted, no allowance, no event', async () => {
    mockGetCachedSession.mockResolvedValue({ id: 'sess-mine', widgetId: 'v1:col-pub' });
    process.env.PRICE_PUBLIC_QUERY_USD = '0.03'; // the public knob does not apply here
    const result = await v1QueryService.query({ principal: owner, channel: pub, question: 'q', sessionId: 'sess-mine' });
    expect(result.session_id).toBe('sess-mine');
    expect(mockDebitUsd).toHaveBeenCalledTimes(1);
    expect(mockDebitUsd).toHaveBeenCalledWith('house-owner', 20_000, 'v1 collection query col-pub', 'key-house', null, tx, 'consumption');
    expect(mockConsumeFree).not.toHaveBeenCalled();
    expect(mockRecordEvent).not.toHaveBeenCalled();
    expect(result.usage).toEqual({ input_tokens: 1000, output_tokens: 500, cost_usd: 0.02, fee_usd: '0.02' });
  });

  it('a failure there refunds nothing and records nothing', async () => {
    mockExecute.mockRejectedValue(new Error('kernel down'));
    await expect(v1QueryService.query({ principal: owner, channel: pub, question: 'q' })).rejects.toThrow('kernel down');
    expect(mockRefundFree).not.toHaveBeenCalled();
    expect(mockRecordEvent).not.toHaveBeenCalled();
  });
});

describe('excerpts (D6)', () => {
  it('a public collection cuts each snippet to at most 400 characters at a word boundary, with "…"', async () => {
    mockExecute.mockResolvedValue(answer(LONG));
    const result = await v1QueryService.query({ principal: keyed, channel: pub, question: 'q', route: 'collection' });
    const snippet = result.citations[0].snippet!;
    expect(snippet.length).toBeLessThanOrEqual(PUBLIC_SNIPPET_MAX_CHARS);
    expect(snippet.endsWith('word…')).toBe(true);
    expect(LONG.startsWith(snippet.slice(0, -1))).toBe(true);
  });

  it('a short public snippet is untouched', async () => {
    const result = await v1QueryService.query({ principal: keyed, channel: pub, question: 'q', route: 'collection' });
    expect(result.citations[0].snippet).toBe('A passage long enough to be cited as a substantive snippet here.');
  });

  it.each([
    ['exactly the limit', 'x'.repeat(400), 'x'.repeat(400)],
    ['one over, no space: a hard cut', 'x'.repeat(401), `${'x'.repeat(399)}…`],
    ['cut at the last space', `${'a'.repeat(395)} bbbbbbbbbb`, `${'a'.repeat(395)}…`],
  ])('capSnippet: %s', (_label, input, expected) => {
    expect(capSnippet(input)).toBe(expected);
    expect(capSnippet(input).length).toBeLessThanOrEqual(400);
  });
});
