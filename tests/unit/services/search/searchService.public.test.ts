import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * TC3 (TALKS_COLLECTION_PLAN.md §11.2.3): a search inherits the public collection query
 * unchanged, because it IS one. runSearch drives the real v1QueryService here (its edges mocked as
 * in v1QueryService.public.test): the caller pays the public fee or uses its free allowance, never
 * the owner; one event row; excerpted snippets; and the restriction reaches the chat-copilot call.
 * A private house collection bills its owner the private fee, like any private collection query.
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
jest.mock('../../../../src/services/widget/widgetService', () => ({
  __esModule: true,
  widgetService: {
    getCachedSession: () => Promise.resolve(undefined),
    createChannelSession: () => Promise.resolve({ id: 'sess-new', widgetId: 'v1:talks' }),
    executeQuery: (...a: unknown[]) => mockExecute(...a),
  },
}));
const mockDebitUsd = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/services/billing/tokenTrackingService', () => {
  class InsufficientBalanceError extends Error {}
  return {
    __esModule: true,
    InsufficientBalanceError,
    tokenTrackingService: { debitUsd: (...a: unknown[]) => mockDebitUsd(...a), broadcastBalanceUpdate: () => Promise.resolve() },
  };
});
jest.mock('../../../../src/services/programmaticApiKey/costGovernance', () => ({ __esModule: true, recordSpendInRedis: () => Promise.resolve() }));
const UNIT = { callerKey: 'v1:free:ip:h:20261023', globalKey: 'v1:free:all:20261023' };
const mockConsumeFree = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/services/v1/publicAllowance', () => ({
  __esModule: true,
  consumeFree: (...a: unknown[]) => mockConsumeFree(...a),
  refundFree: () => Promise.resolve(),
}));
const mockRecordEvent = jest.fn<(...a: unknown[]) => Promise<void>>();
jest.mock('../../../../src/services/v1/publicQueryEvents', () => ({ __esModule: true, recordPublicQueryEvent: (...a: unknown[]) => mockRecordEvent(...a) }));

import { runSearch, PreparedSearch } from '../../../../src/services/search/searchService';
import { createTalksAdapter } from '../../../../src/services/search/adapters/talks';
import { PUBLIC_SNIPPET_MAX_CHARS } from '../../../../src/services/v1/v1QueryService';
import type Channel from '../../../../src/db/models/Channel';
import type { ProgrammaticPrincipal } from '../../../../src/types/programmaticApi';

const TALKS = '4282d397-a7f1-4e9f-bd3a-cdb4fc81887f';
const keyed: ProgrammaticPrincipal = {
  keyId: 'key-caller', publicKeyId: 'pub', ownerUserId: 'user-caller', scopes: ['query'], allChannels: false,
  allowedChannelIds: [], rateLimitPerMinute: 60, budgetUsdMicrosPeriod: null,
};
const anon: ProgrammaticPrincipal = { ...keyed, authMode: 'x402', keyId: 'x402', publicKeyId: 'x402', ownerUserId: '' };
const houseOwner: ProgrammaticPrincipal = { ...keyed, keyId: 'key-owner', ownerUserId: 'house-owner' };

/** The facets read is a fake runner: no talk_metadata rows, so no facets. */
const adapter = createTalksAdapter(async () => []);
const prepared = (visibility: 'public' | 'private'): PreparedSearch => ({
  house: { slug: 'talks', collectionId: TALKS, adapter: adapter as never, description: 'Search talks', title: 'Talks', exampleQuestions: [], pagePath: '/talks' },
  collection: { id: TALKS, userId: 'house-owner', kind: 'collection', visibility } as unknown as Channel,
  question: 'What about evals?',
  filters: { conference: 'pycon-us' },
});
const RESTRICTION = { videoIds: ['v-1'], youtubeIds: ['aaaaaaaaaa1'] };
const LONG = `${'word '.repeat(150)}end`;

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.PRICE_QUERY_USD;
  delete process.env.PRICE_PUBLIC_QUERY_USD;
  mockExecute.mockResolvedValue({
    answer: 'Evals first.',
    sources: [{ documentId: 'content_aaaaaaaaaa1_000', title: 'Talk', relevanceScore: 0.9, snippet: LONG }],
    usage: { promptTokens: 10, completionTokens: 5 },
  });
  mockDebitUsd.mockResolvedValue({ usdMicros: 20_000 });
  mockConsumeFree.mockResolvedValue(null);
});

describe('a search of a PUBLIC house collection', () => {
  it('a keyed caller with no allowance pays the public fee itself, never the owner; one paid event; snippets excerpted', async () => {
    const result = await runSearch(prepared('public'), RESTRICTION, keyed, { kind: 'key', ip: '203.0.113.7' });

    expect(mockExecute).toHaveBeenCalledWith(expect.objectContaining({ contentIds: ['v-1', 'aaaaaaaaaa1'], question: 'What about evals?' }));
    expect(mockConsumeFree).toHaveBeenCalledWith({ kind: 'user', userId: 'user-caller' });
    expect(mockDebitUsd).toHaveBeenCalledTimes(1);
    expect(mockDebitUsd.mock.calls[0][0]).toBe('user-caller');
    expect(mockDebitUsd.mock.calls[0][1]).toBe(20_000);
    expect(mockRecordEvent).toHaveBeenCalledWith(expect.objectContaining({ collectionId: TALKS, callerKind: 'key', outcome: 'paid', feeUsdMicros: 20_000 }));
    expect(result.usage.fee_usd).toBe('0.02');
    expect(result.matched).toBe(1);
    expect(result.citations[0].snippet!.length).toBeLessThanOrEqual(PUBLIC_SNIPPET_MAX_CHARS);
  });

  it('a keyed caller within its allowance is answered free: no debit, a free event', async () => {
    mockConsumeFree.mockResolvedValue({ callerKey: 'v1:free:u:user-caller:20261023', globalKey: UNIT.globalKey });
    const result = await runSearch(prepared('public'), RESTRICTION, keyed, { kind: 'key' });
    expect(mockDebitUsd).not.toHaveBeenCalled();
    expect(result.usage).toMatchObject({ fee_usd: '0.00', free: true });
    expect(mockRecordEvent).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'free', feeUsdMicros: 0 }));
  });

  it('a keyless caller on a pre-consumed unit: free, nothing billed, an anon event', async () => {
    const result = await runSearch(prepared('public'), null, anon, { kind: 'anon', ip: '203.0.113.7', freeUnit: UNIT });
    expect(mockExecute.mock.calls[0][0]).not.toHaveProperty('contentIds');
    expect(mockDebitUsd).not.toHaveBeenCalled();
    expect(result.usage.free).toBe(true);
    expect(mockRecordEvent).toHaveBeenCalledWith(expect.objectContaining({ callerKind: 'anon', userId: null, outcome: 'free' }));
  });
});

describe('a search of a PRIVATE house collection (before the lead flips it)', () => {
  it('is a private collection query for its owner: the private fee to the owner, no allowance, no event, whole snippets', async () => {
    const result = await runSearch(prepared('private'), RESTRICTION, houseOwner, { kind: 'key' });
    expect(mockConsumeFree).not.toHaveBeenCalled();
    expect(mockDebitUsd.mock.calls[0][0]).toBe('house-owner');
    expect(mockRecordEvent).not.toHaveBeenCalled();
    expect(result.citations[0].snippet).toBe(LONG);
  });
});
