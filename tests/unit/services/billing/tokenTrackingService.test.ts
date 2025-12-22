import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { ActualTokenUsage, RECONCILIATION_THRESHOLDS } from '../../../../src/types/tokenUsage';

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
  },
}));

jest.mock('../../../../src/db/models/ChatMessage', () => ({
  __esModule: true,
  default: {
    findOne: jest.fn(),
    update: jest.fn(),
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

  // Mock transaction
  const mockTransaction = {
    commit: jest.fn(),
    rollback: jest.fn(),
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
        (TokenTransaction.findOne as MockFn).mockResolvedValue(null as any);
        (ChatMessage.update as MockFn).mockResolvedValue([1] as any);

        // Mock getTokenBalance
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

        // Verify ChatMessage was updated with actual usage
        expect(ChatMessage.update).toHaveBeenCalledWith(
          { tokenUsage: actualUsage },
          { where: { id: messageId } }
        );
      });
    });

    describe('when difference is within threshold', () => {
      it('should not apply adjustment for small differences', async () => {
        // Arrange - estimate 100, actual 105 (5% difference, below 10% threshold)
        const estimatedTokens = 100;
        const actualTokens = 105;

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

        // Verify ChatMessage was updated with actual usage + estimate
        expect(ChatMessage.update).toHaveBeenCalledWith(
          expect.objectContaining({
            tokenUsage: expect.objectContaining({
              totalTokens: actualTokens,
              estimatedTokens: estimatedTokens
            })
          }),
          { where: { id: messageId } }
        );
      });
    });

    describe('when user was undercharged', () => {
      it('should debit additional tokens when actual exceeds estimate by >10%', async () => {
        // Arrange - estimate 100, actual 150 (50% difference)
        const estimatedTokens = 100;
        const actualTokens = 150;
        const difference = actualTokens - estimatedTokens; // 50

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
  });
});
