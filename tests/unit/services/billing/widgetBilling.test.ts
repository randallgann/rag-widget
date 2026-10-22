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
jest.mock('../../../../src/services/billing/tokenTrackingService', () => ({ __esModule: true, tokenTrackingService: { chargeFee: (...a: unknown[]) => mockChargeFee(...a) } }));

import {
  ASSISTANT_UNAVAILABLE,
  chargeWidgetAnswer,
  isBillingExemptWidget,
  startOfUtcDay,
  widgetPreflight,
} from '../../../../src/services/billing/widgetBilling';

const OWNER = 'owner-1';
const widget = (dailyCapUsdMicros: number | null = null) => ({ id: 'w1', dailyCapUsdMicros }) as never;

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.PRICE_QUERY_USD;
  mockUserFindByPk.mockResolvedValue({ id: OWNER, balanceUsdMicros: 5_000_000, subscriptionStatus: 'none' });
  mockSum.mockResolvedValue(0);
});

describe('widgetPreflight', () => {
  it("sums today's (UTC) widget_fee rows for this widget", async () => {
    await widgetPreflight(widget(), OWNER);
    const where = (mockSum.mock.calls[0][1] as { where: Record<string, unknown> }).where;
    expect(mockSum.mock.calls[0][0]).toBe('amountUsdMicros');
    expect(where).toMatchObject({ widgetId: 'w1', transactionType: 'widget_fee' });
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

  it('charges $0.02 widget_fee to the owner, keyed on the answer, and never throws', async () => {
    mockChargeFee.mockResolvedValueOnce({ outcome: 'charged' });
    await chargeWidgetAnswer({ id: 'w1' } as never, OWNER, 'widget-message:m1');
    expect(mockChargeFee).toHaveBeenCalledWith(OWNER, {
      feeType: 'widget_fee', usdMicros: 20_000, idempotencyKey: 'widget-message:m1', description: 'Widget chat answer', widgetId: 'w1',
    });
    mockChargeFee.mockRejectedValueOnce(new Error('db down'));
    await expect(chargeWidgetAnswer({ id: 'w1' } as never, OWNER, 'widget-message:m2')).resolves.toBeNull();
  });

  it('a UTC day starts at 00:00Z', () => {
    expect(startOfUtcDay(new Date('2026-10-22T23:59:59-05:00')).toISOString()).toBe('2026-10-23T00:00:00.000Z');
  });
});
