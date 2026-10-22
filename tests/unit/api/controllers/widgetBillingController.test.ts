import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { Request, Response, NextFunction } from 'express';

/**
 * Issue #34 D6/Q4: a widget's spending for its owner. GET shows the cap ($1.00 default), today's
 * spend and whether it is paused (the public widget's own pre-flight); PUT sets the cap in dollars
 * (at least one answer's fee, no maximum) or null for the default. Only the owner may do either.
 */

type AsyncFn = (...a: unknown[]) => Promise<unknown>;

const mockGetUser = jest.fn<AsyncFn>();
jest.mock('../../../../src/services/userService', () => ({ __esModule: true, userService: { getUserByAuth0Id: (...a: unknown[]) => mockGetUser(...a) } }));
const mockWidgetFindByPk = jest.fn<AsyncFn>();
jest.mock('../../../../src/db/models/Widget', () => ({ __esModule: true, default: { findByPk: (...a: unknown[]) => mockWidgetFindByPk(...a) } }));
jest.mock('../../../../src/db/models/Channel', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/config/logger', () => ({ __esModule: true, logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
const mockPreflight = jest.fn<AsyncFn>();
jest.mock('../../../../src/services/billing/widgetBilling', () => ({
  __esModule: true,
  DEFAULT_WIDGET_DAILY_CAP_USD_MICROS: 1_000_000,
  isBillingExemptWidget: (w: { isDemo?: boolean }) => Boolean(w.isDemo),
  widgetFeeUsdMicros: () => 20_000,
  widgetSpendStatus: (...a: unknown[]) => mockPreflight(...a),
}));

import { getWidgetBilling, updateWidgetBilling } from '../../../../src/api/controllers/widgetBillingController';

function widgetRow(overrides: Record<string, unknown> = {}) {
  const row: Record<string, unknown> & { update: jest.Mock } = {
    id: 'w1', userId: 'user-1', isDemo: false, dailyCapUsdMicros: null, channel: null,
    update: jest.fn((patch: unknown) => { Object.assign(row, patch); return Promise.resolve(row); }),
    ...overrides,
  };
  return row;
}

async function call(handler: typeof getWidgetBilling, body?: unknown) {
  const req = { user: { userId: 'auth0|u' }, params: { id: 'w1' }, body } as unknown as Request;
  const json = jest.fn();
  const status = jest.fn(() => ({ json }));
  await handler(req, { status } as unknown as Response, jest.fn() as unknown as NextFunction);
  return { status, body: json.mock.calls[0]?.[0] as { status: string; message?: string; data?: Record<string, unknown> } };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue({ id: 'user-1' });
  mockWidgetFindByPk.mockResolvedValue(widgetRow());
  mockPreflight.mockResolvedValue({ ok: true, capUsdMicros: 1_000_000, spentTodayUsdMicros: 140_000 });
});

describe('GET /api/widgets/:id/billing', () => {
  it('shows the default cap, today\'s spend and that it answers', async () => {
    const { status, body } = await call(getWidgetBilling);
    expect(status).toHaveBeenCalledWith(200);
    expect(body.data).toEqual({
      exempt: false, feeUsd: '0.02', dailyCapUsd: null, effectiveDailyCapUsd: '1.00', defaultDailyCapUsd: '1.00', spentTodayUsd: '0.14', paused: null,
    });
  });

  it('a paused widget says why', async () => {
    mockPreflight.mockResolvedValue({ ok: false, reason: 'daily_cap', capUsdMicros: 1_000_000, spentTodayUsdMicros: 1_000_000 });
    expect((await call(getWidgetBilling)).body.data).toMatchObject({ paused: 'daily_cap' });
  });

  it("someone else's widget is a 403", async () => {
    mockWidgetFindByPk.mockResolvedValue(widgetRow({ userId: 'someone-else' }));
    expect((await call(getWidgetBilling)).status).toHaveBeenCalledWith(403);
  });

  it('a legacy channel widget belongs to the channel owner', async () => {
    mockWidgetFindByPk.mockResolvedValue(widgetRow({ userId: null, channel: { id: 'c1', userId: 'user-1' } }));
    await call(getWidgetBilling);
    expect(mockPreflight).toHaveBeenCalledWith(expect.objectContaining({ id: 'w1' }), 'user-1');
  });
});

describe('PUT /api/widgets/:id/billing', () => {
  it.each([['2.50', 2_500_000], [10, 10_000_000], ['0.02', 20_000]])('%p dollars is stored as %p micros', async (dailyCapUsd, micros) => {
    const row = widgetRow();
    mockWidgetFindByPk.mockResolvedValue(row);
    const { status } = await call(updateWidgetBilling, { dailyCapUsd });
    expect(status).toHaveBeenCalledWith(200);
    expect(row.update).toHaveBeenCalledWith({ dailyCapUsdMicros: micros });
  });

  it('null or empty restores the default', async () => {
    const row = widgetRow({ dailyCapUsdMicros: 3_000_000 });
    mockWidgetFindByPk.mockResolvedValue(row);
    await call(updateWidgetBilling, { dailyCapUsd: null });
    expect(row.update).toHaveBeenCalledWith({ dailyCapUsdMicros: null });
  });

  it.each(['0.01', '0', '-1', 'abc', '1.1234567', true])('%p is refused (at least $0.02)', async dailyCapUsd => {
    const row = widgetRow();
    mockWidgetFindByPk.mockResolvedValue(row);
    const { status, body } = await call(updateWidgetBilling, { dailyCapUsd });
    expect(status).toHaveBeenCalledWith(400);
    expect(body.message).toBe('The daily cap must be a dollar amount of at least $0.02.');
    expect(row.update).not.toHaveBeenCalled();
  });
});
