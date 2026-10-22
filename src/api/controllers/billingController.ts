import { Request, Response, NextFunction } from 'express';
import { logger } from '../../config/logger';
import { stripeService } from '../../services/billing/stripeService';
import { tokenTrackingService } from '../../services/billing/tokenTrackingService';
import { loadPricingConfig, microsToUsdString, queryFee } from '../../services/pricing/pricingService';
import { insufficientBalanceBody, signedUsd, walletView } from '../../services/billing/walletDisplay';
import { userService } from '../../services/userService';
import { TOPUP_TIERS, topupAmountForTier } from '../../services/billing/topups';
import SubscriptionPlan from '../../db/models/SubscriptionPlan';
import TokenTransaction from '../../db/models/TokenTransaction';
import User from '../../db/models/User';
import ModelPricing from '../../db/models/ModelPricing';

/**
 * Get the wallet balance for the authenticated user
 * @route GET /api/billing/balance
 */
export const getTokenBalance = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth0Id = (req as any).user?.userId;
    if (!auth0Id) {
      return res.status(401).json({
        status: 'error',
        message: 'User authentication required'
      });
    }

    // Get user from our database
    const user = await userService.getUserByAuth0Id(auth0Id);
    if (!user) {
      return res.status(404).json({
        status: 'error',
        message: 'User not found'
      });
    }

    const balance = await tokenTrackingService.getBalance(user.id);
    if (!balance) {
      return res.status(404).json({
        status: 'error',
        message: 'User not found'
      });
    }

    return res.status(200).json({
      status: 'success',
      data: walletView(balance.balanceUsdMicros, balance.subscriptionStatus)
    });
  } catch (error: any) {
    logger.error('Error getting balance:', error);
    next(error);
  }
};

/**
 * Get available subscription plans
 * @route GET /api/billing/plans
 */
export const getSubscriptionPlans = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const plans = await SubscriptionPlan.findAll({
      where: { isActive: true },
      order: [['sortOrder', 'ASC'], ['priceCents', 'ASC']],
      attributes: ['id', 'name', 'description', 'priceCents', 'tokensIncluded', 'widgetsIncluded', 'features', 'stripePriceId', 'sortOrder']
    });

    // Format plans for subscription display
    const subscriptionPlans = plans.map(plan => ({
      id: plan.id,
      name: plan.name,
      description: plan.description || '',
      priceMonthly: plan.priceCents / 100, // Convert to dollars
      tokensIncluded: plan.tokensIncluded,
      widgetsIncluded: plan.widgetsIncluded || 1,
      features: plan.features || [],
      stripePriceId: plan.stripePriceId || ''
    }));

    return res.status(200).json({
      status: 'success',
      data: {
        plans: subscriptionPlans
      }
    });
  } catch (error: any) {
    logger.error('Error getting subscription plans:', error);
    next(error);
  }
};

/**
 * Get the wallet ledger (in dollars) for the authenticated user
 * @route GET /api/billing/transactions
 */
export const getTransactionHistory = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth0Id = (req as any).user?.userId;
    if (!auth0Id) {
      return res.status(401).json({
        status: 'error',
        message: 'User authentication required'
      });
    }

    // Get user from our database
    const user = await userService.getUserByAuth0Id(auth0Id);
    if (!user) {
      return res.status(404).json({
        status: 'error',
        message: 'User not found'
      });
    }
    const userId = user.id;

    const { page = 1, limit = 20, type } = req.query;
    const offset = (Number(page) - 1) * Number(limit);

    const whereClause: any = { userId };
    if (type && typeof type === 'string') {
      whereClause.transactionType = type;
    }

    const { rows: transactions, count } = await TokenTransaction.findAndCountAll({
      where: whereClause,
      order: [['createdAt', 'DESC']],
      limit: Number(limit),
      offset,
      attributes: ['id', 'transactionType', 'amountUsdMicros', 'description', 'createdAt']
    });

    return res.status(200).json({
      status: 'success',
      data: {
        // The ledger in dollars (Issue #34): signed exact amounts, credits positive.
        transactions: transactions.map(t => ({
          id: t.id,
          transactionType: t.transactionType,
          amountUsdMicros: t.amountUsdMicros ?? 0,
          amountUsd: signedUsd(t.amountUsdMicros ?? 0),
          description: t.description,
          createdAt: t.createdAt
        })),
        pagination: {
          page: Number(page),
          limit: Number(limit),
          total: count,
          pages: Math.ceil(count / Number(limit))
        }
      }
    });
  } catch (error: any) {
    logger.error('Error getting transaction history:', error);
    next(error);
  }
};

/**
 * Get Stripe configuration for frontend
 * @route GET /api/billing/config
 */
export const getStripeConfig = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const publishableKey = process.env.STRIPE_PUBLISHABLE_KEY || '';
    
    if (!publishableKey) {
      logger.warn('Stripe publishable key not configured');
    }
    
    return res.status(200).json({
      status: 'success',
      data: {
        publishableKey
      }
    });
  } catch (error: any) {
    logger.error('Error getting Stripe config:', error);
    next(error);
  }
};

/**
 * Retired with the token trial (Issue #34): new accounts get their $5 at signup. Kept so an old
 * client gets a valid answer; it grants nothing and returns the balance.
 * @route POST /api/billing/initialize-trial
 */
export const initializeTrial = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth0Id = (req as any).user?.userId;
    if (!auth0Id) {
      return res.status(401).json({
        status: 'error',
        message: 'User authentication required'
      });
    }

    const user = await userService.getUserByAuth0Id(auth0Id);
    if (!user) {
      return res.status(404).json({
        status: 'error',
        message: 'User not found'
      });
    }

    const balance = await tokenTrackingService.getBalance(user.id);
    return res.status(200).json({
      status: 'success',
      message: 'Free trials are replaced by a $5 starting balance; nothing was granted.',
      data: balance ? walletView(balance.balanceUsdMicros, balance.subscriptionStatus) : null
    });
  } catch (error: any) {
    logger.error('Error in initialize-trial:', error);
    next(error);
  }
};

/** Below this the dashboard shows a low-balance notice (P3 uses the same $1 for widgets). */
const LOW_BALANCE_USD_MICROS = 1_000_000;

/**
 * The balance notice the dashboard shows in place of the old trial status (Issue #34): funded,
 * low (under $1), empty, or payment_required (the debt flag).
 * @route GET /api/billing/trial-status
 */
export const getTrialStatus = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth0Id = (req as any).user?.userId;
    if (!auth0Id) {
      return res.status(401).json({
        status: 'error',
        message: 'User authentication required'
      });
    }

    const user = await userService.getUserByAuth0Id(auth0Id);
    if (!user) {
      return res.status(404).json({
        status: 'error',
        message: 'User not found'
      });
    }

    const balance = await tokenTrackingService.getBalance(user.id);
    if (!balance) {
      return res.status(404).json({
        status: 'error',
        message: 'User record not found'
      });
    }

    const status = balance.subscriptionStatus === 'payment_required'
      ? 'payment_required'
      : balance.balanceUsdMicros <= 0
        ? 'empty'
        : balance.balanceUsdMicros < LOW_BALANCE_USD_MICROS
          ? 'low'
          : 'funded';

    return res.status(200).json({
      status: 'success',
      data: {
        status,
        ...walletView(balance.balanceUsdMicros, balance.subscriptionStatus)
      }
    });
  } catch (error: any) {
    logger.error('Error getting balance status:', error);
    next(error);
  }
};

/**
 * What a dashboard chat message costs: a flat fee per answer (owner D5), not an estimate.
 * @route POST /api/billing/estimate-tokens
 */
export const estimateTokens = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { message } = req.body;

    if (!message || typeof message !== 'string') {
      return res.status(400).json({
        status: 'error',
        message: 'Valid message content is required'
      });
    }

    const fee = queryFee(loadPricingConfig());
    return res.status(200).json({
      status: 'success',
      data: {
        priceUsdMicros: fee,
        priceUsd: microsToUsdString(fee)
      }
    });
  } catch (error: any) {
    logger.error('Error estimating message cost:', error);
    next(error);
  }
};

/**
 * Pre-flight before a dashboard chat message is sent (Issue #34 R5). Debits NOTHING: the fee is
 * charged per answer at POST /api/chat/usage once chat-copilot confirms it. Answers 402 when the
 * balance cannot cover one answer (or the account carries payment_required), else 200 with the
 * balance. Any client estimate in the body is ignored.
 * @route POST /api/billing/process-chat-message
 */
export const processChatMessage = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth0Id = (req as any).user?.userId;
    if (!auth0Id) {
      return res.status(401).json({
        status: 'error',
        message: 'User authentication required'
      });
    }

    const user = await userService.getUserByAuth0Id(auth0Id);
    if (!user) {
      return res.status(404).json({
        status: 'error',
        message: 'User not found'
      });
    }

    const { message, chatSessionId } = req.body;
    if (!message || !chatSessionId) {
      return res.status(400).json({
        status: 'error',
        message: 'Message content and chat session ID are required'
      });
    }

    const balance = await tokenTrackingService.getBalance(user.id);
    if (!balance) {
      return res.status(404).json({
        status: 'error',
        message: 'User not found'
      });
    }

    const fee = queryFee(loadPricingConfig());
    if (balance.subscriptionStatus === 'payment_required' || balance.balanceUsdMicros < fee) {
      return res.status(402).json(insufficientBalanceBody(fee, balance.balanceUsdMicros, balance.subscriptionStatus === 'payment_required'));
    }

    return res.status(200).json({
      status: 'success',
      data: {
        priceUsd: microsToUsdString(fee),
        ...walletView(balance.balanceUsdMicros, balance.subscriptionStatus)
      }
    });
  } catch (error: any) {
    logger.error('Error in the chat pre-flight:', error);
    next(error);
  }
};

/**
 * Subscriptions are retired (Issue #34 P2): money comes in only as one-time top-ups.
 * @route POST /api/billing/create-checkout-session
 */
export const createCheckoutSession = async (_req: Request, res: Response) => {
  return res.status(410).json({
    status: 'error',
    code: 'SUBSCRIPTIONS_RETIRED',
    message: 'Subscriptions are no longer offered. Add funds with a one-time top-up: POST /api/billing/topup with {"tier": 10 | 25 | 100}.'
  });
};

/**
 * Start a one-time top-up (Issue #34 P2): $10, $25 or $100 through Stripe Checkout. The server
 * maps the tier to the amount; any amount the client sends is ignored.
 * @route POST /api/billing/topup
 */
export const createTopup = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth0Id = (req as any).user?.userId;
    if (!auth0Id) {
      return res.status(401).json({ status: 'error', message: 'User authentication required' });
    }

    const amount = topupAmountForTier((req.body as { tier?: unknown } | undefined)?.tier);
    if (!amount) {
      return res.status(400).json({
        status: 'error',
        code: 'INVALID_TOPUP_TIER',
        message: `Choose a top-up of ${TOPUP_TIERS.map(t => `$${t}`).join(', ')}.`
      });
    }

    const user = await userService.getUserByAuth0Id(auth0Id);
    if (!user) {
      return res.status(404).json({ status: 'error', message: 'User not found' });
    }

    const baseUrl = process.env.APP_BASE_URL || `${req.protocol}://${req.get('host')}`;
    const returnUrl = `${baseUrl}/settings/billing`;
    const result = await stripeService.createTopupSession(user.id, amount, returnUrl, returnUrl);

    return res.status(200).json({
      status: 'success',
      data: { sessionId: result.sessionId, url: result.url, tier: amount.tier, amountUsd: microsToUsdString(amount.usdMicros) }
    });
  } catch (error: any) {
    logger.error('Error creating top-up checkout session:', error);
    next(error);
  }
};

/**
 * Whether a top-up Checkout session has been credited yet (the webhook is asynchronous). Only the
 * session's own user sees it; any other session reads as not credited.
 * @route GET /api/billing/topup/status?session_id=cs_...
 */
export const getTopupStatus = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth0Id = (req as any).user?.userId;
    if (!auth0Id) {
      return res.status(401).json({ status: 'error', message: 'User authentication required' });
    }
    const sessionId = req.query.session_id;
    if (typeof sessionId !== 'string' || !/^cs_[A-Za-z0-9_]{1,255}$/.test(sessionId)) {
      return res.status(400).json({ status: 'error', message: 'A valid session_id is required' });
    }

    const user = await userService.getUserByAuth0Id(auth0Id);
    if (!user) {
      return res.status(404).json({ status: 'error', message: 'User not found' });
    }

    const row = await TokenTransaction.findOne({
      where: { userId: user.id, transactionType: 'topup', stripeCheckoutSessionId: sessionId },
      attributes: ['amountUsdMicros']
    });
    const balance = await tokenTrackingService.getBalance(user.id);

    return res.status(200).json({
      status: 'success',
      data: {
        credited: Boolean(row),
        amountUsd: row ? microsToUsdString(row.amountUsdMicros ?? 0) : null,
        ...(balance ? walletView(balance.balanceUsdMicros, balance.subscriptionStatus) : {})
      }
    });
  } catch (error: any) {
    logger.error('Error reading top-up status:', error);
    next(error);
  }
};

/**
 * Create a customer portal session
 * @route POST /api/billing/create-portal-session
 */
export const createPortalSession = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth0Id = (req as any).user?.userId;
    if (!auth0Id) {
      return res.status(401).json({
        status: 'error',
        message: 'User authentication required'
      });
    }

    // Get user from our database
    const user = await userService.getUserByAuth0Id(auth0Id);
    if (!user) {
      return res.status(404).json({
        status: 'error',
        message: 'User not found'
      });
    }

    if (!user.stripeCustomerId) {
      return res.status(400).json({
        status: 'error',
        message: 'No billing account found. Please subscribe to a plan first.'
      });
    }

    // Get return URL from environment or request
    const baseUrl = process.env.APP_BASE_URL || `${req.protocol}://${req.get('host')}`;
    const returnUrl = `${baseUrl}/settings/billing`;

    const result = await stripeService.createPortalSession(user.id, returnUrl);

    logger.info(`Portal session created for user ${user.id}`);

    return res.status(200).json({
      status: 'success',
      data: {
        url: result.url
      }
    });
  } catch (error: any) {
    logger.error('Error creating portal session:', error);
    next(error);
  }
};

/**
 * Get current subscription details
 * @route GET /api/billing/subscription
 */
export const getSubscriptionDetails = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth0Id = (req as any).user?.userId;
    if (!auth0Id) {
      return res.status(401).json({
        status: 'error',
        message: 'User authentication required'
      });
    }

    // Get user from our database
    const user = await userService.getUserByAuth0Id(auth0Id);
    if (!user) {
      return res.status(404).json({
        status: 'error',
        message: 'User not found'
      });
    }

    const userRecord = await User.findByPk(user.id, {
      attributes: [
        'stripeCustomerId',
        'subscriptionStatus',
        'subscriptionPlanId',
        'currentPeriodStart',
        'currentPeriodEnd',
        'cancelAtPeriodEnd'
      ]
    });

    if (!userRecord) {
      return res.status(404).json({
        status: 'error',
        message: 'User record not found'
      });
    }

    // New user gate: no Stripe customer means no subscription history
    if (!userRecord.stripeCustomerId) {
      return res.status(200).json({
        status: 'success',
        data: {
          hasSubscription: false,
          isNewUser: true,
          source: 'cache' as const,
          subscriptions: null,
          subscription: null
        }
      });
    }

    // Attempt real-time Stripe check
    try {
      const stripeSubscriptions = await stripeService.listSubscriptionsForCustomer(userRecord.stripeCustomerId);

      const hasSubscription = stripeSubscriptions.some(
        sub => sub.status === 'active' || sub.status === 'trialing'
      );

      // Build SubscriptionObject array from Stripe subscriptions
      const subscriptions = await Promise.all(
        stripeSubscriptions.map(async sub => {
          // Look up plan name: try user's subscriptionPlanId first, then match by Stripe price ID
          let planName = 'Unknown Plan';
          let priceMonthly = 0;

          if (userRecord.subscriptionPlanId) {
            const planRecord = await SubscriptionPlan.findByPk(userRecord.subscriptionPlanId);
            if (planRecord) {
              planName = planRecord.name;
              priceMonthly = planRecord.priceCents / 100;
            }
          }

          // Fallback: match plan by Stripe price ID from the subscription item
          if (planName === 'Unknown Plan') {
            const stripePriceId = sub.items.data[0]?.price?.id;
            if (stripePriceId) {
              const planRecord = await SubscriptionPlan.findOne({ where: { stripePriceId } });
              if (planRecord) {
                planName = planRecord.name;
                priceMonthly = planRecord.priceCents / 100;
              }
            }
          }

          // Fall back to price unit_amount from Stripe if not found in DB
          if (priceMonthly === 0 && sub.items.data[0]?.price?.unit_amount) {
            priceMonthly = sub.items.data[0].price.unit_amount / 100;
          }

          // In Stripe API 2025-07-30.basil, period dates are on SubscriptionItem, not Subscription
          const firstItem = sub.items.data[0];
          const periodStart = firstItem?.current_period_start ?? sub.start_date;
          const periodEnd = firstItem?.current_period_end ?? sub.billing_cycle_anchor;

          return {
            id: sub.id,
            status: sub.status,
            planName,
            priceMonthly,
            // CRITICAL: Stripe timestamps are Unix seconds — multiply by 1000 for JS milliseconds
            currentPeriodStart: new Date(periodStart * 1000).toISOString(),
            currentPeriodEnd: new Date(periodEnd * 1000).toISOString(),
            cancelAtPeriodEnd: sub.cancel_at_period_end
          };
        })
      );

      // Convenience field: first active subscription, or first subscription if none active, or null
      const subscription =
        subscriptions.find((_, idx) => stripeSubscriptions[idx].status === 'active') ||
        subscriptions[0] ||
        null;

      return res.status(200).json({
        status: 'success',
        data: {
          hasSubscription,
          isNewUser: false,
          source: 'stripe' as const,
          subscriptions: subscriptions.length > 0 ? subscriptions : null,
          subscription
        }
      });
    } catch (stripeError: any) {
      // Stripe API unavailable — fall back to database values
      logger.warn('Stripe API unavailable, falling back to database:', stripeError.message);

      const hasSubscription = userRecord.subscriptionStatus === 'active';

      let subscriptions = null;
      let subscription = null;

      if (hasSubscription) {
        let planName = 'Unknown Plan';
        let priceMonthly = 0;

        if (userRecord.subscriptionPlanId) {
          const planRecord = await SubscriptionPlan.findByPk(userRecord.subscriptionPlanId);
          if (planRecord) {
            planName = planRecord.name;
            priceMonthly = planRecord.priceCents / 100;
          }
        }

        const dbSubscription = {
          id: userRecord.stripeCustomerId,
          status: userRecord.subscriptionStatus,
          planName,
          priceMonthly,
          currentPeriodStart: userRecord.currentPeriodStart
            ? userRecord.currentPeriodStart.toISOString()
            : new Date().toISOString(),
          currentPeriodEnd: userRecord.currentPeriodEnd
            ? userRecord.currentPeriodEnd.toISOString()
            : new Date().toISOString(),
          cancelAtPeriodEnd: userRecord.cancelAtPeriodEnd
        };

        subscriptions = [dbSubscription];
        subscription = dbSubscription;
      }

      return res.status(200).json({
        status: 'success',
        data: {
          hasSubscription,
          isNewUser: false,
          source: 'cache' as const,
          subscriptions,
          subscription
        }
      });
    }
  } catch (error: any) {
    logger.error('Error getting subscription details:', error);
    next(error);
  }
};

/**
 * Get model pricing/multipliers
 * @route GET /api/billing/model-pricing
 */
export const getModelPricing = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const models = await ModelPricing.findAll({
      where: { isActive: true },
      order: [['costTier', 'ASC'], ['displayName', 'ASC']],
      attributes: ['modelId', 'displayName', 'costTier', 'tokenMultiplier']
    });

    return res.status(200).json({
      status: 'success',
      data: {
        models: models.map(m => ({
          modelId: m.modelId,
          displayName: m.displayName,
          costTier: m.costTier,
          tokenMultiplier: m.tokenMultiplier
        }))
      }
    });
  } catch (error: any) {
    logger.error('Error getting model pricing:', error);
    next(error);
  }
};

/**
 * Handle checkout success - verify session and show confirmation
 * @route GET /api/billing/checkout-success
 */
export const handleCheckoutSuccess = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth0Id = (req as any).user?.userId;
    if (!auth0Id) {
      return res.status(401).json({
        status: 'error',
        message: 'User authentication required'
      });
    }

    const { session_id } = req.query;

    if (!session_id || typeof session_id !== 'string') {
      return res.status(400).json({
        status: 'error',
        message: 'Session ID is required'
      });
    }

    // Retrieve the checkout session from Stripe
    const session = await stripeService.retrieveCheckoutSession(session_id);

    // Verify the session belongs to this user
    if (session.metadata?.userId) {
      const user = await userService.getUserByAuth0Id(auth0Id);
      if (user && session.metadata.userId !== user.id) {
        return res.status(403).json({
          status: 'error',
          message: 'Session does not belong to this user'
        });
      }
    }

    return res.status(200).json({
      status: 'success',
      data: {
        status: session.status,
        subscriptionId: typeof session.subscription === 'string'
          ? session.subscription
          : session.subscription?.id,
        customerEmail: session.customer_details?.email
      }
    });
  } catch (error: any) {
    logger.error('Error handling checkout success:', error);
    next(error);
  }
};