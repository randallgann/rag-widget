import { Transaction } from 'sequelize';
import sequelize from '../../config/db';
import User from '../../db/models/User';
import TokenTransaction from '../../db/models/TokenTransaction';
import { logger } from '../../config/logger';

export interface TokenConsumptionResult {
  success: boolean;
  balance: number;
  trialTokens: number;
  error?: string;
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
      const user = await User.findByPk(userId, { transaction });
      if (!user) {
        await transaction.rollback();
        return { 
          success: false, 
          balance: 0, 
          trialTokens: 0,
          error: 'User not found'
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
    } catch (error: any) {
      await transaction.rollback();
      logger.error('Error consuming tokens:', error);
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
    } catch (error: any) {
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
    } catch (error: any) {
      await transaction.rollback();
      logger.error('Error refunding tokens:', error);
      throw error;
    }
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
    } catch (error: any) {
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
   */
  async initializeTrial(userId: string): Promise<void> {
    const transaction = await sequelize.transaction();
    
    try {
      const trialExpiry = new Date();
      trialExpiry.setDate(trialExpiry.getDate() + 7); // 7-day trial
      
      await User.update({
        trialTokensRemaining: 10000,
        trialExpiresAt: trialExpiry,
        subscriptionStatus: 'trial'
      }, { 
        where: { id: userId },
        transaction 
      });
      
      // Record the trial grant
      await TokenTransaction.create({
        userId,
        transactionType: 'trial_grant',
        tokens: 10000,
        description: 'Free trial tokens granted'
      }, { transaction });
      
      await transaction.commit();
      
      logger.info(`Trial initialized for user ${userId}: 10000 tokens, expires ${trialExpiry}`);
    } catch (error: any) {
      await transaction.rollback();
      logger.error('Error initializing trial:', error);
      throw error;
    }
  }
  
  /**
   * Broadcast balance update via WebSocket (placeholder for now)
   */
  private async broadcastBalanceUpdate(userId: string): Promise<void> {
    try {
      const balance = await this.getTokenBalance(userId);
      if (!balance) return;
      
      // TODO: Integrate with existing WebSocket infrastructure
      // const io = getSocketIOInstance();
      // if (io) {
      //   io.to(`user_${userId}`).emit('balanceUpdate', balance);
      // }
      
      logger.debug(`Balance update for user ${userId}:`, balance);
    } catch (error: any) {
      logger.error('Error broadcasting balance update:', error);
      // Don't throw - this is not critical
    }
  }
}

export const tokenTrackingService = new TokenTrackingService();