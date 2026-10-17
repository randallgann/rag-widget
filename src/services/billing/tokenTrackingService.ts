import { Transaction } from 'sequelize';
import sequelize from '../../config/db';
import User, { SubscriptionStatus } from '../../db/models/User';
import TokenTransaction from '../../db/models/TokenTransaction';
import ChatMessage from '../../db/models/ChatMessage';
import ModelPricing from '../../db/models/ModelPricing';
import { logger } from '../../config/logger';
import { usdMicrosToTokens } from '../programmaticApiKey/costGovernance';
import {
  ActualTokenUsage,
  ReconciliationResult,
  RECONCILIATION_THRESHOLDS
} from '../../types/tokenUsage';

export interface TokenConsumptionResult {
  success: boolean;
  balance: number;
  trialTokens: number;
  error?: string;
}

export interface ModelAwareTokenConsumptionResult extends TokenConsumptionResult {
  tokensConsumed: number;      // Plan tokens deducted
  actualTokensUsed: number;    // Original LLM tokens
  multiplier: number;          // Applied multiplier
}

export interface TokenBalanceInfo {
  tokenBalance: number;
  trialTokensRemaining: number;
  subscriptionStatus: string;
}

export class InsufficientTokensError extends Error {
  public required: number;
  public available: number;
  public trialTokens: number;
  public paidTokens: number;

  constructor(message: string, details: { required: number; available: number; trialTokens: number; paidTokens: number }) {
    super(message);
    this.name = 'InsufficientTokensError';
    this.required = details.required;
    this.available = details.available;
    this.trialTokens = details.trialTokens;
    this.paidTokens = details.paidTokens;
  }
}

export interface IngestDebitResult {
  /** Wallet tokens deducted (derived from usdMicros, rounded up). */
  tokens: number;
  trialTokensUsed: number;
  paidTokensUsed: number;
  /** True when this job was already debited; nothing was deducted this time. */
  alreadyDebited: boolean;
  tokenTransactionId: string;
}

export interface IngestRefundResult {
  tokens: number;
  tokenTransactionId: string;
}

export interface X402CreditResult {
  /** Wallet tokens credited (same conversion as the ingest debit, rounded up). */
  tokens: number;
  /** True when this payment was already credited; nothing was added this time. */
  alreadyCredited: boolean;
  tokenTransactionId: string;
}

export class TokenTrackingService {
  /**
   * Consume tokens for a user, using trial tokens first, then paid tokens
   */
  async consumeTokens(
    userId: string,
    tokens: number,
    sessionId: string,
    description?: string
  ): Promise<TokenConsumptionResult> {
    const transaction = await sequelize.transaction();

    try {
      // Row lock (SELECT ... FOR UPDATE): concurrent consumers serialize on the
      // user row so balances can't be double-spent under agent concurrency (B5)
      const user = await User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!user) {
        await transaction.rollback();
        return {
          success: false,
          balance: 0,
          trialTokens: 0,
          error: 'User not found'
        };
      }

      // Block users with payment_required status (token debt)
      if (user.subscriptionStatus === 'payment_required') {
        await transaction.rollback();
        logger.warn(`User ${userId} blocked from consuming tokens: payment_required status (token debt)`);
        return {
          success: false,
          balance: user.tokenBalance,
          trialTokens: user.trialTokensRemaining,
          error: 'Payment required: please purchase tokens to continue'
        };
      }

      let tokensConsumed = 0;
      let trialTokensUsed = 0;
      let paidTokensUsed = 0;
      
      // Use trial tokens first
      if (user.trialTokensRemaining > 0) {
        trialTokensUsed = Math.min(tokens, user.trialTokensRemaining);
        tokensConsumed += trialTokensUsed;
      }
      
      // Use paid tokens if needed
      const remainingNeeded = tokens - tokensConsumed;
      if (remainingNeeded > 0) {
        if (user.tokenBalance >= remainingNeeded) {
          paidTokensUsed = remainingNeeded;
          tokensConsumed += paidTokensUsed;
        } else {
          await transaction.rollback();
          return { 
            success: false, 
            balance: user.tokenBalance, 
            trialTokens: user.trialTokensRemaining,
            error: 'Insufficient tokens'
          };
        }
      }
      
      // Update user balances
      await user.update({
        trialTokensRemaining: user.trialTokensRemaining - trialTokensUsed,
        tokenBalance: user.tokenBalance - paidTokensUsed
      }, { transaction });
      
      // Record transaction
      await TokenTransaction.create({
        userId,
        transactionType: 'consumption',
        tokens: -tokens,
        chatSessionId: sessionId,
        description: description || `Token consumption for chat session`
      }, { transaction });
      
      await transaction.commit();
      
      // Broadcast balance update via WebSocket (if available)
      await this.broadcastBalanceUpdate(userId);
      
      logger.info(`Consumed ${tokens} tokens for user ${userId}. Trial: ${trialTokensUsed}, Paid: ${paidTokensUsed}`);

      return {
        success: true,
        balance: user.tokenBalance - paidTokensUsed,
        trialTokens: user.trialTokensRemaining - trialTokensUsed
      };
    } catch (error: unknown) {
      await transaction.rollback();
      logger.error('Error consuming tokens:', error);
      throw error;
    }
  }

  /**
   * Get the token multiplier for a specific model
   */
  async getModelMultiplier(modelId: string): Promise<number> {
    try {
      const modelPricing = await ModelPricing.findOne({
        where: { modelId, isActive: true }
      });
      return modelPricing?.tokenMultiplier || 1;
    } catch (error: unknown) {
      logger.error('Error getting model multiplier:', error);
      return 1; // Default to 1x if error
    }
  }

  /**
   * Consume tokens with model-based multiplier
   * This method applies the appropriate multiplier based on the model used
   */
  async consumeTokensWithMultiplier(
    userId: string,
    actualTokensUsed: number,
    modelId: string,
    sessionId: string,
    description?: string,
    apiKeyId?: string
  ): Promise<ModelAwareTokenConsumptionResult> {
    const transaction = await sequelize.transaction();

    try {
      // Get model multiplier
      const multiplier = await this.getModelMultiplier(modelId);

      // Calculate tokens to consume (with multiplier)
      const tokensToConsume = Math.ceil(actualTokensUsed * multiplier);

      // Row lock (SELECT ... FOR UPDATE): concurrent consumers serialize on the
      // user row so balances can't be double-spent under agent concurrency (B5)
      const user = await User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!user) {
        await transaction.rollback();
        return {
          success: false,
          balance: 0,
          trialTokens: 0,
          tokensConsumed: 0,
          actualTokensUsed,
          multiplier,
          error: 'User not found'
        };
      }

      // Block users with payment_required status (token debt)
      if (user.subscriptionStatus === 'payment_required') {
        await transaction.rollback();
        logger.warn(`User ${userId} blocked from consuming tokens: payment_required status (token debt)`);
        return {
          success: false,
          balance: user.tokenBalance,
          trialTokens: user.trialTokensRemaining,
          tokensConsumed: 0,
          actualTokensUsed,
          multiplier,
          error: 'Payment required: please purchase tokens to continue'
        };
      }

      let tokensConsumed = 0;
      let trialTokensUsed = 0;
      let paidTokensUsed = 0;

      // Use trial tokens first
      if (user.trialTokensRemaining > 0) {
        trialTokensUsed = Math.min(tokensToConsume, user.trialTokensRemaining);
        tokensConsumed += trialTokensUsed;
      }

      // Use paid tokens if needed
      const remainingNeeded = tokensToConsume - tokensConsumed;
      if (remainingNeeded > 0) {
        if (user.tokenBalance >= remainingNeeded) {
          paidTokensUsed = remainingNeeded;
          tokensConsumed += paidTokensUsed;
        } else {
          await transaction.rollback();
          return {
            success: false,
            balance: user.tokenBalance,
            trialTokens: user.trialTokensRemaining,
            tokensConsumed: 0,
            actualTokensUsed,
            multiplier,
            error: 'Insufficient tokens'
          };
        }
      }

      // Update user balances
      await user.update({
        trialTokensRemaining: user.trialTokensRemaining - trialTokensUsed,
        tokenBalance: user.tokenBalance - paidTokensUsed
      }, { transaction });

      // Record transaction with model info (and per-key attribution when
      // consumption came through a programmatic API key, B5)
      await TokenTransaction.create({
        userId,
        transactionType: 'consumption',
        tokens: -tokensToConsume,
        chatSessionId: sessionId,
        description: description || `${modelId} (${multiplier}x): ${actualTokensUsed} actual tokens`,
        modelId,
        actualTokensUsed,
        multiplierApplied: multiplier,
        apiKeyId: apiKeyId || null
      }, { transaction });

      await transaction.commit();

      // Broadcast balance update via WebSocket
      await this.broadcastBalanceUpdate(userId);

      logger.info(
        `Consumed ${tokensToConsume} tokens for user ${userId} (${modelId} @ ${multiplier}x). ` +
        `Actual: ${actualTokensUsed}, Trial: ${trialTokensUsed}, Paid: ${paidTokensUsed}`
      );

      return {
        success: true,
        balance: user.tokenBalance - paidTokensUsed,
        trialTokens: user.trialTokensRemaining - trialTokensUsed,
        tokensConsumed: tokensToConsume,
        actualTokensUsed,
        multiplier
      };
    } catch (error: unknown) {
      await transaction.rollback();
      logger.error('Error consuming tokens with multiplier:', error);
      throw error;
    }
  }

  /**
   * Add tokens to a user's account (typically from a purchase)
   */
  async addTokens(userId: string, tokens: number, stripeChargeId: string): Promise<void> {
    const transaction = await sequelize.transaction();
    
    try {
      await User.increment('tokenBalance', { 
        by: tokens, 
        where: { id: userId },
        transaction 
      });
      
      await TokenTransaction.create({
        userId,
        transactionType: 'purchase',
        tokens,
        stripeChargeId,
        description: `Token purchase: ${tokens} tokens`
      }, { transaction });
      
      await transaction.commit();
      await this.broadcastBalanceUpdate(userId);
      
      logger.info(`Added ${tokens} tokens to user ${userId} from charge ${stripeChargeId}`);
    } catch (error: unknown) {
      await transaction.rollback();
      logger.error('Error adding tokens:', error);
      throw error;
    }
  }
  
  /**
   * Refund tokens to a user's account
   */
  async refundTokens(userId: string, tokens: number, reason: string): Promise<void> {
    const transaction = await sequelize.transaction();
    
    try {
      await User.increment('tokenBalance', { 
        by: tokens, 
        where: { id: userId },
        transaction 
      });
      
      await TokenTransaction.create({
        userId,
        transactionType: 'refund',
        tokens,
        description: `Token refund: ${reason}`
      }, { transaction });
      
      await transaction.commit();
      await this.broadcastBalanceUpdate(userId);
      
      logger.info(`Refunded ${tokens} tokens to user ${userId}. Reason: ${reason}`);
    } catch (error: unknown) {
      await transaction.rollback();
      logger.error('Error refunding tokens:', error);
      throw error;
    }
  }
  
  /**
   * Debit a Transcription API ingest job (T1) on the CALLER's transaction, so the job
   * row, the debit and the Video rows commit or roll back together. Locks the user row
   * (SELECT ... FOR UPDATE), converts USD micros to tokens (rounded up), and spends
   * trial tokens first, then paid — the same order as consumeTokensWithMultiplier.
   *
   * Idempotent per job: if an 'ingest' transaction for ingestJobId already exists it is
   * returned and nothing is deducted. Throws InsufficientTokensError (the caller rolls
   * back and answers 402). Does not broadcast; call broadcastBalanceUpdate after commit.
   *
   * transactionType 'consumption' with ingestJobId null is the flat-fee collection query
   * (T1-P3): a USD-priced charge that counts as a query. With no job id there is nothing
   * to be idempotent on, so every call debits.
   */
  async debitUsd(
    userId: string,
    usdMicros: number,
    description: string,
    apiKeyId: string | null,
    ingestJobId: string | null,
    transaction: Transaction,
    transactionType: 'ingest' | 'consumption' = 'ingest'
  ): Promise<IngestDebitResult> {
    const tokens = usdMicrosToTokens(usdMicros);
    const user = await User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!user) {
      throw new Error(`User ${userId} not found`);
    }

    const existing = ingestJobId
      ? await TokenTransaction.findOne({ where: { ingestJobId, transactionType }, transaction })
      : null;
    if (existing) {
      return {
        tokens: -existing.tokens,
        trialTokensUsed: 0,
        paidTokensUsed: 0,
        alreadyDebited: true,
        tokenTransactionId: existing.id
      };
    }

    const available = user.trialTokensRemaining + user.tokenBalance;
    if (user.subscriptionStatus === 'payment_required' || available < tokens) {
      throw new InsufficientTokensError(
        user.subscriptionStatus === 'payment_required'
          ? 'Payment required: please purchase tokens to continue'
          : `Insufficient tokens: ingest needs ${tokens}, wallet holds ${available}`,
        { required: tokens, available, trialTokens: user.trialTokensRemaining, paidTokens: user.tokenBalance }
      );
    }

    const trialTokensUsed = Math.min(tokens, user.trialTokensRemaining);
    const paidTokensUsed = tokens - trialTokensUsed;

    await user.update({
      trialTokensRemaining: user.trialTokensRemaining - trialTokensUsed,
      tokenBalance: user.tokenBalance - paidTokensUsed
    }, { transaction });

    const record = await TokenTransaction.create({
      userId,
      transactionType,
      tokens: -tokens,
      description,
      apiKeyId: apiKeyId || null,
      ingestJobId
    }, { transaction });

    logger.info(
      `Debited ${transactionType} ${ingestJobId ?? description}: ${usdMicros} USD micros = ${tokens} tokens for user ${userId} ` +
      `(trial ${trialTokensUsed}, paid ${paidTokensUsed})`
    );

    return { tokens, trialTokensUsed, paidTokensUsed, alreadyDebited: false, tokenTransactionId: record.id };
  }

  /**
   * Refund one failed video of an ingest job, on the caller's transaction. Exactly once
   * per (job, video): a second call finds the 'ingest-refund:<videoId>' row and returns
   * null. The tokens use the same conversion as the debit, capped so a job's refunds can
   * never exceed what the job was debited (per-video round-up could otherwise overshoot).
   * Credits the paid balance, like refundTokens.
   */
  async refundIngest(
    userId: string,
    usdMicros: number,
    ingestJobId: string,
    videoId: string,
    transaction: Transaction
  ): Promise<IngestRefundResult | null> {
    const description = `ingest-refund:${videoId}`;
    const user = await User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!user) {
      throw new Error(`User ${userId} not found`);
    }

    const already = await TokenTransaction.findOne({
      where: { ingestJobId, transactionType: 'refund', description },
      transaction
    });
    if (already) {
      return null;
    }

    const debit = await TokenTransaction.findOne({
      where: { ingestJobId, transactionType: 'ingest' },
      transaction
    });
    if (!debit) {
      return null;
    }
    const refundedSoFar = Number(await TokenTransaction.sum('tokens', {
      where: { ingestJobId, transactionType: 'refund' },
      transaction
    })) || 0;
    const tokens = Math.min(usdMicrosToTokens(usdMicros), Math.max(0, -debit.tokens - refundedSoFar));
    if (tokens <= 0) {
      return null;
    }

    await user.update({ tokenBalance: user.tokenBalance + tokens }, { transaction });
    const record = await TokenTransaction.create({
      userId,
      transactionType: 'refund',
      tokens,
      description,
      apiKeyId: debit.apiKeyId,
      ingestJobId
    }, { transaction });

    logger.info(`Refunded ${tokens} tokens to user ${userId} for failed video ${videoId} of ingest job ${ingestJobId}`);
    return { tokens, tokenTransactionId: record.id };
  }

  /**
   * Credit a settled x402 payment to the payer's shadow wallet (T3, ruling R2), on the
   * CALLER's transaction, so the ledger row, the credit and the ingest debit that follows
   * commit or roll back together. Locks the user row (SELECT ... FOR UPDATE) and converts
   * USD micros to tokens with usdMicrosToTokens — the conversion debitUsd uses — so a
   * settled payment credits exactly what the job it pays for debits.
   *
   * Idempotent per payment: if an 'x402_credit' transaction for x402PaymentId already
   * exists it is returned and nothing is added. Credits the paid balance; credits never
   * leave the shadow wallet (there are no on-chain refunds). Does not broadcast.
   */
  async creditUsd(
    userId: string,
    usdMicros: number,
    description: string,
    x402PaymentId: string,
    transaction: Transaction
  ): Promise<X402CreditResult> {
    if (!Number.isSafeInteger(usdMicros) || usdMicros <= 0) {
      throw new Error(`creditUsd needs a positive whole number of USD micros, got ${usdMicros}`);
    }
    const tokens = usdMicrosToTokens(usdMicros);
    const user = await User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!user) {
      throw new Error(`User ${userId} not found`);
    }

    const existing = await TokenTransaction.findOne({
      where: { x402PaymentId, transactionType: 'x402_credit' },
      transaction
    });
    if (existing) {
      return { tokens: existing.tokens, alreadyCredited: true, tokenTransactionId: existing.id };
    }

    await user.update({ tokenBalance: user.tokenBalance + tokens }, { transaction });
    const record = await TokenTransaction.create({
      userId,
      transactionType: 'x402_credit',
      tokens,
      description,
      x402PaymentId
    }, { transaction });

    logger.info(`Credited x402 payment ${x402PaymentId}: ${usdMicros} USD micros = ${tokens} tokens to user ${userId}`);
    return { tokens, alreadyCredited: false, tokenTransactionId: record.id };
  }

  /**
   * Get current token balance for a user
   */
  async getTokenBalance(userId: string): Promise<TokenBalanceInfo | null> {
    try {
      const user = await User.findByPk(userId, {
        attributes: ['tokenBalance', 'trialTokensRemaining', 'subscriptionStatus']
      });
      
      if (!user) {
        return null;
      }
      
      return {
        tokenBalance: user.tokenBalance,
        trialTokensRemaining: user.trialTokensRemaining,
        subscriptionStatus: user.subscriptionStatus
      };
    } catch (error: unknown) {
      logger.error('Error getting token balance:', error);
      throw error;
    }
  }
  
  /**
   * Check if user has sufficient tokens for a transaction
   */
  async hasInsufficientTokens(userId: string, requiredTokens: number): Promise<boolean> {
    const balance = await this.getTokenBalance(userId);
    if (!balance) return true;
    
    const totalAvailable = balance.tokenBalance + balance.trialTokensRemaining;
    return totalAvailable < requiredTokens;
  }
  
  /**
   * Initialize trial for a new user
   * Token-based trial: tokens are valid until consumed (no time expiry)
   */
  async initializeTrial(userId: string): Promise<void> {
    const transaction = await sequelize.transaction();
    const trialTokens = parseInt(process.env.FREE_TRIAL_TOKENS || '10000', 10);

    try {
      await User.update({
        trialTokensRemaining: trialTokens,
        subscriptionStatus: 'none' // User is on trial but no subscription
      }, {
        where: { id: userId },
        transaction
      });

      // Record the trial grant
      await TokenTransaction.create({
        userId,
        transactionType: 'trial_grant',
        tokens: trialTokens,
        description: 'Free trial tokens granted'
      }, { transaction });

      await transaction.commit();

      logger.info(`Trial initialized for user ${userId}: ${trialTokens} tokens (no time expiry)`);
    } catch (error: unknown) {
      await transaction.rollback();
      logger.error('Error initializing trial:', error);
      throw error;
    }
  }
  
  /**
   * Reconcile actual token usage with estimated consumption
   * This is called after receiving actual token counts from chat-copilot
   *
   * SECURITY: Uses pessimistic locking and idempotency checks to prevent
   * race conditions that could lead to double-crediting or incorrect balances.
   */
  async reconcileTokenUsage(
    userId: string,
    messageId: string,
    chatSessionId: string,
    actualUsage: ActualTokenUsage
  ): Promise<ReconciliationResult> {
    // Start transaction immediately to ensure all operations are atomic
    const transaction = await sequelize.transaction();

    try {
      // IDEMPOTENCY CHECK: Check if this message has already been reconciled
      // This prevents duplicate reconciliations from concurrent requests
      const existingMessage = await ChatMessage.findByPk(messageId, { transaction });

      if (existingMessage?.tokenUsage) {
        const existingUsage = existingMessage.tokenUsage as ActualTokenUsage;
        if (existingUsage.reconciled) {
          await transaction.rollback();
          logger.warn(`Message ${messageId} has already been reconciled at ${existingUsage.reconciledAt}. Ignoring duplicate request.`);

          // Return the existing reconciliation result
          const balance = await this.getTokenBalance(userId);
          return {
            originalEstimate: existingUsage.estimatedTokens || 0,
            actualUsage: existingUsage.totalTokens,
            difference: 0,
            percentDifference: 0,
            adjustmentApplied: false,
            adjustmentAmount: 0,
            adjustmentDirection: 'none',
            newBalance: {
              tokenBalance: balance?.tokenBalance || 0,
              trialTokensRemaining: balance?.trialTokensRemaining || 0
            }
          };
        }
      }

      // PESSIMISTIC LOCK: Lock the user record to prevent concurrent balance modifications
      const user = await User.findByPk(userId, {
        transaction,
        lock: transaction.LOCK.UPDATE  // SELECT FOR UPDATE
      });

      if (!user) {
        await transaction.rollback();
        throw new Error(`User ${userId} not found`);
      }

      // Find the original consumption transaction WITHIN the locked transaction
      // This ensures consistency between reading the transaction and applying adjustments
      const originalTransaction = await TokenTransaction.findOne({
        where: {
          userId,
          chatSessionId,
          transactionType: 'consumption'
        },
        order: [['createdAt', 'DESC']],
        transaction
      });

      // If no original consumption found, just store the actual usage
      if (!originalTransaction) {
        logger.warn(`No original consumption found for message ${messageId} in session ${chatSessionId}`);

        // Mark as reconciled with the actual usage
        const usageWithReconciliation: ActualTokenUsage = {
          ...actualUsage,
          reconciled: true,
          reconciledAt: new Date().toISOString()
        };

        await ChatMessage.update(
          { tokenUsage: usageWithReconciliation },
          { where: { id: messageId }, transaction }
        );

        await transaction.commit();

        return {
          originalEstimate: 0,
          actualUsage: actualUsage.totalTokens,
          difference: actualUsage.totalTokens,
          percentDifference: 100,
          adjustmentApplied: false,
          adjustmentAmount: 0,
          adjustmentDirection: 'none',
          newBalance: {
            tokenBalance: user.tokenBalance,
            trialTokensRemaining: user.trialTokensRemaining
          }
        };
      }

      const estimatedTokens = Math.abs(originalTransaction.tokens);
      const actualTokens = actualUsage.totalTokens;
      const difference = actualTokens - estimatedTokens;
      const percentDifference = estimatedTokens > 0
        ? Math.abs(difference) / estimatedTokens
        : 1;

      // Determine if adjustment is needed
      const shouldAdjust =
        percentDifference > RECONCILIATION_THRESHOLDS.PERCENT_THRESHOLD ||
        Math.abs(difference) > RECONCILIATION_THRESHOLDS.ABSOLUTE_THRESHOLD;

      // Prepare usage data with reconciliation tracking
      const usageWithReconciliation: ActualTokenUsage = {
        ...actualUsage,
        estimatedTokens,
        reconciled: true,
        reconciledAt: new Date().toISOString()
      };

      if (!shouldAdjust) {
        // Just update the message with actual usage, no balance adjustment
        await ChatMessage.update(
          { tokenUsage: usageWithReconciliation },
          { where: { id: messageId }, transaction }
        );

        await transaction.commit();

        logger.info(
          `Token reconciliation for user ${userId}: estimated=${estimatedTokens}, actual=${actualTokens}, diff=${difference} (${(percentDifference * 100).toFixed(1)}%) - no adjustment needed`
        );

        return {
          originalEstimate: estimatedTokens,
          actualUsage: actualTokens,
          difference,
          percentDifference,
          adjustmentApplied: false,
          adjustmentAmount: 0,
          adjustmentDirection: 'none',
          newBalance: {
            tokenBalance: user.tokenBalance,
            trialTokensRemaining: user.trialTokensRemaining
          }
        };
      }

      // Apply adjustment with the already-locked user
      const result = await this.applyTokenAdjustmentLocked(
        user,
        userId,
        messageId,
        chatSessionId,
        difference,
        estimatedTokens,
        actualTokens,
        percentDifference,
        usageWithReconciliation,
        transaction
      );

      await transaction.commit();

      // Broadcast the updated balance (after commit)
      await this.broadcastBalanceUpdate(userId);

      return result;

    } catch (error: unknown) {
      await transaction.rollback();
      logger.error('Error in reconcileTokenUsage:', error);
      throw error;
    }
  }

  /**
   * Apply token adjustment with an already-locked user record
   * This is called within an existing transaction to maintain atomicity
   */
  private async applyTokenAdjustmentLocked(
    user: User,
    userId: string,
    messageId: string,
    chatSessionId: string,
    difference: number,
    estimatedTokens: number,
    actualTokens: number,
    percentDifference: number,
    actualUsage: ActualTokenUsage,
    transaction: Transaction
  ): Promise<ReconciliationResult> {
    let adjustmentDirection: 'credit' | 'debit' | 'none' = 'none';
    let newTokenBalance = user.tokenBalance;
    let newTrialTokensRemaining = user.trialTokensRemaining;

    if (difference > 0) {
      // Undercharged - need to deduct more tokens
      // Use the same priority: trial first, then paid
      adjustmentDirection = 'debit';

      let remainingToDeduct = difference;
      let trialDeduction = 0;
      let paidDeduction = 0;

      // Deduct from trial tokens first
      if (user.trialTokensRemaining > 0 && remainingToDeduct > 0) {
        trialDeduction = Math.min(user.trialTokensRemaining, remainingToDeduct);
        remainingToDeduct -= trialDeduction;
      }

      // Deduct remaining from paid tokens
      if (remainingToDeduct > 0 && user.tokenBalance >= remainingToDeduct) {
        paidDeduction = remainingToDeduct;
        remainingToDeduct = 0;
      }

      // If user doesn't have enough tokens, deduct what we can and record the shortfall
      let hasShortfall = false;
      if (remainingToDeduct > 0) {
        hasShortfall = true;
        paidDeduction = user.tokenBalance;
        const shortfallAmount = remainingToDeduct - user.tokenBalance;

        // Record the shortfall as a debt transaction
        await TokenTransaction.create({
          userId,
          transactionType: 'adjustment_shortfall',
          tokens: -shortfallAmount,
          description: `Adjustment shortfall: insufficient balance. Owed: ${shortfallAmount} tokens`,
          chatSessionId
        }, { transaction });

        logger.error(
          `User ${userId} has token debt of ${shortfallAmount}. Account flagged as payment_required.`
        );
      }

      newTrialTokensRemaining = user.trialTokensRemaining - trialDeduction;
      newTokenBalance = user.tokenBalance - paidDeduction;

      // Update user balance and flag account if there's a shortfall
      const updateData: { trialTokensRemaining: number; tokenBalance: number; subscriptionStatus?: SubscriptionStatus } = {
        trialTokensRemaining: newTrialTokensRemaining,
        tokenBalance: newTokenBalance
      };

      if (hasShortfall) {
        updateData.subscriptionStatus = 'payment_required';
      }

      await user.update(updateData, { transaction });

      await TokenTransaction.create({
        userId,
        transactionType: 'adjustment',
        tokens: -(trialDeduction + paidDeduction),
        description: `Adjustment: actual usage (${actualTokens}) exceeded estimate (${estimatedTokens}) by ${difference} tokens`,
        chatSessionId
      }, { transaction });

      logger.info(
        `Applied debit adjustment for user ${userId}: ${trialDeduction + paidDeduction} tokens (trial: ${trialDeduction}, paid: ${paidDeduction})`
      );

    } else {
      // Overcharged - need to credit back tokens
      adjustmentDirection = 'credit';
      const creditAmount = Math.abs(difference);

      newTokenBalance = user.tokenBalance + creditAmount;

      // Credit back to paid balance (not trial)
      await user.update({
        tokenBalance: newTokenBalance
      }, { transaction });

      await TokenTransaction.create({
        userId,
        transactionType: 'adjustment',
        tokens: creditAmount,
        description: `Adjustment: estimate (${estimatedTokens}) exceeded actual usage (${actualTokens}) by ${creditAmount} tokens`,
        chatSessionId
      }, { transaction });

      logger.info(`Applied credit adjustment for user ${userId}: ${creditAmount} tokens`);
    }

    // Update the message with actual token usage (includes reconciliation flag)
    await ChatMessage.update(
      { tokenUsage: actualUsage },
      { where: { id: messageId }, transaction }
    );

    return {
      originalEstimate: estimatedTokens,
      actualUsage: actualTokens,
      difference,
      percentDifference,
      adjustmentApplied: true,
      adjustmentAmount: Math.abs(difference),
      adjustmentDirection,
      newBalance: {
        tokenBalance: newTokenBalance,
        trialTokensRemaining: newTrialTokensRemaining
      }
    };
  }

  /**
   * Broadcast balance update via WebSocket (placeholder for now)
   */
  async broadcastBalanceUpdate(userId: string): Promise<void> {
    try {
      const balance = await this.getTokenBalance(userId);
      if (!balance) return;
      
      // TODO: Integrate with existing WebSocket infrastructure
      // const io = getSocketIOInstance();
      // if (io) {
      //   io.to(`user_${userId}`).emit('balanceUpdate', balance);
      // }
      
      logger.debug(`Balance update for user ${userId}:`, balance);
    } catch (error: unknown) {
      logger.error('Error broadcasting balance update:', error);
      // Don't throw - this is not critical
    }
  }
}

export const tokenTrackingService = new TokenTrackingService();