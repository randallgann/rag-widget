import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { ActualTokenUsage } from '../../../../src/types/tokenUsage';
// RECONCILIATION_THRESHOLDS type imported for future tests

// Mock sequelize and all models BEFORE importing the service
jest.mock('../../../../src/config/db', () => ({
  __esModule: true,
  default: {
    transaction: jest.fn(),
  },
}));

jest.mock('../../../../src/db/models/User', () => ({
  __esModule: true,
  default: {
    findByPk: jest.fn(),
    findOne: jest.fn(),
    update: jest.fn(),
    increment: jest.fn(),
  },
}));

jest.mock('../../../../src/db/models/TokenTransaction', () => ({
  __esModule: true,
  default: {
    findOne: jest.fn(),
    create: jest.fn(),
    sum: jest.fn(),
  },
}));

jest.mock('../../../../src/db/models/ChatMessage', () => ({
  __esModule: true,
  default: {
    findOne: jest.fn(),
    findByPk: jest.fn(),
    update: jest.fn(),
  },
}));

jest.mock('../../../../src/db/models/ModelPricing', () => ({
  __esModule: true,
  default: {
    findOne: jest.fn(),
  },
}));

jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

// costGovernance (usdMicrosToTokens) is loaded for real; only its key-service
// dependency is stubbed, since that would initialise more Sequelize models.
jest.mock('../../../../src/services/programmaticApiKey/programmaticApiKeyService', () => ({
  __esModule: true,
  programmaticApiKeyService: {},
}));

// Now import the service after mocks are set up
import { TokenTrackingService } from '../../../../src/services/billing/tokenTrackingService';
import User from '../../../../src/db/models/User';
import TokenTransaction from '../../../../src/db/models/TokenTransaction';
import ChatMessage from '../../../../src/db/models/ChatMessage';
import sequelize from '../../../../src/config/db';

// Type helpers for mocks
type MockFn = jest.Mock<any>;

describe('TokenTrackingService', () => {
  let tokenTrackingService: TokenTrackingService;

  // Test data
  const userId = 'test-user-id';
  const messageId = 'test-message-id';
  const chatSessionId = 'test-session-id';

  // Mock transaction with pessimistic locking support
  const mockTransaction = {
    commit: jest.fn(),
    rollback: jest.fn(),
    LOCK: {
      UPDATE: 'UPDATE',
      SHARE: 'SHARE',
    },
  };

  beforeEach(() => {
    jest.clearAllMocks();

    // Mock sequelize.transaction
    (sequelize.transaction as MockFn).mockResolvedValue(mockTransaction as any);

    tokenTrackingService = new TokenTrackingService();
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('reconcileTokenUsage', () => {
    describe('when no original consumption transaction is found', () => {
      it('should store actual usage and return result with no adjustment', async () => {
        // Arrange
        // First call: idempotency check - message exists but not reconciled
        (ChatMessage.findByPk as MockFn).mockResolvedValue({
          id: messageId,
          tokenUsage: null
        } as any);

        (TokenTransaction.findOne as MockFn).mockResolvedValue(null as any);
        (ChatMessage.update as MockFn).mockResolvedValue([1] as any);

        // Mock user fetch with pessimistic lock
        (User.findByPk as MockFn).mockResolvedValue({
          tokenBalance: 1000,
          trialTokensRemaining: 500,
          subscriptionStatus: 'active'
        } as any);

        const actualUsage: ActualTokenUsage = {
          totalTokens: 150,
          functionBreakdown: { responseCompletion: 150 }
        };

        // Act
        const result = await tokenTrackingService.reconcileTokenUsage(
          userId,
          messageId,
          chatSessionId,
          actualUsage
        );

        // Assert
        expect(result.originalEstimate).toBe(0);
        expect(result.actualUsage).toBe(150);
        expect(result.adjustmentApplied).toBe(false);
        expect(result.adjustmentDirection).toBe('none');

        // Verify idempotency check was performed
        expect(ChatMessage.findByPk).toHaveBeenCalledWith(messageId, { transaction: mockTransaction });

        // Verify user was fetched with pessimistic lock
        expect(User.findByPk).toHaveBeenCalledWith(userId, {
          transaction: mockTransaction,
          lock: mockTransaction.LOCK.UPDATE
        });

        // Verify ChatMessage was updated with actual usage + reconciliation flag
        expect(ChatMessage.update).toHaveBeenCalledWith(
          expect.objectContaining({
            tokenUsage: expect.objectContaining({
              totalTokens: 150,
              reconciled: true,
              reconciledAt: expect.any(String)
            })
          }),
          { where: { id: messageId }, transaction: mockTransaction }
        );
      });
    });

    describe('when difference is within threshold', () => {
      it('should not apply adjustment for small differences', async () => {
        // Arrange - estimate 100, actual 105 (5% difference, below 10% threshold)
        const estimatedTokens = 100;
        const actualTokens = 105;

        // Idempotency check - message not yet reconciled
        (ChatMessage.findByPk as MockFn).mockResolvedValue({
          id: messageId,
          tokenUsage: null
        } as any);

        (TokenTransaction.findOne as MockFn).mockResolvedValue({
          id: 'transaction-id',
          userId,
          transactionType: 'consumption',
          tokens: -estimatedTokens, // Stored as negative for consumption
          chatSessionId,
        } as any);

        (ChatMessage.update as MockFn).mockResolvedValue([1] as any);

        (User.findByPk as MockFn).mockResolvedValue({
          tokenBalance: 1000,
          trialTokensRemaining: 500,
          subscriptionStatus: 'active'
        } as any);

        const actualUsage: ActualTokenUsage = {
          totalTokens: actualTokens,
        };

        // Act
        const result = await tokenTrackingService.reconcileTokenUsage(
          userId,
          messageId,
          chatSessionId,
          actualUsage
        );

        // Assert
        expect(result.originalEstimate).toBe(estimatedTokens);
        expect(result.actualUsage).toBe(actualTokens);
        expect(result.difference).toBe(5);
        expect(result.adjustmentApplied).toBe(false);
        expect(result.adjustmentDirection).toBe('none');

        // Verify ChatMessage was updated with actual usage + estimate + reconciliation flag
        expect(ChatMessage.update).toHaveBeenCalledWith(
          expect.objectContaining({
            tokenUsage: expect.objectContaining({
              totalTokens: actualTokens,
              estimatedTokens: estimatedTokens,
              reconciled: true,
              reconciledAt: expect.any(String)
            })
          }),
          { where: { id: messageId }, transaction: mockTransaction }
        );
      });
    });

    describe('when user was undercharged', () => {
      it('should debit additional tokens when actual exceeds estimate by >10%', async () => {
        // Arrange - estimate 100, actual 150 (50% difference)
        const estimatedTokens = 100;
        const actualTokens = 150;
        const difference = actualTokens - estimatedTokens; // 50

        // Idempotency check - message not yet reconciled
        (ChatMessage.findByPk as MockFn).mockResolvedValue({
          id: messageId,
          tokenUsage: null
        } as any);

        const mockUserUpdate = jest.fn();
        const mockUser = {
          id: userId,
          tokenBalance: 1000,
          trialTokensRemaining: 500,
          subscriptionStatus: 'active',
          update: mockUserUpdate,
        };

        (TokenTransaction.findOne as MockFn).mockResolvedValue({
          id: 'transaction-id',
          userId,
          transactionType: 'consumption',
          tokens: -estimatedTokens,
          chatSessionId,
        } as any);

        (User.findByPk as MockFn).mockResolvedValue(mockUser as any);
        (TokenTransaction.create as MockFn).mockResolvedValue({} as any);
        (ChatMessage.update as MockFn).mockResolvedValue([1] as any);

        const actualUsage: ActualTokenUsage = {
          totalTokens: actualTokens,
        };

        // Act
        const result = await tokenTrackingService.reconcileTokenUsage(
          userId,
          messageId,
          chatSessionId,
          actualUsage
        );

        // Assert
        expect(result.originalEstimate).toBe(estimatedTokens);
        expect(result.actualUsage).toBe(actualTokens);
        expect(result.difference).toBe(difference);
        expect(result.adjustmentApplied).toBe(true);
        expect(result.adjustmentAmount).toBe(difference);
        expect(result.adjustmentDirection).toBe('debit');

        // Verify user balance was updated
        expect(mockUserUpdate).toHaveBeenCalled();

        // Verify adjustment transaction was created
        expect(TokenTransaction.create).toHaveBeenCalledWith(
          expect.objectContaining({
            userId,
            transactionType: 'adjustment',
            tokens: -difference,
            chatSessionId,
          }),
          expect.any(Object)
        );
      });

      it('should use trial tokens first when debiting', async () => {
        // Arrange - estimate 100, actual 200 (100 token difference)
        const estimatedTokens = 100;
        const actualTokens = 200;

        // Idempotency check - message not yet reconciled
        (ChatMessage.findByPk as MockFn).mockResolvedValue({
          id: messageId,
          tokenUsage: null
        } as any);

        const mockUserUpdate = jest.fn();
        const mockUser = {
          id: userId,
          tokenBalance: 1000,
          trialTokensRemaining: 30, // Only 30 trial tokens left
          subscriptionStatus: 'active',
          update: mockUserUpdate,
        };

        (TokenTransaction.findOne as MockFn).mockResolvedValue({
          id: 'transaction-id',
          userId,
          transactionType: 'consumption',
          tokens: -estimatedTokens,
          chatSessionId,
        } as any);

        (User.findByPk as MockFn).mockResolvedValue(mockUser as any);
        (TokenTransaction.create as MockFn).mockResolvedValue({} as any);
        (ChatMessage.update as MockFn).mockResolvedValue([1] as any);

        const actualUsage: ActualTokenUsage = { totalTokens: actualTokens };

        // Act
        await tokenTrackingService.reconcileTokenUsage(
          userId,
          messageId,
          chatSessionId,
          actualUsage
        );

        // Assert - should deduct 30 from trial, 70 from paid
        expect(mockUserUpdate).toHaveBeenCalledWith(
          expect.objectContaining({
            trialTokensRemaining: 0, // 30 - 30 = 0
            tokenBalance: 930, // 1000 - 70 = 930
          }),
          expect.any(Object)
        );
      });
    });

    describe('when user was overcharged', () => {
      it('should credit tokens back when estimate exceeds actual by >10%', async () => {
        // Arrange - estimate 200, actual 100 (50% overcharge)
        const estimatedTokens = 200;
        const actualTokens = 100;
        const creditAmount = estimatedTokens - actualTokens; // 100

        // Idempotency check - message not yet reconciled
        (ChatMessage.findByPk as MockFn).mockResolvedValue({
          id: messageId,
          tokenUsage: null
        } as any);

        const mockUserUpdate = jest.fn();
        const mockUser = {
          id: userId,
          tokenBalance: 1000,
          trialTokensRemaining: 500,
          subscriptionStatus: 'active',
          update: mockUserUpdate,
        };

        (TokenTransaction.findOne as MockFn).mockResolvedValue({
          id: 'transaction-id',
          userId,
          transactionType: 'consumption',
          tokens: -estimatedTokens,
          chatSessionId,
        } as any);

        (User.findByPk as MockFn).mockResolvedValue(mockUser as any);
        (TokenTransaction.create as MockFn).mockResolvedValue({} as any);
        (ChatMessage.update as MockFn).mockResolvedValue([1] as any);

        const actualUsage: ActualTokenUsage = { totalTokens: actualTokens };

        // Act
        const result = await tokenTrackingService.reconcileTokenUsage(
          userId,
          messageId,
          chatSessionId,
          actualUsage
        );

        // Assert
        expect(result.originalEstimate).toBe(estimatedTokens);
        expect(result.actualUsage).toBe(actualTokens);
        expect(result.difference).toBe(-creditAmount);
        expect(result.adjustmentApplied).toBe(true);
        expect(result.adjustmentAmount).toBe(creditAmount);
        expect(result.adjustmentDirection).toBe('credit');

        // Verify credit was added to paid balance (not trial)
        expect(mockUserUpdate).toHaveBeenCalledWith(
          expect.objectContaining({
            tokenBalance: 1100, // 1000 + 100 = 1100
          }),
          expect.any(Object)
        );

        // Verify credit transaction was created
        expect(TokenTransaction.create).toHaveBeenCalledWith(
          expect.objectContaining({
            userId,
            transactionType: 'adjustment',
            tokens: creditAmount, // Positive for credit
            chatSessionId,
          }),
          expect.any(Object)
        );
      });
    });

    describe('threshold edge cases', () => {
      it('should apply adjustment when exactly at percent threshold', async () => {
        // 10% threshold exactly: 100 -> 111 (11%, just over threshold)
        const estimatedTokens = 100;
        const actualTokens = 111;

        // Idempotency check
        (ChatMessage.findByPk as MockFn).mockResolvedValue({
          id: messageId,
          tokenUsage: null
        } as any);

        const mockUserUpdate = jest.fn();
        const mockUser = {
          id: userId,
          tokenBalance: 1000,
          trialTokensRemaining: 500,
          update: mockUserUpdate,
        };

        (TokenTransaction.findOne as MockFn).mockResolvedValue({
          tokens: -estimatedTokens,
        } as any);
        (User.findByPk as MockFn).mockResolvedValue(mockUser as any);
        (TokenTransaction.create as MockFn).mockResolvedValue({} as any);
        (ChatMessage.update as MockFn).mockResolvedValue([1] as any);

        const result = await tokenTrackingService.reconcileTokenUsage(
          userId,
          messageId,
          chatSessionId,
          { totalTokens: actualTokens }
        );

        expect(result.adjustmentApplied).toBe(true);
      });

      it('should apply adjustment when exactly at absolute threshold', async () => {
        // Absolute threshold of 50 tokens: 500 -> 551 (51 token difference, just over)
        const estimatedTokens = 500;
        const actualTokens = 551;

        // Idempotency check
        (ChatMessage.findByPk as MockFn).mockResolvedValue({
          id: messageId,
          tokenUsage: null
        } as any);

        const mockUserUpdate = jest.fn();
        const mockUser = {
          id: userId,
          tokenBalance: 1000,
          trialTokensRemaining: 500,
          update: mockUserUpdate,
        };

        (TokenTransaction.findOne as MockFn).mockResolvedValue({
          tokens: -estimatedTokens,
        } as any);
        (User.findByPk as MockFn).mockResolvedValue(mockUser as any);
        (TokenTransaction.create as MockFn).mockResolvedValue({} as any);
        (ChatMessage.update as MockFn).mockResolvedValue([1] as any);

        const result = await tokenTrackingService.reconcileTokenUsage(
          userId,
          messageId,
          chatSessionId,
          { totalTokens: actualTokens }
        );

        expect(result.adjustmentApplied).toBe(true);
      });

      it('should not apply adjustment when below both thresholds', async () => {
        // Below both: 1000 -> 1045 (4.5%, 45 tokens)
        const estimatedTokens = 1000;
        const actualTokens = 1045;

        // Idempotency check
        (ChatMessage.findByPk as MockFn).mockResolvedValue({
          id: messageId,
          tokenUsage: null
        } as any);

        (TokenTransaction.findOne as MockFn).mockResolvedValue({
          tokens: -estimatedTokens,
        } as any);
        (User.findByPk as MockFn).mockResolvedValue({
          tokenBalance: 1000,
          trialTokensRemaining: 500,
        } as any);
        (ChatMessage.update as MockFn).mockResolvedValue([1] as any);

        const result = await tokenTrackingService.reconcileTokenUsage(
          userId,
          messageId,
          chatSessionId,
          { totalTokens: actualTokens }
        );

        expect(result.adjustmentApplied).toBe(false);
      });
    });

    describe('race condition prevention', () => {
      it('should reject duplicate reconciliation requests (idempotency)', async () => {
        // Arrange - message was already reconciled
        const previousReconciliationTime = '2025-12-26T10:00:00.000Z';

        (ChatMessage.findByPk as MockFn).mockResolvedValue({
          id: messageId,
          tokenUsage: {
            totalTokens: 100,
            estimatedTokens: 150,
            reconciled: true,
            reconciledAt: previousReconciliationTime
          }
        } as any);

        // Mock for getTokenBalance call after rollback
        (User.findByPk as MockFn).mockResolvedValue({
          tokenBalance: 1000,
          trialTokensRemaining: 500,
          subscriptionStatus: 'active'
        } as any);

        const actualUsage: ActualTokenUsage = {
          totalTokens: 100, // Attacker trying to reconcile again
        };

        // Act
        const result = await tokenTrackingService.reconcileTokenUsage(
          userId,
          messageId,
          chatSessionId,
          actualUsage
        );

        // Assert - should return early without processing
        expect(result.adjustmentApplied).toBe(false);
        expect(result.adjustmentDirection).toBe('none');

        // Verify transaction was rolled back
        expect(mockTransaction.rollback).toHaveBeenCalled();
        expect(mockTransaction.commit).not.toHaveBeenCalled();

        // Verify no token adjustment was attempted
        expect(TokenTransaction.create).not.toHaveBeenCalled();
        expect(ChatMessage.update).not.toHaveBeenCalled();
      });

      it('should use pessimistic locking when fetching user', async () => {
        // Arrange
        (ChatMessage.findByPk as MockFn).mockResolvedValue({
          id: messageId,
          tokenUsage: null
        } as any);

        const mockUserUpdate = jest.fn();
        const mockUser = {
          id: userId,
          tokenBalance: 1000,
          trialTokensRemaining: 500,
          update: mockUserUpdate,
        };

        (TokenTransaction.findOne as MockFn).mockResolvedValue({
          tokens: -100,
        } as any);
        (User.findByPk as MockFn).mockResolvedValue(mockUser as any);
        (TokenTransaction.create as MockFn).mockResolvedValue({} as any);
        (ChatMessage.update as MockFn).mockResolvedValue([1] as any);

        // Act
        await tokenTrackingService.reconcileTokenUsage(
          userId,
          messageId,
          chatSessionId,
          { totalTokens: 200 }
        );

        // Assert - verify pessimistic lock was used
        expect(User.findByPk).toHaveBeenCalledWith(userId, {
          transaction: mockTransaction,
          lock: mockTransaction.LOCK.UPDATE
        });
      });

      it('should execute all operations within a single transaction', async () => {
        // Arrange
        (ChatMessage.findByPk as MockFn).mockResolvedValue({
          id: messageId,
          tokenUsage: null
        } as any);

        const mockUserUpdate = jest.fn();
        const mockUser = {
          id: userId,
          tokenBalance: 1000,
          trialTokensRemaining: 500,
          update: mockUserUpdate,
        };

        (TokenTransaction.findOne as MockFn).mockResolvedValue({
          tokens: -100,
        } as any);
        (User.findByPk as MockFn).mockResolvedValue(mockUser as any);
        (TokenTransaction.create as MockFn).mockResolvedValue({} as any);
        (ChatMessage.update as MockFn).mockResolvedValue([1] as any);

        // Act
        await tokenTrackingService.reconcileTokenUsage(
          userId,
          messageId,
          chatSessionId,
          { totalTokens: 200 }
        );

        // Assert - verify all operations used the same transaction
        expect(ChatMessage.findByPk).toHaveBeenCalledWith(
          messageId,
          { transaction: mockTransaction }
        );
        expect(TokenTransaction.findOne).toHaveBeenCalledWith(
          expect.objectContaining({ transaction: mockTransaction })
        );
        expect(mockUserUpdate).toHaveBeenCalledWith(
          expect.any(Object),
          { transaction: mockTransaction }
        );
        expect(TokenTransaction.create).toHaveBeenCalledWith(
          expect.any(Object),
          { transaction: mockTransaction }
        );
        expect(ChatMessage.update).toHaveBeenCalledWith(
          expect.any(Object),
          expect.objectContaining({ transaction: mockTransaction })
        );

        // Verify transaction was committed
        expect(mockTransaction.commit).toHaveBeenCalled();
      });

      it('should rollback transaction on error', async () => {
        // Arrange
        (ChatMessage.findByPk as MockFn).mockResolvedValue({
          id: messageId,
          tokenUsage: null
        } as any);

        (User.findByPk as MockFn).mockRejectedValue(new Error('Database error'));

        // Act & Assert
        await expect(tokenTrackingService.reconcileTokenUsage(
          userId,
          messageId,
          chatSessionId,
          { totalTokens: 100 }
        )).rejects.toThrow('Database error');

        expect(mockTransaction.rollback).toHaveBeenCalled();
        expect(mockTransaction.commit).not.toHaveBeenCalled();
      });

      it('should mark message as reconciled with timestamp', async () => {
        // Arrange
        (ChatMessage.findByPk as MockFn).mockResolvedValue({
          id: messageId,
          tokenUsage: null
        } as any);

        (TokenTransaction.findOne as MockFn).mockResolvedValue({
          tokens: -100,
        } as any);
        (User.findByPk as MockFn).mockResolvedValue({
          tokenBalance: 1000,
          trialTokensRemaining: 500,
        } as any);
        (ChatMessage.update as MockFn).mockResolvedValue([1] as any);

        // Act
        await tokenTrackingService.reconcileTokenUsage(
          userId,
          messageId,
          chatSessionId,
          { totalTokens: 105 } // Within threshold, no adjustment needed
        );

        // Assert - verify reconciliation flag was set
        expect(ChatMessage.update).toHaveBeenCalledWith(
          expect.objectContaining({
            tokenUsage: expect.objectContaining({
              reconciled: true,
              reconciledAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/)
            })
          }),
          expect.any(Object)
        );
      });
    });

    describe('insufficient tokens for adjustment (shortfall handling)', () => {
      it('should record shortfall transaction and flag user when insufficient tokens', async () => {
        // Arrange - user has only 50 tokens, but needs 200 more (shortfall of 150)
        const estimatedTokens = 100;
        const actualTokens = 300; // 200 token undercharge
        const userAvailableTokens = 50; // Only 50 tokens available

        // Idempotency check - message not yet reconciled
        (ChatMessage.findByPk as MockFn).mockResolvedValue({
          id: messageId,
          tokenUsage: null
        } as any);

        const mockUserUpdate = jest.fn();
        const mockUser = {
          id: userId,
          tokenBalance: userAvailableTokens,
          trialTokensRemaining: 0, // No trial tokens
          subscriptionStatus: 'active',
          update: mockUserUpdate,
        };

        (TokenTransaction.findOne as MockFn).mockResolvedValue({
          id: 'transaction-id',
          userId,
          transactionType: 'consumption',
          tokens: -estimatedTokens,
          chatSessionId,
        } as any);

        (User.findByPk as MockFn).mockResolvedValue(mockUser as any);
        (TokenTransaction.create as MockFn).mockResolvedValue({} as any);
        (ChatMessage.update as MockFn).mockResolvedValue([1] as any);

        const actualUsage: ActualTokenUsage = { totalTokens: actualTokens };

        // Act
        const result = await tokenTrackingService.reconcileTokenUsage(
          userId,
          messageId,
          chatSessionId,
          actualUsage
        );

        // Assert
        expect(result.adjustmentApplied).toBe(true);
        expect(result.adjustmentDirection).toBe('debit');

        // Verify shortfall transaction was created (first call should be the shortfall)
        expect(TokenTransaction.create).toHaveBeenCalledWith(
          expect.objectContaining({
            userId,
            transactionType: 'adjustment_shortfall',
            tokens: -150, // Negative for debt owed
            description: expect.stringContaining('insufficient balance'),
            chatSessionId,
          }),
          expect.any(Object)
        );

        // Verify user was flagged as payment_required
        expect(mockUserUpdate).toHaveBeenCalledWith(
          expect.objectContaining({
            subscriptionStatus: 'payment_required',
            tokenBalance: 0, // All tokens used
          }),
          expect.any(Object)
        );
      });

      it('should record correct shortfall amount when using both trial and paid tokens', async () => {
        // Arrange - 30 trial tokens + 20 paid tokens = 50 available, need 200 more (shortfall of 150)
        const estimatedTokens = 100;
        const actualTokens = 300; // 200 token undercharge

        (ChatMessage.findByPk as MockFn).mockResolvedValue({
          id: messageId,
          tokenUsage: null
        } as any);

        const mockUserUpdate = jest.fn();
        const mockUser = {
          id: userId,
          tokenBalance: 20, // 20 paid tokens
          trialTokensRemaining: 30, // 30 trial tokens
          subscriptionStatus: 'active',
          update: mockUserUpdate,
        };

        (TokenTransaction.findOne as MockFn).mockResolvedValue({
          tokens: -estimatedTokens,
        } as any);

        (User.findByPk as MockFn).mockResolvedValue(mockUser as any);
        (TokenTransaction.create as MockFn).mockResolvedValue({} as any);
        (ChatMessage.update as MockFn).mockResolvedValue([1] as any);

        // Act
        await tokenTrackingService.reconcileTokenUsage(
          userId,
          messageId,
          chatSessionId,
          { totalTokens: actualTokens }
        );

        // Assert - shortfall should be 200 - 50 = 150 tokens
        expect(TokenTransaction.create).toHaveBeenCalledWith(
          expect.objectContaining({
            transactionType: 'adjustment_shortfall',
            tokens: -150,
          }),
          expect.any(Object)
        );

        // Verify both trial and paid tokens depleted
        expect(mockUserUpdate).toHaveBeenCalledWith(
          expect.objectContaining({
            trialTokensRemaining: 0,
            tokenBalance: 0,
            subscriptionStatus: 'payment_required',
          }),
          expect.any(Object)
        );
      });
    });
  });

  describe('consumeTokens', () => {
    describe('when user has payment_required status', () => {
      it('should block token consumption and return error', async () => {
        // Arrange - user has token debt
        (User.findByPk as MockFn).mockResolvedValue({
          id: userId,
          tokenBalance: 100,
          trialTokensRemaining: 0,
          subscriptionStatus: 'payment_required', // Flagged for debt
        } as any);

        // Act
        const result = await tokenTrackingService.consumeTokens(
          userId,
          50,
          chatSessionId,
          'Test consumption'
        );

        // Assert
        expect(result.success).toBe(false);
        expect(result.error).toBe('Payment required: please purchase tokens to continue');
        expect(result.balance).toBe(100);
        expect(result.trialTokens).toBe(0);

        // Verify transaction was rolled back
        expect(mockTransaction.rollback).toHaveBeenCalled();

        // Verify no token deduction occurred
        expect(TokenTransaction.create).not.toHaveBeenCalled();
      });

      it('should allow consumption when status is not payment_required', async () => {
        // Arrange - normal user
        const mockUserUpdate = jest.fn();
        const mockUser = {
          id: userId,
          tokenBalance: 100,
          trialTokensRemaining: 0,
          subscriptionStatus: 'active',
          update: mockUserUpdate,
        };

        (User.findByPk as MockFn).mockResolvedValue(mockUser as any);
        (TokenTransaction.create as MockFn).mockResolvedValue({} as any);

        // Act
        const result = await tokenTrackingService.consumeTokens(
          userId,
          50,
          chatSessionId,
          'Test consumption'
        );

        // Assert
        expect(result.success).toBe(true);
        expect(result.balance).toBe(50); // 100 - 50
        expect(mockUserUpdate).toHaveBeenCalled();
        expect(TokenTransaction.create).toHaveBeenCalled();
        expect(mockTransaction.commit).toHaveBeenCalled();
      });
    });
  });
});

describe('TokenTrackingService ingest metering (T1)', () => {
  let service: TokenTrackingService;
  type Row = Record<string, unknown>;
  type Query = { where: Row };
  const tx = { LOCK: { UPDATE: 'UPDATE', SHARE: 'SHARE' } } as unknown as Parameters<TokenTrackingService['debitUsd']>[5];
  const JOB = 'job-1';
  const findByPk = User.findByPk as MockFn;
  const ttFindOne = TokenTransaction.findOne as MockFn;
  const ttCreate = TokenTransaction.create as MockFn;
  const ttSum = TokenTransaction.sum as MockFn;

  const walletUser = (tokenBalance: number, trialTokensRemaining: number, subscriptionStatus = 'active') => {
    const user: Row & { update?: jest.Mock } = { id: 'u1', tokenBalance, trialTokensRemaining, subscriptionStatus };
    user.update = jest.fn().mockImplementation((patch: unknown) => { Object.assign(user, patch); return Promise.resolve(user); });
    findByPk.mockResolvedValue(user);
    return user;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new TokenTrackingService();
    ttCreate.mockImplementation((row: unknown) => Promise.resolve({ id: 'tt-new', ...(row as Row) }));
  });

  describe('debitUsd', () => {
    it('locks the user row on the CALLER transaction, spends trial first, records an ingest row', async () => {
      const user = walletUser(1000, 200);
      ttFindOne.mockResolvedValue(null);

      // $0.10 = 317 tokens: 200 from trial, 117 paid
      const result = await service.debitUsd('u1', 100_000, 'ingest:job-1', 'key-1', JOB, tx);

      expect(findByPk).toHaveBeenCalledWith('u1', { transaction: tx, lock: 'UPDATE' });
      expect(result).toMatchObject({ tokens: 317, trialTokensUsed: 200, paidTokensUsed: 117, alreadyDebited: false });
      expect(user.update).toHaveBeenCalledWith({ trialTokensRemaining: 0, tokenBalance: 883 }, { transaction: tx });
      expect(ttCreate).toHaveBeenCalledWith(
        expect.objectContaining({ transactionType: 'ingest', tokens: -317, apiKeyId: 'key-1', ingestJobId: JOB, userId: 'u1' }),
        { transaction: tx }
      );
      // never opens or commits its own transaction
      expect(sequelize.transaction).not.toHaveBeenCalled();
    });

    it('throws InsufficientTokensError and changes nothing when the wallet is short', async () => {
      const user = walletUser(100, 200);
      ttFindOne.mockResolvedValue(null);

      await expect(service.debitUsd('u1', 100_000, 'd', null, JOB, tx)).rejects.toMatchObject({
        name: 'InsufficientTokensError',
        required: 317,
        available: 300,
      });
      expect(user.update).not.toHaveBeenCalled();
      expect(ttCreate).not.toHaveBeenCalled();
    });

    it("T1-P3 flat fee: transactionType 'consumption' with no job always debits, no idempotency lookup", async () => {
      walletUser(1000, 0);

      const result = await service.debitUsd('u1', 50_000, 'v1 collection query col-1', 'key-1', null, tx, 'consumption');

      expect(ttFindOne).not.toHaveBeenCalled(); // nothing to be idempotent on without a job
      expect(result).toMatchObject({ tokens: 159, alreadyDebited: false });
      expect(ttCreate).toHaveBeenCalledWith(
        expect.objectContaining({ transactionType: 'consumption', tokens: -159, ingestJobId: null, apiKeyId: 'key-1' }),
        { transaction: tx }
      );
    });

    it('throws for a payment_required owner', async () => {
      walletUser(100_000, 0, 'payment_required');
      ttFindOne.mockResolvedValue(null);
      await expect(service.debitUsd('u1', 100_000, 'd', null, JOB, tx)).rejects.toMatchObject({ name: 'InsufficientTokensError' });
    });

    it('is idempotent per job: an existing ingest row is returned and nothing is deducted', async () => {
      const user = walletUser(1000, 0);
      ttFindOne.mockResolvedValue({ id: 'tt-old', tokens: -317 });

      const result = await service.debitUsd('u1', 100_000, 'd', null, JOB, tx);

      expect(ttFindOne).toHaveBeenCalledWith({ where: { ingestJobId: JOB, transactionType: 'ingest' }, transaction: tx });
      expect(result).toEqual({ tokens: 317, trialTokensUsed: 0, paidTokensUsed: 0, alreadyDebited: true, tokenTransactionId: 'tt-old' });
      expect(user.update).not.toHaveBeenCalled();
      expect(ttCreate).not.toHaveBeenCalled();
    });
  });

  describe('refundIngest', () => {
    const debitRow = { id: 'tt-debit', tokens: -634, apiKeyId: 'key-1' };

    it('credits the paid balance with a refund row tagged ingest-refund:<videoId>', async () => {
      const user = walletUser(10, 0);
      ttFindOne.mockImplementation((q: unknown) =>
        Promise.resolve((q as Query).where.transactionType === 'ingest' ? debitRow : null));
      ttSum.mockResolvedValue(0);

      const result = await service.refundIngest('u1', 100_000, JOB, 'vid-1', tx);

      expect(result).toEqual({ tokens: 317, tokenTransactionId: 'tt-new' });
      expect(user.update).toHaveBeenCalledWith({ tokenBalance: 327 }, { transaction: tx });
      expect(ttCreate).toHaveBeenCalledWith(
        expect.objectContaining({ transactionType: 'refund', tokens: 317, description: 'ingest-refund:vid-1', ingestJobId: JOB, apiKeyId: 'key-1' }),
        { transaction: tx }
      );
    });

    it('refunds a video exactly once', async () => {
      const user = walletUser(10, 0);
      ttFindOne.mockImplementation((q: unknown) =>
        Promise.resolve((q as Query).where.transactionType === 'refund' ? { id: 'tt-refund' } : debitRow));

      expect(await service.refundIngest('u1', 100_000, JOB, 'vid-1', tx)).toBeNull();
      expect(ttFindOne).toHaveBeenCalledWith({
        where: { ingestJobId: JOB, transactionType: 'refund', description: 'ingest-refund:vid-1' },
        transaction: tx,
      });
      expect(user.update).not.toHaveBeenCalled();
      expect(ttCreate).not.toHaveBeenCalled();
    });

    it('never refunds more than the job was debited (per-video round-up cap)', async () => {
      walletUser(0, 0);
      ttFindOne.mockImplementation((q: unknown) =>
        Promise.resolve((q as Query).where.transactionType === 'ingest' ? debitRow : null));
      ttSum.mockResolvedValue(500); // 634 debited, 500 already refunded -> at most 134 left

      const result = await service.refundIngest('u1', 100_000, JOB, 'vid-2', tx);

      expect(result?.tokens).toBe(134);
    });

    it('does nothing for a job that was never debited', async () => {
      const user = walletUser(0, 0);
      ttFindOne.mockResolvedValue(null);
      expect(await service.refundIngest('u1', 100_000, JOB, 'vid-1', tx)).toBeNull();
      expect(user.update).not.toHaveBeenCalled();
    });
  });
});

describe('TokenTrackingService x402 credit (T3, ruling R2)', () => {
  let service: TokenTrackingService;
  type Row = Record<string, unknown>;
  const tx = { LOCK: { UPDATE: 'UPDATE', SHARE: 'SHARE' } } as unknown as Parameters<TokenTrackingService['creditUsd']>[4];
  const PAYMENT = 'pay-1';
  const findByPk = User.findByPk as MockFn;
  const ttFindOne = TokenTransaction.findOne as MockFn;
  const ttCreate = TokenTransaction.create as MockFn;

  const shadowWallet = () => {
    const user: Row & { update?: jest.Mock } = { id: 'payer-1', tokenBalance: 0, trialTokensRemaining: 0, subscriptionStatus: 'none' };
    user.update = jest.fn().mockImplementation((patch: unknown) => { Object.assign(user, patch); return Promise.resolve(user); });
    findByPk.mockResolvedValue(user);
    return user;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new TokenTrackingService();
    ttCreate.mockImplementation((row: unknown) => Promise.resolve({ id: 'tt-credit', ...(row as Row) }));
  });

  it('locks the user row on the CALLER transaction and records an x402_credit row linked to the payment', async () => {
    const user = shadowWallet();
    ttFindOne.mockResolvedValue(null);

    // $0.10 = 317 tokens, the same figure debitUsd charges for $0.10
    const result = await service.creditUsd('payer-1', 100_000, 'x402 eip155:84532 0xabc', PAYMENT, tx);

    expect(findByPk).toHaveBeenCalledWith('payer-1', { transaction: tx, lock: 'UPDATE' });
    expect(ttFindOne).toHaveBeenCalledWith({ where: { x402PaymentId: PAYMENT, transactionType: 'x402_credit' }, transaction: tx });
    expect(result).toEqual({ tokens: 317, alreadyCredited: false, tokenTransactionId: 'tt-credit' });
    expect(user.update).toHaveBeenCalledWith({ tokenBalance: 317 }, { transaction: tx });
    expect(ttCreate).toHaveBeenCalledWith(
      { userId: 'payer-1', transactionType: 'x402_credit', tokens: 317, description: 'x402 eip155:84532 0xabc', x402PaymentId: PAYMENT },
      { transaction: tx }
    );
    expect(sequelize.transaction).not.toHaveBeenCalled();
  });

  it.each([1, 316, 317, 100_000, 999_999, 1_000_000, 12_345_678])(
    'credit then debit of %p micros leaves the shadow wallet at exactly 0 (same rounding)',
    async (micros) => {
      const user = shadowWallet();
      ttFindOne.mockResolvedValue(null);

      const credit = await service.creditUsd('payer-1', micros, 'c', PAYMENT, tx);
      const debit = await service.debitUsd('payer-1', micros, 'd', null, 'job-1', tx);

      expect(credit.tokens).toBe(debit.tokens);
      expect(user.tokenBalance).toBe(0);
      expect(user.trialTokensRemaining).toBe(0);
    }
  );

  it('is idempotent per payment: an existing credit is returned and nothing is added', async () => {
    const user = shadowWallet();
    ttFindOne.mockResolvedValue({ id: 'tt-old', tokens: 317 });

    const result = await service.creditUsd('payer-1', 100_000, 'c', PAYMENT, tx);

    expect(result).toEqual({ tokens: 317, alreadyCredited: true, tokenTransactionId: 'tt-old' });
    expect(user.update).not.toHaveBeenCalled();
    expect(ttCreate).not.toHaveBeenCalled();
  });

  it.each([0, -1, 1.5, Number.NaN])('rejects %p micros before touching the wallet', async (micros) => {
    shadowWallet();
    await expect(service.creditUsd('payer-1', micros, 'c', PAYMENT, tx)).rejects.toThrow(/positive whole number/);
    expect(findByPk).not.toHaveBeenCalled();
    expect(ttCreate).not.toHaveBeenCalled();
  });

  it('throws when the payer user does not exist', async () => {
    findByPk.mockResolvedValue(null);
    await expect(service.creditUsd('ghost', 100_000, 'c', PAYMENT, tx)).rejects.toThrow('User ghost not found');
    expect(ttCreate).not.toHaveBeenCalled();
  });
});
