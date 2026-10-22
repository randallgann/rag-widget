import { Request, Response, NextFunction } from 'express';
import { logger } from '../../config/logger';
import Channel from '../../db/models/Channel';
import Widget from '../../db/models/Widget';
import { userService } from '../../services/userService';
import {
  DEFAULT_WIDGET_DAILY_CAP_USD_MICROS,
  isBillingExemptWidget,
  widgetFeeUsdMicros,
  widgetSpendStatus,
} from '../../services/billing/widgetBilling';
import { microsToUsdString, usdToMicros } from '../../services/pricing/pricingService';

/**
 * A widget's spending (Issue #34 D6/Q4) for its owner: the daily cap ($1.00 by default, editable
 * in dollars, at least one answer's fee), today's spend, and whether it is paused, computed from
 * the same checks the public widget runs before each answer.
 */

async function ownedWidget(req: Request): Promise<{ widget: Widget; ownerUserId: string } | { status: number; message: string }> {
  if (!req.user || !req.user.userId) return { status: 401, message: 'Unauthorized' };
  const user = await userService.getUserByAuth0Id(req.user.userId);
  if (!user) return { status: 401, message: 'User not found' };
  const widget = await Widget.findByPk(req.params.id, {
    include: [{ model: Channel, as: 'channel', attributes: ['id', 'userId'] }],
  });
  if (!widget) return { status: 404, message: 'Widget not found' };
  const channel = (widget as Widget & { channel?: Channel | null }).channel;
  const isOwner = widget.userId === user.id || (channel && channel.userId === user.id);
  if (!isOwner) return { status: 403, message: 'Forbidden' };
  return { widget, ownerUserId: widget.userId || channel?.userId || user.id };
}

async function billingView(widget: Widget, ownerUserId: string) {
  const exempt = isBillingExemptWidget(widget, ownerUserId);
  const preflight = await widgetSpendStatus(widget, ownerUserId);
  return {
    exempt,
    feeUsd: microsToUsdString(widgetFeeUsdMicros()),
    dailyCapUsd: widget.dailyCapUsdMicros ? microsToUsdString(widget.dailyCapUsdMicros) : null,
    effectiveDailyCapUsd: microsToUsdString(preflight.capUsdMicros),
    defaultDailyCapUsd: microsToUsdString(DEFAULT_WIDGET_DAILY_CAP_USD_MICROS),
    spentTodayUsd: microsToUsdString(preflight.spentTodayUsdMicros),
    paused: exempt ? null : preflight.ok ? null : preflight.reason ?? null,
  };
}

/** @route GET /api/widgets/:id/billing */
export const getWidgetBilling = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const owned = await ownedWidget(req);
    if ('status' in owned) {
      res.status(owned.status).json({ status: 'error', message: owned.message });
      return;
    }
    res.status(200).json({ status: 'success', data: await billingView(owned.widget, owned.ownerUserId) });
  } catch (error: unknown) {
    logger.error('Error reading widget billing:', error);
    next(error);
  }
};

/**
 * Set the widget's daily cap in dollars, or null for the default. At least one answer's fee, no
 * maximum.
 * @route PUT /api/widgets/:id/billing  body { dailyCapUsd: "2.50" | 2.5 | null }
 */
export const updateWidgetBilling = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const owned = await ownedWidget(req);
    if ('status' in owned) {
      res.status(owned.status).json({ status: 'error', message: owned.message });
      return;
    }
    const raw = (req.body as { dailyCapUsd?: unknown } | undefined)?.dailyCapUsd;
    let capMicros: number | null = null;
    if (raw !== null && raw !== undefined && raw !== '') {
      let parsed: number | null = null;
      try {
        parsed = typeof raw === 'string' || typeof raw === 'number' ? usdToMicros(String(raw), 'dailyCapUsd') : null;
      } catch {
        parsed = null;
      }
      const minimum = widgetFeeUsdMicros();
      if (parsed === null || parsed < minimum) {
        res.status(400).json({
          status: 'error',
          message: `The daily cap must be a dollar amount of at least $${microsToUsdString(minimum)}.`,
        });
        return;
      }
      capMicros = parsed;
    }
    await owned.widget.update({ dailyCapUsdMicros: capMicros });
    res.status(200).json({ status: 'success', data: await billingView(owned.widget, owned.ownerUserId) });
  } catch (error: unknown) {
    logger.error('Error updating widget billing:', error);
    next(error);
  }
};
