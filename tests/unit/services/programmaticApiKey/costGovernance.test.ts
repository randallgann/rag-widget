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
import { checkIngestBudget, checkQueryBudget, tokensToUsd, tokensToUsdMicros, usdMicrosToTokens } from '../../../../src/services/programmaticApiKey/costGovernance';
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

describe('usdMicrosToTokens (T1: exact inverse of tokensToUsd, rounded up)', () => {
  it('converts at the default 0.316 USD per 1k tokens, rounding UP', () => {
    expect(usdMicrosToTokens(100_000)).toBe(317); // $0.10 = 316.46 tokens -> 317
    expect(usdMicrosToTokens(316)).toBe(1); // exact multiple stays exact
    expect(usdMicrosToTokens(317)).toBe(2);
    expect(usdMicrosToTokens(1)).toBe(1);
  });

  it('is zero for zero or negative amounts', () => {
    expect(usdMicrosToTokens(0)).toBe(0);
    expect(usdMicrosToTokens(-5)).toBe(0);
  });

  it('never undercharges: the tokens charged are worth at least the price', () => {
    for (const micros of [1, 999, 100_000, 250_000, 1_234_567, 30_000_000]) {
      const tokens = usdMicrosToTokens(micros);
      expect(tokensToUsd(tokens) * 1_000_000).toBeGreaterThanOrEqual(micros - 1000); // tokensToUsd rounds to $0.001
      expect(tokens * 316).toBeGreaterThanOrEqual(micros);
      expect((tokens - 1) * 316).toBeLessThan(micros);
    }
  });

  it('round-trips with tokensToUsd for whole-token prices', () => {
    expect(usdMicrosToTokens(tokensToUsd(1000) * 1_000_000)).toBe(1000);
  });
});

describe('checkIngestBudget (T1: exact check against the job price)', () => {
  let consumptionSpy: ReturnType<typeof jest.spyOn>;

  beforeEach(() => {
    jest.clearAllMocks();
    consumptionSpy = jest.spyOn(programmaticApiKeyService, 'getPeriodConsumption') as ReturnType<typeof jest.spyOn>;
  });

  afterEach(() => {
    consumptionSpy.mockRestore();
  });

  // $1.00 = 3165 tokens at 0.316 USD / 1k
  const ONE_DOLLAR = 1_000_000;

  it('allows when the wallet (paid + trial) covers the whole job', async () => {
    wallet(3000, 165);
    expect(await checkIngestBudget(principal(), ONE_DOLLAR)).toEqual({ allowed: true });
  });

  it('denies payment_required owners even with a full wallet', async () => {
    wallet(1_000_000, 0, 'payment_required');
    expect(await checkIngestBudget(principal(), ONE_DOLLAR)).toMatchObject({ allowed: false, reason: 'payment_required' });
  });

  it('denies wallet_exhausted when the wallet is positive but short, and says by how much', async () => {
    wallet(3000, 164);
    const result = await checkIngestBudget(principal(), ONE_DOLLAR);
    expect(result).toMatchObject({ allowed: false, reason: 'wallet_exhausted' });
    expect(result.detail).toContain('3165 tokens');
    expect(result.detail).toContain('1 more needed');
  });

  it('denies key_budget_exhausted when the job would push the key over its period budget', async () => {
    wallet(1_000_000);
    consumptionSpy.mockReturnValue(Promise.resolve(2000) as never);
    const result = await checkIngestBudget(principal({ tokenBudgetPeriod: 5000 }), ONE_DOLLAR);
    expect(result).toMatchObject({ allowed: false, reason: 'key_budget_exhausted' });
    expect(result.detail).toContain('3000 of its 5000');
  });

  it('allows a job that exactly fills the key budget', async () => {
    wallet(1_000_000);
    consumptionSpy.mockReturnValue(Promise.resolve(1835) as never);
    expect(await checkIngestBudget(principal({ tokenBudgetPeriod: 5000 }), ONE_DOLLAR)).toEqual({ allowed: true });
  });

  it('denies when the owner account is missing', async () => {
    findByPkMock.mockReturnValue(Promise.resolve(null));
    expect(await checkIngestBudget(principal(), ONE_DOLLAR)).toMatchObject({ allowed: false, reason: 'payment_required' });
  });
});

describe('tokensToUsdMicros (issue #25: wallet_usd, rounded down)', () => {
  it('converts at the default 0.316 USD per 1k tokens, rounding DOWN', () => {
    expect(tokensToUsdMicros(1)).toBe(316);
    expect(tokensToUsdMicros(3165)).toBe(1_000_140);
    expect(tokensToUsdMicros(100_000)).toBe(31_600_000);
  });

  it('is zero for zero or negative balances', () => {
    expect(tokensToUsdMicros(0)).toBe(0);
    expect(tokensToUsdMicros(-5)).toBe(0);
  });

  it('pinned against usdMicrosToTokens: a wallet worth its micros affords exactly that price, never more', () => {
    for (const tokens of [1, 317, 3164, 3165, 1_000_000]) {
      const micros = tokensToUsdMicros(tokens);
      expect(usdMicrosToTokens(micros)).toBe(tokens);
      expect(usdMicrosToTokens(micros + 1)).toBe(tokens + 1);
    }
  });
});
