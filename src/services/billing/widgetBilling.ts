import crypto from 'crypto';
import { Op } from 'sequelize';
import { logger } from '../../config/logger';
import TokenTransaction from '../../db/models/TokenTransaction';
import User from '../../db/models/User';
import Widget from '../../db/models/Widget';
import { loadPricingConfig, queryFee } from '../pricing/pricingService';
import { tokenTrackingService } from './tokenTrackingService';

/**
 * Embedded widget charging (Issue #34 D6, P3-R7, R19). Every answer the public widget delivers
 * costs its OWNER the flat answer fee ($0.02 by default), at most the widget's daily cap per UTC
 * day (widgets.daily_cap_usd_micros, NULL = $1.00, owner Q4).
 *
 *   widgetPreflight  before the guardrail: RESERVE the fee. One ledger debit (chargeFee with the
 *                    cap) in a transaction holding the owner's row lock, which checks the balance
 *                    and that today's net spend + the fee stays within the cap; refused otherwise,
 *                    and the visitor gets ASSISTANT_UNAVAILABLE (no billing words).
 *   releaseWidgetAnswer  the answer was NOT delivered (guardrail rejection, error, SSE abort
 *                    before 'done'): the fee comes back, once (the refund carries the same key).
 *   chargeWidgetAnswer   the answer was delivered: the reservation stands (nothing moves).
 *
 * The owner row lock is what makes the cap exact across pods. Within one process the reservations
 * of a widget also run one after another, so a request that can already see the cap is reached is
 * refused without taking the owner's lock or writing a debit. Demo widgets (is_demo, or owned by
 * the demo account) are exempt from all of it.
 */

export const DEFAULT_WIDGET_DAILY_CAP_USD_MICROS = 1_000_000;

/** The demo account owns the seeded demo widgets; it pays for nothing (§1.3 D6). */
const DEMO_ACCOUNT_ID = process.env.DEMO_ACCOUNT_ID || '00000000-0000-0000-0000-000000000001';

/** What a visitor sees when the widget can't answer for money reasons: one polite line. */
export const ASSISTANT_UNAVAILABLE = {
  status: 'error',
  code: 'assistant_unavailable',
  message: 'This assistant is unavailable right now.',
} as const;

export type WidgetPauseReason = 'balance_empty' | 'daily_cap';

export interface WidgetPreflight {
  ok: boolean;
  reason?: WidgetPauseReason;
  /** The reservation's key: pass it to releaseWidgetAnswer / chargeWidgetAnswer. */
  key?: string;
  feeUsdMicros: number;
  /** Spent by this widget today (UTC, net of refunds), before this answer, and its cap. */
  spentTodayUsdMicros: number;
  capUsdMicros: number;
  ownerBalanceUsdMicros: number;
}

export function widgetFeeUsdMicros(): number {
  return queryFee(loadPricingConfig());
}

export function widgetCapUsdMicros(widget: Pick<Widget, 'dailyCapUsdMicros'>): number {
  const cap = widget.dailyCapUsdMicros;
  return typeof cap === 'number' && cap > 0 ? cap : DEFAULT_WIDGET_DAILY_CAP_USD_MICROS;
}

export function isBillingExemptWidget(widget: Pick<Widget, 'isDemo' | 'userId'>, ownerUserId: string | null | undefined): boolean {
  return Boolean(widget.isDemo) || widget.userId === DEMO_ACCOUNT_ID || ownerUserId === DEMO_ACCOUNT_ID;
}

/** 00:00 UTC today. */
export function startOfUtcDay(now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** What this widget has been charged today (UTC), net of refunds, in positive micros. */
export async function widgetSpentToday(widgetId: string, now: Date = new Date()): Promise<number> {
  const sum = await TokenTransaction.sum('amountUsdMicros', {
    where: {
      widgetId,
      transactionType: ['widget_fee', 'refund'],
      createdAt: { [Op.gte]: startOfUtcDay(now) },
    },
  });
  return Math.max(0, -(Number(sum) || 0));
}

/**
 * Whether this widget can answer one more message, without reserving anything: the creator's
 * "Paused" view (GET /api/widgets/:id/billing). The same rules as widgetPreflight.
 */
export async function widgetSpendStatus(widget: Pick<Widget, 'id' | 'dailyCapUsdMicros'>, ownerUserId: string): Promise<WidgetPreflight> {
  const feeUsdMicros = widgetFeeUsdMicros();
  const capUsdMicros = widgetCapUsdMicros(widget);
  const [owner, spentTodayUsdMicros] = await Promise.all([
    User.findByPk(ownerUserId, { attributes: ['id', 'balanceUsdMicros', 'subscriptionStatus'] }),
    widgetSpentToday(widget.id),
  ]);
  const ownerBalanceUsdMicros = owner?.balanceUsdMicros ?? 0;
  const base = { feeUsdMicros, spentTodayUsdMicros, capUsdMicros, ownerBalanceUsdMicros };
  if (!owner || owner.subscriptionStatus === 'payment_required' || ownerBalanceUsdMicros < feeUsdMicros) {
    return { ok: false, reason: 'balance_empty', ...base };
  }
  if (spentTodayUsdMicros + feeUsdMicros > capUsdMicros) {
    return { ok: false, reason: 'daily_cap', ...base };
  }
  return { ok: true, ...base };
}

// One reservation at a time per widget in this process (see the header).
const reservationQueues = new Map<string, Promise<unknown>>();

/**
 * Reserve one answer's fee (R19). ok=false (nothing reserved) when the owner can't pay it or it
 * would take the widget past today's cap: exactly at the cap answers, the next is refused.
 */
export function widgetPreflight(widget: Pick<Widget, 'id' | 'dailyCapUsdMicros'>, ownerUserId: string): Promise<WidgetPreflight> {
  const run = async (): Promise<WidgetPreflight> => {
    const status = await widgetSpendStatus(widget, ownerUserId);
    if (!status.ok) return status;
    const key = `widget-answer:${crypto.randomUUID()}`;
    const charge = await tokenTrackingService.chargeFee(ownerUserId, {
      feeType: 'widget_fee',
      usdMicros: status.feeUsdMicros,
      idempotencyKey: key,
      description: 'Widget chat answer',
      widgetId: widget.id,
      capUsdMicros: status.capUsdMicros,
      capSince: startOfUtcDay(),
      refuseWhenPaymentRequired: true,
    });
    if (charge.outcome === 'charged' || charge.outcome === 'already_charged') {
      return { ...status, key };
    }
    return { ...status, ok: false, reason: charge.outcome === 'cap_reached' ? 'daily_cap' : 'balance_empty' };
  };
  const previous = reservationQueues.get(widget.id) ?? Promise.resolve();
  const result = previous.then(run, run);
  const settled = result.catch(() => undefined);
  reservationQueues.set(widget.id, settled);
  settled.then(() => {
    if (reservationQueues.get(widget.id) === settled) reservationQueues.delete(widget.id);
  });
  return result;
}

/** The answer was delivered: its reserved fee stands. Nothing moves; kept as the settle point. */
export async function chargeWidgetAnswer(widget: Pick<Widget, 'id'>, ownerUserId: string, key: string): Promise<null> {
  logger.debug(`widget ${widget.id}: answer delivered, fee ${key} kept (owner ${ownerUserId})`);
  return null;
}

/** The answer was not delivered: give its reserved fee back, once. Never throws. */
export async function releaseWidgetAnswer(widget: Pick<Widget, 'id'>, ownerUserId: string, key: string, reason: string): Promise<boolean> {
  try {
    return await tokenTrackingService.releaseWidgetFee(ownerUserId, widget.id, key, reason);
  } catch (error: unknown) {
    logger.error(`widget ${widget.id}: could not release fee ${key}: ${error instanceof Error ? error.message : error}`);
    return false;
  }
}
