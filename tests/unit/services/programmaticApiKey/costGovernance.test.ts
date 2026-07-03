import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';

jest.mock('../../../../src/db/models/User', () => ({
  __esModule: true,
  default: { findByPk: jest.fn() }
}));
jest.mock('../../../../src/config/db', () => ({
  __esModule: true,
  default: { transaction: jest.fn() }
}));
jest.mock('../../../../src/db/models/ProgrammaticApiKey', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/db/models/ApiKeyChannel', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/db/models/ProgrammaticApiKeyAudit', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/db/models/TokenTransaction', () => ({ __esModule: true, default: { sum: jest.fn() } }));
jest.mock('../../../../src/db/models/Channel', () => ({ __esModule: true, default: {} }));

import User from '../../../../src/db/models/User';
import { checkQueryBudget, tokensToUsd } from '../../../../src/services/programmaticApiKey/costGovernance';
import { programmaticApiKeyService } from '../../../../src/services/programmaticApiKey/programmaticApiKeyService';
import { ProgrammaticPrincipal } from '../../../../src/types/programmaticApi';

const principal = (overrides: Partial<ProgrammaticPrincipal> = {}): ProgrammaticPrincipal => ({
  keyId: 'db-key-uuid',
  publicKeyId: '0123456789abcdef',
  ownerUserId: 'user-1',
  scopes: ['query', 'read'],
  allChannels: true,
  allowedChannelIds: [],
  rateLimitPerMinute: 60,
  tokenBudgetPeriod: null,
  ...overrides
});

const findByPkMock = User.findByPk as unknown as jest.Mock;
const wallet = (tokenBalance: number, trialTokensRemaining = 0, subscriptionStatus = 'active') =>
  findByPkMock.mockReturnValue(Promise.resolve({ id: 'user-1', tokenBalance, trialTokensRemaining, subscriptionStatus }));

describe('checkQueryBudget (B5 pre-check)', () => {
  let consumptionSpy: ReturnType<typeof jest.spyOn>;

  beforeEach(() => {
    jest.clearAllMocks();
    consumptionSpy = jest.spyOn(programmaticApiKeyService, 'getPeriodConsumption') as ReturnType<typeof jest.spyOn>;
  });

  afterEach(() => {
    consumptionSpy.mockRestore();
  });

  it('allows a funded account with no per-key budget', async () => {
    wallet(1000);
    const result = await checkQueryBudget(principal());
    expect(result.allowed).toBe(true);
    // No budget on the key -> no consumption aggregation needed
    expect(consumptionSpy).not.toHaveBeenCalled();
  });

  it('denies when the owner is payment_required (token-debt kill switch)', async () => {
    wallet(1000, 0, 'payment_required');
    const result = await checkQueryBudget(principal());
    expect(result).toMatchObject({ allowed: false, reason: 'payment_required' });
  });

  it('denies when the wallet (paid + trial) is exhausted', async () => {
    wallet(0, 0);
    const result = await checkQueryBudget(principal());
    expect(result).toMatchObject({ allowed: false, reason: 'wallet_exhausted' });
  });

  it('counts trial tokens as wallet headroom', async () => {
    wallet(0, 500);
    const result = await checkQueryBudget(principal());
    expect(result.allowed).toBe(true);
  });

  it('denies when the per-key period budget is exhausted', async () => {
    wallet(100000);
    consumptionSpy.mockReturnValue(Promise.resolve(5000) as never);
    const result = await checkQueryBudget(principal({ tokenBudgetPeriod: 5000 }));
    expect(result).toMatchObject({ allowed: false, reason: 'key_budget_exhausted' });
  });

  it('allows when consumption is under the per-key budget', async () => {
    wallet(100000);
    consumptionSpy.mockReturnValue(Promise.resolve(4999) as never);
    const result = await checkQueryBudget(principal({ tokenBudgetPeriod: 5000 }));
    expect(result.allowed).toBe(true);
  });

  it('denies when the owner account is missing', async () => {
    findByPkMock.mockReturnValue(Promise.resolve(null));
    const result = await checkQueryBudget(principal());
    expect(result.allowed).toBe(false);
  });
});

describe('tokensToUsd', () => {
  it('derives USD from native tokens (default $0.316 per 1k tokens)', () => {
    expect(tokensToUsd(0)).toBe(0);
    expect(tokensToUsd(1000)).toBeCloseTo(0.316, 6);
    expect(tokensToUsd(250000)).toBeCloseTo(79, 3);
  });
});
