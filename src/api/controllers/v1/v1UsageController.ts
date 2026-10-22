import { Request, Response, NextFunction } from 'express';
import { Op, fn, col } from 'sequelize';
import User from '../../../db/models/User';
import IngestJob from '../../../db/models/IngestJob';
import { microsToUsdString } from '../../../services/pricing/pricingService';
import { PeriodWindow } from '../../../types/programmaticApi';
import { requireScope } from '../../../services/programmaticApiKey/authorization';
import { programmaticApiKeyService } from '../../../services/programmaticApiKey/programmaticApiKeyService';
import { usdMicrosToLegacyTokens } from '../../../services/programmaticApiKey/costGovernance';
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

/** The token fields of /v1/usage are deprecated (Issue #34) and removed after this date. */
export const USAGE_TOKEN_FIELDS_SUNSET = 'Tue, 19 Jan 2027 00:00:00 GMT';

/**
 * GET /v1/usage — live metering for the calling key (scope: read, B5).
 * Money is USD micros (Issue #34): wallet_usd is the owner's balance and consumed_usd the key's
 * spend this period (queries + ingest debits net of ingest refunds), both exact. The `ingest`
 * block reports the same jobs in minutes and USD.
 *
 * The token fields (tokens_consumed, quota.token_budget_period, quota.tokens_remaining,
 * quota.wallet_tokens_remaining) are DEPRECATED: computed from micros at the old 0.316 USD per
 * 1,000 tokens, rounded down, and sent with Deprecation and Sunset headers until they go.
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
    const [consumedMicros, queries, user, ingest] = await Promise.all([
      programmaticApiKeyService.getPeriodConsumption(principal.keyId, window),
      programmaticApiKeyService.getPeriodQueryCount(principal.keyId, window),
      User.findByPk(principal.ownerUserId, {
        attributes: ['id', 'balanceUsdMicros', 'subscriptionStatus']
      }),
      ingestUsage(principal.keyId, window)
    ]);

    // Budget headroom always reflects the CURRENT period — a key over budget
    // is payment_required regardless of which period is being reported
    const currentConsumed = period === 'current'
      ? consumedMicros
      : await programmaticApiKeyService.getPeriodConsumption(
        principal.keyId,
        programmaticApiKeyService.getPeriodWindow('current')
      );

    const budget = principal.budgetUsdMicrosPeriod;
    const remainingMicros = budget !== null ? Math.max(0, budget - currentConsumed) : null;
    const walletMicros = user ? user.balanceUsdMicros : 0;

    const exhausted =
      !user ||
      user.subscriptionStatus === 'payment_required' ||
      walletMicros <= 0 ||
      (budget !== null && currentConsumed >= budget);

    res.setHeader('Deprecation', 'true');
    res.setHeader('Sunset', USAGE_TOKEN_FIELDS_SUNSET);
    res.json({
      period_start: window.start.toISOString(),
      period_end: window.end.toISOString(),
      queries,
      wallet_usd: microsToUsdString(walletMicros),
      consumed_usd: microsToUsdString(consumedMicros),
      cost_usd: consumedMicros / 1_000_000,
      ingest,
      quota: {
        budget_usd: budget !== null ? microsToUsdString(budget) : null,
        remaining_usd: remainingMicros !== null ? remainingMicros / 1_000_000 : null,
        status: exhausted ? 'payment_required' : 'active',
        // Deprecated (sunset 2027-01-19): token figures at the old 0.316 USD per 1,000 tokens.
        token_budget_period: budget !== null ? usdMicrosToLegacyTokens(budget) : null,
        tokens_remaining: remainingMicros !== null ? usdMicrosToLegacyTokens(remainingMicros) : null,
        wallet_tokens_remaining: usdMicrosToLegacyTokens(walletMicros)
      },
      // Deprecated (sunset 2027-01-19).
      tokens_consumed: usdMicrosToLegacyTokens(consumedMicros)
    });
  } catch (error) {
    next(error);
  }
};
