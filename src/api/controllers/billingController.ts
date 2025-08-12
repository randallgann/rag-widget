import { Request, Response, NextFunction } from 'express';
import { logger } from '../../config/logger';
import { stripeService } from '../../services/billing/stripeService';
import { tokenTrackingService, InsufficientTokensError } from '../../services/billing/tokenTrackingService';
import { userService } from '../../services/userService';
import SubscriptionPlan from '../../db/models/SubscriptionPlan';
import PaymentIntent from '../../db/models/PaymentIntent';
import TokenTransaction from '../../db/models/TokenTransaction';
import User from '../../db/models/User';
import { validateAuth0Token } from '../middlewares/auth';

/**
 * Create a payment intent for token purchase
 * @route POST /api/billing/create-payment-intent
 */
export const createPaymentIntent = async (req: Request, res: Response, next: NextFunction) => {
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

    const { tokens } = req.body;
    
    if (!tokens || tokens <= 0) {
      return res.status(400).json({
        status: 'error',
        message: 'Valid token amount is required'
      });
    }

    const result = await stripeService.createPaymentIntent(userId, tokens);
    
    logger.info(`Payment intent created for user ${userId}: ${tokens} tokens`);
    
    return res.status(200).json({
      status: 'success',
      data: {
        clientSecret: result.clientSecret,
        paymentIntentId: result.paymentIntentId
      }
    });
  } catch (error: any) {
    logger.error('Error creating payment intent:', error);
    next(error);
  }
};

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
      order: [['priceCents', 'ASC']],
      attributes: ['id', 'name', 'priceCents', 'tokensIncluded']
    });

    // Calculate price per token for each plan
    const plansWithMetrics = plans.map(plan => ({
      id: plan.id,
      name: plan.name,
      price: plan.priceCents / 100, // Convert to dollars
      priceCents: plan.priceCents,
      tokens: plan.tokensIncluded,
      pricePerToken: plan.priceCents / plan.tokensIncluded / 100, // Price per token in dollars
      savings: plan.name === 'Pro' ? 15 : plan.name === 'Business' ? 30 : 0
    }));

    return res.status(200).json({
      status: 'success',
      data: plansWithMetrics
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
 * Get payment intent status
 * @route GET /api/billing/payment-intent/:id
 */
export const getPaymentIntentStatus = async (req: Request, res: Response, next: NextFunction) => {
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

    const { id } = req.params;
    
    const paymentIntent = await PaymentIntent.findOne({
      where: { 
        stripePaymentIntentId: id,
        userId 
      },
      attributes: ['id', 'stripePaymentIntentId', 'amountCents', 'tokensToCredit', 'status', 'createdAt', 'completedAt']
    });

    if (!paymentIntent) {
      return res.status(404).json({
        status: 'error',
        message: 'Payment intent not found'
      });
    }

    return res.status(200).json({
      status: 'success',
      data: paymentIntent
    });
  } catch (error: any) {
    logger.error('Error getting payment intent status:', error);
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

    if (userRecord.subscriptionStatus !== 'trial' || userRecord.trialTokensRemaining <= 0) {
      return res.status(400).json({
        status: 'error',
        message: 'Trial already used or not available'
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
      attributes: ['subscriptionStatus', 'trialTokensRemaining', 'trialExpiresAt', 'tokenBalance']
    });

    if (!userRecord) {
      return res.status(404).json({
        status: 'error',
        message: 'User record not found'
      });
    }

    const now = new Date();
    let isTrialActive = false;
    let daysRemaining = 0;
    let reason = '';

    if (userRecord.subscriptionStatus === 'trial' && userRecord.trialExpiresAt) {
      if (now < userRecord.trialExpiresAt && userRecord.trialTokensRemaining > 0) {
        isTrialActive = true;
        daysRemaining = Math.ceil((userRecord.trialExpiresAt.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
      } else if (now >= userRecord.trialExpiresAt) {
        reason = 'expired';
      } else if (userRecord.trialTokensRemaining <= 0) {
        reason = 'tokens_exhausted';
      }
    } else {
      reason = 'not_in_trial';
    }

    return res.status(200).json({
      status: 'success',
      data: {
        isTrialActive,
        trialTokensRemaining: userRecord.trialTokensRemaining,
        trialExpiresAt: userRecord.trialExpiresAt,
        daysRemaining,
        reason,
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