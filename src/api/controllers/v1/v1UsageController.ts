import { Request, Response, NextFunction } from 'express';
import User from '../../../db/models/User';
import { requireScope } from '../../../services/programmaticApiKey/authorization';
import { programmaticApiKeyService } from '../../../services/programmaticApiKey/programmaticApiKeyService';
import { tokensToUsd } from '../../../services/programmaticApiKey/costGovernance';
import { problems } from '../../middlewares/problemDetails';

/**
 * GET /v1/usage — live metering for the calling key (scope: read, B5).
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
    const [tokensConsumed, queries, user] = await Promise.all([
      programmaticApiKeyService.getPeriodConsumption(principal.keyId, window),
      programmaticApiKeyService.getPeriodQueryCount(principal.keyId, window),
      User.findByPk(principal.ownerUserId, {
        attributes: ['id', 'tokenBalance', 'trialTokensRemaining', 'subscriptionStatus']
      })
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
