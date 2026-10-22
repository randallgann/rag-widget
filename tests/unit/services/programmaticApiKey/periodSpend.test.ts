import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { Op } from 'sequelize';

/**
 * Per-key period spend must include Transcription API ingest debits (T1-P2 rework,
 * finding 2). Unlike costGovernance.test.ts, getPeriodConsumption is NOT mocked here: the
 * TokenTransaction.sum fake evaluates the real WHERE clause (Op.or / Op.in / Op.ne /
 * Op.gte / Op.lt) against an in-memory ledger, so the aggregate's row selection is what
 * is under test.
 */

type Ledger = { apiKeyId: string; transactionType: string; amountUsdMicros: number; ingestJobId: string | null; createdAt: Date };
const ledger: Ledger[] = [];

type Where = Record<string | symbol, unknown>;
function matches(row: Record<string, unknown>, where: Where): boolean {
  for (const key of Reflect.ownKeys(where)) {
    const cond = where[key as string];
    if (key === Op.or) {
      if (!(cond as Where[]).some(w => matches(row, w))) return false;
      continue;
    }
    const value = row[key as string];
    if (cond !== null && typeof cond === 'object' && !(cond instanceof Date)) {
      const ops = cond as Where;
      for (const op of Reflect.ownKeys(ops)) {
        const arg = ops[op as string];
        if (op === Op.in && !(arg as unknown[]).includes(value)) return false;
        if (op === Op.ne && value === arg) return false;
        if (op === Op.gte && !((value as Date) >= (arg as Date))) return false;
        if (op === Op.lt && !((value as Date) < (arg as Date))) return false;
      }
    } else if (value !== cond) {
      return false;
    }
  }
  return true;
}

jest.mock('../../../../src/db/models/TokenTransaction', () => ({
  __esModule: true,
  default: {
    sum: (field: unknown, opts: unknown) => {
      const where = (opts as { where: Where }).where;
      const hit = ledger.filter(r => matches(r as unknown as Record<string, unknown>, where));
      const column = field as keyof Ledger;
      return Promise.resolve(hit.length ? hit.reduce((s, r) => s + (r[column] as number), 0) : null);
    },
    count: (opts: unknown) => {
      const where = (opts as { where: Where }).where;
      return Promise.resolve(ledger.filter(r => matches(r as unknown as Record<string, unknown>, where)).length);
    },
  },
}));
const mockFindByPk = jest.fn();
jest.mock('../../../../src/db/models/User', () => ({ __esModule: true, default: { findByPk: (...a: unknown[]) => mockFindByPk(...a) } }));
jest.mock('../../../../src/config/db', () => ({ __esModule: true, default: { transaction: jest.fn() } }));
jest.mock('../../../../src/db/models/ProgrammaticApiKey', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/db/models/ApiKeyChannel', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/db/models/ProgrammaticApiKeyAudit', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/db/models/Channel', () => ({ __esModule: true, default: {} }));

let mockRedis: { get: jest.Mock; set: jest.Mock; eval: jest.Mock } | null = null;
jest.mock('../../../../src/config/redis', () => ({ __esModule: true, getRedisClient: () => mockRedis }));

import { programmaticApiKeyService } from '../../../../src/services/programmaticApiKey/programmaticApiKeyService';
import { checkIngestBudget, checkQueryBudget } from '../../../../src/services/programmaticApiKey/costGovernance';
import { ProgrammaticPrincipal } from '../../../../src/types/programmaticApi';

const KEY = 'key-1';
const window = programmaticApiKeyService.getPeriodWindow('current');
const inWindow = new Date(window.start.getTime() + 1000);
// Amounts are USD micros (Issue #34): debits negative, refunds positive.
const add = (transactionType: string, amountUsdMicros: number, o: Partial<Ledger> = {}) =>
  ledger.push({ apiKeyId: KEY, transactionType, amountUsdMicros, ingestJobId: null, createdAt: inWindow, ...o });

const principal = (budgetUsdMicrosPeriod: number | null): ProgrammaticPrincipal => ({
  keyId: KEY, publicKeyId: 'pub', ownerUserId: 'user-1', scopes: ['write'], allChannels: true,
  allowedChannelIds: [], rateLimitPerMinute: 60, budgetUsdMicrosPeriod,
});
const $0_10 = 100_000;

beforeEach(() => {
  ledger.length = 0;
  mockRedis = null;
  mockFindByPk.mockImplementation(() =>
    Promise.resolve({ id: 'user-1', balanceUsdMicros: 1_000_000_000, subscriptionStatus: 'active' }));
});

describe('getPeriodConsumption (authoritative per-key spend)', () => {
  it('counts ingest debits, not just query consumption, in micros', async () => {
    add('ingest', -100_000, { ingestJobId: 'job-1' });
    expect(await programmaticApiKeyService.getPeriodConsumption(KEY, window)).toBe(100_000);
  });

  it('sums mixed query and ingest spend, net of ingest refunds', async () => {
    add('consumption', -20_000);
    add('ingest', -200_000, { ingestJobId: 'job-1' });
    add('refund', 100_000, { ingestJobId: 'job-1' });
    expect(await programmaticApiKeyService.getPeriodConsumption(KEY, window)).toBe(120_000);
  });

  it('ignores non-ingest refunds, purchases, adjustments, other keys and other periods', async () => {
    add('consumption', -50);
    add('refund', 999); // a dashboard refund, not ingest
    add('purchase', 10_000);
    add('adjustment', 40);
    add('ingest', -100_000, { apiKeyId: 'other-key', ingestJobId: 'job-9' });
    add('ingest', -100_000, { ingestJobId: 'job-0', createdAt: new Date(window.start.getTime() - 1000) });
    expect(await programmaticApiKeyService.getPeriodConsumption(KEY, window)).toBe(50);
  });

  it('never goes negative', async () => {
    add('refund', 500, { ingestJobId: 'job-1' });
    expect(await programmaticApiKeyService.getPeriodConsumption(KEY, window)).toBe(0);
  });

  it('keeps query COUNTS consumption-only', async () => {
    add('consumption', -10);
    add('consumption', -20);
    add('ingest', -100_000, { ingestJobId: 'job-1' });
    expect(await programmaticApiKeyService.getPeriodQueryCount(KEY, window)).toBe(2);
  });
});

describe('budget checks see prior ingest spend', () => {
  it('Redis down: a key whose $0.10 budget is spent on ingest is refused the next job (reviewer repro)', async () => {
    add('ingest', -100_000, { ingestJobId: 'job-1' });
    const result = await checkIngestBudget(principal(100_000), $0_10);
    expect(result).toMatchObject({ allowed: false, reason: 'key_budget_exhausted' });
  });

  it('Redis down: the query pre-gate also sees the exhausted budget', async () => {
    add('ingest', -100_000, { ingestJobId: 'job-1' });
    expect(await checkQueryBudget(principal(100_000))).toMatchObject({ allowed: false, reason: 'key_budget_exhausted' });
  });

  it('a refunded ingest gives the budget back', async () => {
    add('ingest', -100_000, { ingestJobId: 'job-1' });
    add('refund', 100_000, { ingestJobId: 'job-1' });
    expect(await checkIngestBudget(principal(100_000), $0_10)).toMatchObject({ allowed: true });
  });

  it('cold Redis counter: reseeds from Postgres INCLUDING ingest spend, then denies', async () => {
    add('consumption', -20_000);
    add('ingest', -100_000, { ingestJobId: 'job-1' });
    mockRedis = { get: jest.fn(() => Promise.resolve(null)), set: jest.fn(() => Promise.resolve('OK')), eval: jest.fn() };

    const result = await checkIngestBudget(principal(150_000), $0_10);

    // Issue #34: the counter is micros, in the new v1:spendusd: namespace
    expect(mockRedis.set).toHaveBeenCalledWith(expect.stringMatching(/^v1:spendusd:key-1:\d{6}$/), '120000', 'EX', 900, 'NX');
    expect(result).toMatchObject({ allowed: false, reason: 'key_budget_exhausted' }); // 120,000 + 100,000 > 150,000
  });
});
