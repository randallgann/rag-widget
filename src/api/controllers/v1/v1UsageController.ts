import { Request, Response, NextFunction } from 'express';
import { Op, fn, col } from 'sequelize';
import User from '../../../db/models/User';
import IngestJob from '../../../db/models/IngestJob';
import { microsToUsdString } from '../../../services/pricing/pricingService';
import { PeriodWindow } from '../../../types/programmaticApi';
import { requireScope } from '../../../services/programmaticApiKey/authorization';
import { programmaticApiKeyService } from '../../../services/programmaticApiKey/programmaticApiKeyService';
import { tokensToUsd } from '../../../services/programmaticApiKey/costGovernance';
import { problems } from '../../middlewares/problemDetails';

/**
 * Transcription API ingest totals for one key and window (T1), from ingest_jobs.
 * Money is summed in integer micros and rendered as exact decimal strings.
 */
async function ingestUsage(keyId: string, window: PeriodWindow) {
  const rows = await IngestJob.findAll({
    attributes: [
      [fn('COUNT', col('id')), 'jobs'],
      [fn('COALESCE', fn('SUM', col('billed_minutes')), 0), 'billedMinutes'],
      [fn('COALESCE', fn('SUM', col('price_usd_micros')), 0), 'priceUsdMicros'],
      [fn('COALESCE', fn('SUM', col('credited_usd_micros')), 0), 'creditedUsdMicros']
    ],
    where: { apiKeyId: keyId, createdAt: { [Op.gte]: window.start, [Op.lt]: window.end } },
    raw: true
  }) as unknown as Array<{ jobs: string; billedMinutes: string; priceUsdMicros: string; creditedUsdMicros: string }>;
  const row = rows[0];
  return {
    jobs: Number(row?.jobs) || 0,
    billed_minutes: Number(row?.billedMinutes) || 0,
    price_usd: microsToUsdString(Number(row?.priceUsdMicros) || 0),
    credited_usd: microsToUsdString(Number(row?.creditedUsdMicros) || 0)
  };
}

/**
 * GET /v1/usage — live metering for the calling key (scope: read, B5).
 * tokens_consumed includes Transcription API ingest debits net of ingest refunds (T1);
 * the `ingest` block reports the same jobs in minutes and USD.
 * Token counts are the platform's native unit (raw tokens x ModelPricing
 * multiplier); USD figures are a derived view, never the billing unit.
 */
export const getUsage = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const principal = req.principal!;
    requireScope(principal, 'read');

    const period = req.query.period !== undefined ? String(req.query.period) : 'current';
    if (period !== 'current' && period !== 'previous') {
      throw problems.badRequest("period must be 'current' or 'previous'.", [
        { field: 'period', message: "must be 'current' or 'previous'" }
      ]);
    }

    const window = programmaticApiKeyService.getPeriodWindow(period);
    const [tokensConsumed, queries, user, ingest] = await Promise.all([
      programmaticApiKeyService.getPeriodConsumption(principal.keyId, window),
      programmaticApiKeyService.getPeriodQueryCount(principal.keyId, window),
      User.findByPk(principal.ownerUserId, {
        attributes: ['id', 'tokenBalance', 'trialTokensRemaining', 'subscriptionStatus']
      }),
      ingestUsage(principal.keyId, window)
    ]);

    // Budget headroom always reflects the CURRENT period — a key over budget
    // is payment_required regardless of which period is being reported
    const currentConsumed = period === 'current'
      ? tokensConsumed
      : await programmaticApiKeyService.getPeriodConsumption(
        principal.keyId,
        programmaticApiKeyService.getPeriodWindow('current')
      );

    const budget = principal.tokenBudgetPeriod;
    const tokensRemaining = budget !== null ? Math.max(0, budget - currentConsumed) : null;
    const walletRemaining = user ? user.tokenBalance + user.trialTokensRemaining : 0;

    const exhausted =
      !user ||
      user.subscriptionStatus === 'payment_required' ||
      walletRemaining <= 0 ||
      (budget !== null && currentConsumed >= budget);

    res.json({
      period_start: window.start.toISOString(),
      period_end: window.end.toISOString(),
      queries,
      tokens_consumed: tokensConsumed,
      cost_usd: tokensToUsd(tokensConsumed),
      ingest,
      quota: {
        token_budget_period: budget,
        tokens_remaining: tokensRemaining,
        wallet_tokens_remaining: walletRemaining,
        remaining_usd: tokensRemaining !== null ? tokensToUsd(tokensRemaining) : null,
        status: exhausted ? 'payment_required' : 'active'
      }
    });
  } catch (error) {
    next(error);
  }
};
