import { Request, Response, NextFunction } from 'express';
import { logger } from '../../config/logger';
import { stripeService } from '../../services/billing/stripeService';
import { tokenTrackingService, InsufficientTokensError } from '../../services/billing/tokenTrackingService';
import { userService } from '../../services/userService';
import SubscriptionPlan from '../../db/models/SubscriptionPlan';
import TokenTransaction from '../../db/models/TokenTransaction';
import User from '../../db/models/User';
import ModelPricing from '../../db/models/ModelPricing';

/**
 * Get current token balance for authenticated user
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
    const userId = user.id;

    const balance = await tokenTrackingService.getTokenBalance(userId);
    
    if (!balance) {
      return res.status(404).json({
        status: 'error',
        message: 'User not found'
      });
    }

    return res.status(200).json({
      status: 'success',
      data: balance
    });
  } catch (error: any) {
    logger.error('Error getting token balance:', error);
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
 * Get token transaction history for authenticated user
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
      attributes: ['id', 'transactionType', 'tokens', 'description', 'createdAt']
    });

    return res.status(200).json({
      status: 'success',
      data: {
        transactions,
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
 * Initialize trial for new user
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

    // Get user from our database
    const user = await userService.getUserByAuth0Id(auth0Id);
    if (!user) {
      return res.status(404).json({
        status: 'error',
        message: 'User not found'
      });
    }
    const userId = user.id;

    // Check if user already has trial
    const userRecord = await User.findByPk(userId);
    if (!userRecord) {
      return res.status(404).json({
        status: 'error',
        message: 'User record not found'
      });
    }

    // Check if user already has an active subscription (can't initialize trial)
    if (userRecord.subscriptionStatus === 'active') {
      return res.status(400).json({
        status: 'error',
        message: 'You already have an active subscription'
      });
    }

    // Check if user already received trial tokens
    if (userRecord.trialTokensRemaining > 0) {
      return res.status(400).json({
        status: 'error',
        message: 'Trial already initialized'
      });
    }

    await tokenTrackingService.initializeTrial(userId);
    
    const updatedBalance = await tokenTrackingService.getTokenBalance(userId);
    
    logger.info(`Trial initialized for user ${userId}`);
    
    return res.status(200).json({
      status: 'success',
      message: 'Trial initialized successfully',
      data: updatedBalance
    });
  } catch (error: any) {
    logger.error('Error initializing trial:', error);
    next(error);
  }
};

/**
 * Check trial status for authenticated user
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

    // Get user from our database
    const user = await userService.getUserByAuth0Id(auth0Id);
    if (!user) {
      return res.status(404).json({
        status: 'error',
        message: 'User not found'
      });
    }
    const userId = user.id;

    const userRecord = await User.findByPk(userId, {
      attributes: ['subscriptionStatus', 'trialTokensRemaining', 'tokenBalance']
    });

    if (!userRecord) {
      return res.status(404).json({
        status: 'error',
        message: 'User record not found'
      });
    }

    // Token-based trial: active if tokens remain, no time expiry
    const hasTrialTokens = userRecord.trialTokensRemaining > 0;
    const hasSubscription = userRecord.subscriptionStatus === 'active';
    let status = '';

    if (hasSubscription) {
      status = 'subscribed';
    } else if (hasTrialTokens) {
      status = 'trial_active';
    } else {
      status = 'trial_exhausted';
    }

    return res.status(200).json({
      status: 'success',
      data: {
        isTrialActive: hasTrialTokens && !hasSubscription,
        trialTokensRemaining: userRecord.trialTokensRemaining,
        status,
        subscriptionStatus: userRecord.subscriptionStatus,
        tokenBalance: userRecord.tokenBalance
      }
    });
  } catch (error: any) {
    logger.error('Error getting trial status:', error);
    next(error);
  }
};

/**
 * Estimate token cost for a chat message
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

    // Basic token estimation algorithm
    const baseTokens = 100;
    const wordCount = message.split(' ').length;
    
    // Check for keywords that indicate complex operations
    const complexKeywords = ['summarize', 'analyze', 'compare', 'explain', 'research', 'detailed', 'comprehensive'];
    const hasComplexOperation = complexKeywords.some(keyword => 
      message.toLowerCase().includes(keyword)
    );
    
    const complexityMultiplier = hasComplexOperation ? 2.5 : 1.0;
    const estimatedTokens = Math.ceil(baseTokens + (wordCount * 2) * complexityMultiplier);

    return res.status(200).json({
      status: 'success',
      data: {
        estimatedTokens,
        wordCount,
        hasComplexOperation,
        baseTokens,
        complexityMultiplier
      }
    });
  } catch (error: any) {
    logger.error('Error estimating tokens:', error);
    next(error);
  }
};

/**
 * Process chat message with token consumption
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

    // Get user from our database
    const user = await userService.getUserByAuth0Id(auth0Id);
    if (!user) {
      return res.status(404).json({
        status: 'error',
        message: 'User not found'
      });
    }
    const userId = user.id;

    const { message, chatSessionId } = req.body;
    
    if (!message || !chatSessionId) {
      return res.status(400).json({
        status: 'error',
        message: 'Message content and chat session ID are required'
      });
    }

    // Estimate token consumption for this message
    const baseTokens = 100;
    const wordCount = message.split(' ').length;
    
    // Check for keywords that indicate complex operations
    const complexKeywords = ['summarize', 'analyze', 'compare', 'explain', 'research', 'detailed', 'comprehensive'];
    const hasComplexOperation = complexKeywords.some((keyword: string) => 
      message.toLowerCase().includes(keyword)
    );
    
    const complexityMultiplier = hasComplexOperation ? 2.5 : 1.0;
    const estimatedTokens = Math.ceil(baseTokens + (wordCount * 2) * complexityMultiplier);

    try {
      // Consume tokens for this message
      const tokenResult = await tokenTrackingService.consumeTokens(
        userId, 
        estimatedTokens, 
        chatSessionId,
        `Chat message: ${message.substring(0, 50)}...`
      );
      
      if (!tokenResult.success) {
        return res.status(402).json({
          status: 'error',
          code: 'INSUFFICIENT_TOKENS',
          message: 'Insufficient tokens to process message',
          data: {
            required: estimatedTokens,
            available: tokenResult.balance + tokenResult.trialTokens,
            trialTokens: tokenResult.trialTokens,
            paidTokens: tokenResult.balance
          }
        });
      }
      
      logger.info(`Consumed ${estimatedTokens} tokens for user ${userId}. Remaining: ${tokenResult.balance} paid, ${tokenResult.trialTokens} trial`);
      
      return res.status(200).json({
        status: 'success',
        message: 'Tokens consumed successfully',
        data: {
          tokensConsumed: estimatedTokens,
          remainingBalance: tokenResult.balance,
          remainingTrialTokens: tokenResult.trialTokens
        }
      });
    } catch (error: any) {
      if (error instanceof InsufficientTokensError) {
        return res.status(402).json({
          status: 'error',
          code: 'INSUFFICIENT_TOKENS',
          message: error.message,
          data: {
            required: error.required,
            available: error.available,
            trialTokens: error.trialTokens,
            paidTokens: error.paidTokens
          }
        });
      }
      
      logger.error('Error during token consumption:', error);
      throw error;
    }
  } catch (error: any) {
    logger.error('Error processing chat message:', error);
    next(error);
  }
};

/**
 * Create a checkout session for subscription
 * @route POST /api/billing/create-checkout-session
 */
export const createCheckoutSession = async (req: Request, res: Response, next: NextFunction) => {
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

    // Phase 16: accept either { surface: 'creator' | 'studio' } (preferred) or legacy { priceId }.
    // When surface is provided, resolve the priceId server-side via SubscriptionPlan lookup so
    // clients never send raw priceIds (T-16-11).
    const { surface, priceId: bodyPriceId } = req.body as {
      surface?: string;
      priceId?: string;
    };

    let priceId: string | undefined;

    if (surface !== undefined) {
      // Whitelist to 'creator' | 'studio'
      if (surface !== 'creator' && surface !== 'studio') {
        return res.status(400).json({
          status: 'error',
          message: 'Invalid surface. Must be "creator" or "studio".'
        });
      }

      const plan = await SubscriptionPlan.findOne({
        where: { productSurface: surface, isActive: true }
      });

      if (!plan || !plan.stripePriceId) {
        return res.status(400).json({
          status: 'error',
          message: 'No active plan available for this surface'
        });
      }

      priceId = plan.stripePriceId;
    } else if (bodyPriceId) {
      // Backward compatibility: legacy callers may still send priceId directly.
      priceId = bodyPriceId;
    } else {
      return res.status(400).json({
        status: 'error',
        message: 'Missing surface or priceId in request body'
      });
    }

    // Validate price ID
    if (!await stripeService.validatePriceId(priceId)) {
      return res.status(400).json({
        status: 'error',
        message: 'Invalid price ID'
      });
    }

    // Get success/cancel URLs from environment or request
    const baseUrl = process.env.APP_BASE_URL || `${req.protocol}://${req.get('host')}`;
    const successUrl = `${baseUrl}/settings/billing`;
    const cancelUrl = `${baseUrl}/settings/billing`;

    const result = await stripeService.createCheckoutSession(
      user.id,
      priceId,
      successUrl,
      cancelUrl
    );

    logger.info(`Checkout session created for user ${user.id}: ${result.sessionId}`);

    return res.status(200).json({
      status: 'success',
      data: {
        sessionId: result.sessionId,
        url: result.url
      }
    });
  } catch (error: any) {
    logger.error('Error creating checkout session:', error);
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
        'tokenBalance',
        'trialTokensRemaining',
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