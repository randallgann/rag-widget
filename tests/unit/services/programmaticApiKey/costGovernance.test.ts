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
import {
  budgetDenialProblem,
  checkIngestBudget,
  checkQueryBudget,
  preGatePriceUsdMicros,
  usdMicrosToLegacyTokens
} from '../../../../src/services/programmaticApiKey/costGovernance';
import { programmaticApiKeyService } from '../../../../src/services/programmaticApiKey/programmaticApiKeyService';
import { microsToUsdCents } from '../../../../src/services/pricing/pricingService';
import { ProgrammaticPrincipal } from '../../../../src/types/programmaticApi';

/** Issue #34: the wallet and the key caps are USD micros; nothing converts to tokens. */

const principal = (overrides: Partial<ProgrammaticPrincipal> = {}): ProgrammaticPrincipal => ({
  keyId: 'db-key-uuid',
  publicKeyId: '0123456789abcdef',
  ownerUserId: 'user-1',
  scopes: ['query', 'read'],
  allChannels: true,
  allowedChannelIds: [],
  rateLimitPerMinute: 60,
  budgetUsdMicrosPeriod: null,
  ...overrides
});

const findByPkMock = User.findByPk as unknown as jest.Mock;
const wallet = (balanceUsdMicros: number, subscriptionStatus = 'active') =>
  findByPkMock.mockReturnValue(Promise.resolve({ id: 'user-1', balanceUsdMicros, subscriptionStatus }));

const ORIGINAL_ENV = { ...process.env };
afterEach(() => { process.env = { ...ORIGINAL_ENV }; });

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
    wallet(1_000_000);
    const result = await checkQueryBudget(principal(), 20_000);
    expect(result).toEqual({ allowed: true, requiredUsdMicros: 20_000, balanceUsdMicros: 1_000_000 });
    // No budget on the key -> no consumption aggregation needed
    expect(consumptionSpy).not.toHaveBeenCalled();
  });

  it('reads the wallet in micros, never the token columns', async () => {
    wallet(1_000_000);
    await checkQueryBudget(principal());
    expect(findByPkMock).toHaveBeenCalledWith('user-1', { attributes: ['id', 'balanceUsdMicros', 'subscriptionStatus'] });
  });

  it('denies when the owner is payment_required (the debt kill switch)', async () => {
    wallet(1_000_000, 'payment_required');
    const result = await checkQueryBudget(principal(), 20_000);
    expect(result).toMatchObject({ allowed: false, reason: 'payment_required' });
  });

  it('denies an empty wallet, with or without a known price', async () => {
    wallet(0);
    expect(await checkQueryBudget(principal())).toMatchObject({ allowed: false, reason: 'wallet_exhausted', requiredUsdMicros: null });
    expect(await checkQueryBudget(principal(), 20_000)).toMatchObject({ allowed: false, reason: 'wallet_exhausted' });
  });

  it('denies a query route when the balance is under the fee, and allows exactly the fee', async () => {
    wallet(19_999);
    expect(await checkQueryBudget(principal(), 20_000)).toMatchObject({ allowed: false, reason: 'wallet_exhausted', balanceUsdMicros: 19_999 });
    wallet(20_000);
    expect((await checkQueryBudget(principal(), 20_000)).allowed).toBe(true);
  });

  it('an ingest route (price unknown) only needs a non-empty wallet', async () => {
    wallet(1);
    expect((await checkQueryBudget(principal(), null)).allowed).toBe(true);
  });

  it('denies when the per-key period budget is used up', async () => {
    wallet(100_000_000);
    consumptionSpy.mockReturnValue(Promise.resolve(5_000_000) as never);
    const result = await checkQueryBudget(principal({ budgetUsdMicrosPeriod: 5_000_000 }));
    expect(result).toMatchObject({ allowed: false, reason: 'key_budget_exhausted' });
    expect(result.detail).toBe("This key's spend cap for the current period ($5.00) is used up.");
  });

  it('denies a query that would push the key over its cap', async () => {
    wallet(100_000_000);
    consumptionSpy.mockReturnValue(Promise.resolve(4_990_000) as never);
    const result = await checkQueryBudget(principal({ budgetUsdMicrosPeriod: 5_000_000 }), 20_000);
    expect(result).toMatchObject({ allowed: false, reason: 'key_budget_exhausted' });
    expect(result.detail).toBe('This costs $0.02; this key has $0.01 of its $5.00 spend cap left this period.');
  });

  it('allows when consumption is under the per-key budget', async () => {
    wallet(100_000_000);
    consumptionSpy.mockReturnValue(Promise.resolve(4_980_000) as never);
    const result = await checkQueryBudget(principal({ budgetUsdMicrosPeriod: 5_000_000 }), 20_000);
    expect(result.allowed).toBe(true);
  });

  it('denies when the owner account is missing', async () => {
    findByPkMock.mockReturnValue(Promise.resolve(null));
    const result = await checkQueryBudget(principal());
    expect(result.allowed).toBe(false);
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

  const ONE_DOLLAR = 1_000_000;

  it('allows when the wallet covers the whole job, exactly', async () => {
    wallet(ONE_DOLLAR);
    expect(await checkIngestBudget(principal(), ONE_DOLLAR)).toEqual({ allowed: true, requiredUsdMicros: ONE_DOLLAR, balanceUsdMicros: ONE_DOLLAR });
  });

  it('denies payment_required owners even with a full wallet', async () => {
    wallet(100_000_000, 'payment_required');
    expect(await checkIngestBudget(principal(), ONE_DOLLAR)).toMatchObject({ allowed: false, reason: 'payment_required' });
  });

  it('denies wallet_exhausted when the wallet is one micro short, carrying both amounts', async () => {
    wallet(ONE_DOLLAR - 1);
    const result = await checkIngestBudget(principal(), ONE_DOLLAR);
    expect(result).toMatchObject({ allowed: false, reason: 'wallet_exhausted', requiredUsdMicros: ONE_DOLLAR, balanceUsdMicros: ONE_DOLLAR - 1 });
  });

  it('denies key_budget_exhausted when the job would push the key over its period budget', async () => {
    wallet(100_000_000);
    consumptionSpy.mockReturnValue(Promise.resolve(4_500_000) as never);
    const result = await checkIngestBudget(principal({ budgetUsdMicrosPeriod: 5_000_000 }), ONE_DOLLAR);
    expect(result).toMatchObject({ allowed: false, reason: 'key_budget_exhausted' });
    expect(result.detail).toContain('$0.50 of its $5.00');
  });

  it('allows a job that exactly fills the key budget', async () => {
    wallet(100_000_000);
    consumptionSpy.mockReturnValue(Promise.resolve(4_000_000) as never);
    expect((await checkIngestBudget(principal({ budgetUsdMicrosPeriod: 5_000_000 }), ONE_DOLLAR)).allowed).toBe(true);
  });

  it('denies when the owner account is missing', async () => {
    findByPkMock.mockReturnValue(Promise.resolve(null));
    expect(await checkIngestBudget(principal(), ONE_DOLLAR)).toMatchObject({ allowed: false, reason: 'payment_required' });
  });
});

describe('budgetDenialProblem (the D1 402s)', () => {
  it("a wallet denial is 'Insufficient balance' with the price, the balance and exact amounts", () => {
    const problem = budgetDenialProblem({ allowed: false, reason: 'wallet_exhausted', requiredUsdMicros: 20_000, balanceUsdMicros: 12_345 });
    expect(problem.status).toBe(402);
    expect(problem.title).toBe('Insufficient balance');
    expect(problem.typeSlug).toBe('insufficient-balance');
    expect(problem.detail).toBe('This costs $0.02; your balance is $0.01.');
    expect(problem.extensions).toEqual({ price_usd: '0.02', balance_usd: '0.012345' });
  });

  it('a price not known yet states only the balance', () => {
    const problem = budgetDenialProblem({ allowed: false, reason: 'wallet_exhausted', requiredUsdMicros: null, balanceUsdMicros: 0 });
    expect(problem.detail).toBe('Your balance is $0.00; top up to continue.');
    expect(problem.extensions).toEqual({ balance_usd: '0.00' });
  });

  it('the debt flag asks for a top-up', () => {
    const problem = budgetDenialProblem({ allowed: false, reason: 'payment_required', requiredUsdMicros: 20_000, balanceUsdMicros: 3_000_000 });
    expect(problem.title).toBe('Insufficient balance');
    expect(problem.detail).toBe('Your account needs a top-up before it can be charged; your balance is $3.00.');
  });

  it("only a real per-key cap is 'Spend cap exceeded'", () => {
    const problem = budgetDenialProblem({ allowed: false, reason: 'key_budget_exhausted', detail: 'cap detail' });
    expect(problem.title).toBe('Spend cap exceeded');
    expect(problem.typeSlug).toBe('spend-cap-exceeded');
    expect(problem.detail).toBe('cap detail');
  });

  it('extensions such as a quote ride along', () => {
    const problem = budgetDenialProblem({ allowed: false, reason: 'wallet_exhausted', requiredUsdMicros: 100_000, balanceUsdMicros: 0 }, { quote_id: 'q1' });
    expect(problem.extensions).toMatchObject({ quote_id: 'q1', price_usd: '0.10' });
  });
});

describe('preGatePriceUsdMicros', () => {
  it.each([
    ['POST', '/v1/query'], ['POST', '/v1/chat'], ['POST', '/v1/collections/c1/query'],
    ['POST', '/query'], ['POST', '/chat'], ['POST', '/collections/c1/query'],
    // TC3: a house-collection search is a query
    ['POST', '/v1/search/talks'], ['POST', '/search/talks']
  ])('%s %s is priced at the flat query fee', (method, path) => {
    delete process.env.PRICE_QUERY_USD;
    expect(preGatePriceUsdMicros(method, path)).toBe(20_000);
  });

  it('follows PRICE_QUERY_USD', () => {
    process.env.PRICE_QUERY_USD = '0.05';
    expect(preGatePriceUsdMicros('POST', '/v1/query')).toBe(50_000);
  });

  it.each([
    ['POST', '/v1/transcribe'], ['POST', '/v1/collections'], ['POST', '/v1/collections/c1/sources'],
    ['POST', '/v1/channels/c1/sources'], ['GET', '/v1/query']
  ])('%s %s has no price before the handler', (method, path) => {
    expect(preGatePriceUsdMicros(method, path)).toBeNull();
  });
});

describe('legacy and display conversions', () => {
  it('usdMicrosToLegacyTokens (deprecated /v1/usage fields): 316 micros per token, rounded down', () => {
    expect(usdMicrosToLegacyTokens(316)).toBe(1);
    expect(usdMicrosToLegacyTokens(315)).toBe(0);
    expect(usdMicrosToLegacyTokens(5_000_000)).toBe(15_822);
    expect(usdMicrosToLegacyTokens(0)).toBe(0);
    expect(usdMicrosToLegacyTokens(-5)).toBe(0);
  });

  it('microsToUsdCents: a balance floors, a price ceils', () => {
    expect(microsToUsdCents(1_234_567, 'down')).toBe('1.23');
    expect(microsToUsdCents(1_234_567, 'up')).toBe('1.24');
    expect(microsToUsdCents(20_000, 'up')).toBe('0.02');
    expect(microsToUsdCents(9_999, 'down')).toBe('0.00');
    expect(microsToUsdCents(5_000_000, 'down')).toBe('5.00');
  });
});
