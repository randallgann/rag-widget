import { Op } from 'sequelize';
import { logger } from '../../config/logger';
import TokenTransaction from '../../db/models/TokenTransaction';
import User from '../../db/models/User';
import Widget from '../../db/models/Widget';
import { loadPricingConfig, queryFee } from '../pricing/pricingService';
import { tokenTrackingService, FeeChargeResult } from './tokenTrackingService';

/**
 * Embedded widget charging (Issue #34 D6, P3-R7). Every answer the public widget delivers costs
 * its OWNER the flat answer fee ($0.02 by default) from their prepaid balance, at most the
 * widget's daily cap per UTC day (widgets.daily_cap_usd_micros, NULL = $1.00, owner Q4).
 *
 *   preflight  before the guardrail: the owner can pay one more answer AND it stays within
 *              today's cap. Otherwise the visitor gets ASSISTANT_UNAVAILABLE (no billing words).
 *   charge     after the answer is delivered, once per assistant message (chargeFee is
 *              idempotent on the key, never goes below zero, and debits nothing when short).
 *
 * A guardrail rejection is free, and demo widgets (is_demo, or owned by the demo account) are
 * exempt from both. The preflight and the charge are not one transaction: concurrent answers can
 * overshoot the cap by a few fees, never the balance.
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
  feeUsdMicros: number;
  /** Spent by this widget today (UTC), and its cap. */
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

/** What this widget has been charged today (UTC), in positive micros. */
export async function widgetSpentToday(widgetId: string, now: Date = new Date()): Promise<number> {
  const sum = await TokenTransaction.sum('amountUsdMicros', {
    where: {
      widgetId,
      transactionType: 'widget_fee',
      createdAt: { [Op.gte]: startOfUtcDay(now) },
    },
  });
  return Math.abs(Number(sum) || 0);
}

/**
 * Can this widget answer one more message? The owner's balance must cover the fee (and not carry
 * payment_required), and today's spend plus the fee must stay within the cap: exactly at the cap
 * still answers, the next is refused.
 */
export async function widgetPreflight(widget: Pick<Widget, 'id' | 'dailyCapUsdMicros'>, ownerUserId: string): Promise<WidgetPreflight> {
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

/** Charge the owner for one delivered answer. Never throws: the visitor already has the answer. */
export async function chargeWidgetAnswer(
  widget: Pick<Widget, 'id'>,
  ownerUserId: string,
  answerKey: string
): Promise<FeeChargeResult | null> {
  try {
    const result = await tokenTrackingService.chargeFee(ownerUserId, {
      feeType: 'widget_fee',
      usdMicros: widgetFeeUsdMicros(),
      idempotencyKey: answerKey,
      description: 'Widget chat answer',
      widgetId: widget.id,
    });
    if (result.outcome === 'short_balance' || result.outcome === 'user_not_found') {
      logger.warn(`widget_fee not charged for widget ${widget.id} (owner ${ownerUserId}): ${result.outcome}`);
    }
    return result;
  } catch (error: unknown) {
    logger.error(`widget_fee charge failed for widget ${widget.id} (owner ${ownerUserId}): ${error instanceof Error ? error.message : error}`);
    return null;
  }
}
