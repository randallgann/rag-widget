import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * Issue #34 D6 / P3-R7: the widget pre-flight. The owner's balance must cover one answer ($0.02)
 * and the widget's spend today (UTC) plus that answer must stay within its cap ($1.00 unless set):
 * exactly at the cap answers, the next is refused. Demo widgets are exempt.
 */

type AsyncFn = (...a: unknown[]) => Promise<unknown>;

const mockUserFindByPk = jest.fn<AsyncFn>();
jest.mock('../../../../src/db/models/User', () => ({ __esModule: true, default: { findByPk: (...a: unknown[]) => mockUserFindByPk(...a) } }));
const mockSum = jest.fn<AsyncFn>();
jest.mock('../../../../src/db/models/TokenTransaction', () => ({ __esModule: true, default: { sum: (...a: unknown[]) => mockSum(...a) } }));
jest.mock('../../../../src/db/models/Widget', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/config/logger', () => ({ __esModule: true, logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
const mockChargeFee = jest.fn<AsyncFn>();
const mockRelease = jest.fn<AsyncFn>();
jest.mock('../../../../src/services/billing/tokenTrackingService', () => ({
  __esModule: true,
  tokenTrackingService: { chargeFee: (...a: unknown[]) => mockChargeFee(...a), releaseWidgetFee: (...a: unknown[]) => mockRelease(...a) },
}));

import {
  ASSISTANT_UNAVAILABLE,
  chargeWidgetAnswer,
  isBillingExemptWidget,
  releaseWidgetAnswer,
  startOfUtcDay,
  widgetPreflight,
  widgetSpendStatus,
} from '../../../../src/services/billing/widgetBilling';

const OWNER = 'owner-1';
const widget = (dailyCapUsdMicros: number | null = null) => ({ id: 'w1', dailyCapUsdMicros }) as never;

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.PRICE_QUERY_USD;
  mockUserFindByPk.mockResolvedValue({ id: OWNER, balanceUsdMicros: 5_000_000, subscriptionStatus: 'none' });
  mockSum.mockResolvedValue(0);
  mockChargeFee.mockResolvedValue({ outcome: 'charged', usdMicros: 20_000 });
  mockRelease.mockResolvedValue(true);
});

describe('widgetPreflight', () => {
  it("sums today's (UTC) widget_fee and refund rows for this widget (the net, R19)", async () => {
    await widgetPreflight(widget(), OWNER);
    const where = (mockSum.mock.calls[0][1] as { where: Record<string, unknown> }).where;
    expect(mockSum.mock.calls[0][0]).toBe('amountUsdMicros');
    expect(where).toMatchObject({ widgetId: 'w1', transactionType: ['widget_fee', 'refund'] });
  });

  it('R19: a pass RESERVES the fee: one capped widget_fee debit under the owner lock, keyed per request', async () => {
    const result = await widgetPreflight(widget(), OWNER);
    expect(result).toMatchObject({ ok: true, key: expect.stringMatching(/^widget-answer:/) });
    expect(mockChargeFee).toHaveBeenCalledWith(OWNER, expect.objectContaining({
      feeType: 'widget_fee', usdMicros: 20_000, widgetId: 'w1', idempotencyKey: result.key,
      capUsdMicros: 1_000_000, capSince: startOfUtcDay(), refuseWhenPaymentRequired: true,
    }));
  });

  it.each([
    ['cap_reached', 'daily_cap'],
    ['insufficient', 'balance_empty'],
    ['payment_required', 'balance_empty'],
  ])('R19: the locked check refusing (%s) reserves nothing and pauses (%s)', async (outcome, reason) => {
    mockChargeFee.mockResolvedValue({ outcome });
    const result = await widgetPreflight(widget(), OWNER);
    expect(result).toMatchObject({ ok: false, reason });
    expect(result.key).toBeUndefined();
  });

  it.each([[990_000, 0], [980_000, 1], [1_000_000, 0]])(
    'R19: from %p spent, 100 concurrent requests reserve %p more and never pass $1.00',
    async (start, more) => {
      let spent = start;
      mockSum.mockImplementation(() => Promise.resolve(-spent));
      mockChargeFee.mockImplementation(async () => { spent += 20_000; return { outcome: 'charged' }; });
      const gates = await Promise.all(Array.from({ length: 100 }, () => widgetPreflight(widget(), OWNER)));
      expect(gates.filter(g => g.ok)).toHaveLength(more);
      expect(spent).toBe(start + more * 20_000);
    }
  );

  it('a short balance answers nothing and debits nothing', async () => {
    mockUserFindByPk.mockResolvedValue({ id: OWNER, balanceUsdMicros: 10_000, subscriptionStatus: 'none' });
    expect(await widgetPreflight(widget(), OWNER)).toMatchObject({ ok: false, reason: 'balance_empty' });
    expect(mockChargeFee).not.toHaveBeenCalled();
  });

  it("widgetSpendStatus (the creator's view) never reserves", async () => {
    expect(await widgetSpendStatus(widget(), OWNER)).toMatchObject({ ok: true });
    expect(mockChargeFee).not.toHaveBeenCalled();
  });

  it('exactly at the default $1.00 cap still answers; the next answer is refused', async () => {
    mockSum.mockResolvedValue(-980_000);
    expect(await widgetPreflight(widget(), OWNER)).toMatchObject({ ok: true, capUsdMicros: 1_000_000, spentTodayUsdMicros: 980_000 });
    mockSum.mockResolvedValue(-1_000_000);
    expect(await widgetPreflight(widget(), OWNER)).toMatchObject({ ok: false, reason: 'daily_cap' });
  });

  it("a widget's own cap replaces the default", async () => {
    mockSum.mockResolvedValue(-1_000_000);
    expect(await widgetPreflight(widget(2_500_000), OWNER)).toMatchObject({ ok: true, capUsdMicros: 2_500_000 });
  });

  it('an owner who cannot pay one answer is paused as balance_empty', async () => {
    mockUserFindByPk.mockResolvedValue({ id: OWNER, balanceUsdMicros: 19_999, subscriptionStatus: 'none' });
    expect(await widgetPreflight(widget(), OWNER)).toMatchObject({ ok: false, reason: 'balance_empty' });
  });

  it('payment_required pauses the widget even with funds', async () => {
    mockUserFindByPk.mockResolvedValue({ id: OWNER, balanceUsdMicros: 5_000_000, subscriptionStatus: 'payment_required' });
    expect(await widgetPreflight(widget(), OWNER)).toMatchObject({ ok: false, reason: 'balance_empty' });
  });
});

describe('the rest', () => {
  it('demo widgets (is_demo, or the demo account) are exempt', () => {
    expect(isBillingExemptWidget({ isDemo: true, userId: OWNER } as never, OWNER)).toBe(true);
    expect(isBillingExemptWidget({ isDemo: false, userId: '00000000-0000-0000-0000-000000000001' } as never, null)).toBe(true);
    expect(isBillingExemptWidget({ isDemo: false, userId: OWNER } as never, OWNER)).toBe(false);
  });

  it('the visitor line has no billing words', () => {
    expect(ASSISTANT_UNAVAILABLE).toEqual({ status: 'error', code: 'assistant_unavailable', message: 'This assistant is unavailable right now.' });
    expect(ASSISTANT_UNAVAILABLE.message).not.toMatch(/balance|cap|credit|\$|pay|billing/i);
  });

  it('R19: a delivered answer keeps its reservation; nothing is charged again', async () => {
    await expect(chargeWidgetAnswer({ id: 'w1' } as never, OWNER, 'widget-answer:a')).resolves.toBeNull();
    expect(mockChargeFee).not.toHaveBeenCalled();
    expect(mockRelease).not.toHaveBeenCalled();
  });

  it('R19: an undelivered answer releases its reservation, and never throws', async () => {
    await expect(releaseWidgetAnswer({ id: 'w1' } as never, OWNER, 'widget-answer:a', 'error')).resolves.toBe(true);
    expect(mockRelease).toHaveBeenCalledWith(OWNER, 'w1', 'widget-answer:a', 'error');
    mockRelease.mockRejectedValueOnce(new Error('db down'));
    await expect(releaseWidgetAnswer({ id: 'w1' } as never, OWNER, 'widget-answer:b', 'error')).resolves.toBe(false);
  });

  it('a UTC day starts at 00:00Z', () => {
    expect(startOfUtcDay(new Date('2026-10-22T23:59:59-05:00')).toISOString()).toBe('2026-10-23T00:00:00.000Z');
  });
});
