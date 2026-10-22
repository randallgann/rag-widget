import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { Request, Response, NextFunction } from 'express';

// Mock all dependencies BEFORE importing the controller
// Note: User.findOne is no longer used by reportTokenUsage - user is resolved by middleware

jest.mock('../../../../src/db/models/ChatMessage', () => ({
  __esModule: true,
  default: {
    findOne: jest.fn(),
    update: jest.fn(),
  },
}));

jest.mock('../../../../src/db/models/ChatSession', () => ({
  __esModule: true,
  default: {},
}));

jest.mock('../../../../src/services/billing/tokenTrackingService', () => ({
  __esModule: true,
  tokenTrackingService: {
    chargeFee: jest.fn(),
  },
}));

jest.mock('../../../../src/services/chat/tokenVerificationService', () => ({
  __esModule: true,
  tokenVerificationService: {
    confirmAssistantMessage: jest.fn(),
  },
}));

// Now import after mocks are set up
import { reportTokenUsage } from '../../../../src/api/controllers/chatMessageController';
import ChatMessage from '../../../../src/db/models/ChatMessage';
import { tokenTrackingService } from '../../../../src/services/billing/tokenTrackingService';
import { tokenVerificationService } from '../../../../src/services/chat/tokenVerificationService';

type MockFn = jest.Mock<any>;

// Mock user object that simulates what userResolver middleware provides
interface MockUser {
  id: string;
  auth0Id: string;
}

describe('chatMessageController', () => {
  let req: any;
  let res: any;
  let next: NextFunction;

  const mockUser: MockUser = {
    id: 'user-uuid-123',
    auth0Id: 'auth0|123',
  };

  const mockChatMessage = {
    id: 'internal-message-id',
    chatSessionId: 'internal-session-id',
    externalMessageId: 'external-message-id',
    chatSession: {
      userId: 'user-uuid-123',
      externalSessionId: 'external-chat-id',
    },
  };

  beforeEach(() => {
    jest.clearAllMocks();

    req = {
      user: { userId: 'auth0|123', email: 'test@example.com' },
      // resolvedUser is set by userResolver middleware in production
      resolvedUser: mockUser,
      body: {},
    };

    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    next = jest.fn();

    // Default mock implementations: chat-copilot confirms an assistant answer; the fee is charged.
    delete process.env.PRICE_QUERY_USD;
    (ChatMessage.findOne as MockFn).mockResolvedValue(mockChatMessage);
    (ChatMessage.update as MockFn).mockResolvedValue([1]);
    (tokenVerificationService.confirmAssistantMessage as MockFn).mockResolvedValue({
      confirmed: true,
      serverTokenUsage: { totalTokens: 100 },
    });
    (tokenTrackingService.chargeFee as MockFn).mockResolvedValue({
      outcome: 'charged',
      usdMicros: 20_000,
      balanceUsdMicros: 4_980_000,
      tokenTransactionId: 'tt-fee',
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('reportTokenUsage', () => {
    describe('input validation', () => {
      it('should reject missing messageId', async () => {
        req.body = {
          chatSessionId: 'session-123',
          tokenUsage: { totalTokens: 100 },
        };

        await reportTokenUsage(req as Request, res as Response, next);

        expect(next).toHaveBeenCalledWith(
          expect.objectContaining({
            message: 'Message ID is required',
            statusCode: 400,
          })
        );
      });

      it('should reject missing chatSessionId', async () => {
        req.body = {
          messageId: 'message-123',
          tokenUsage: { totalTokens: 100 },
        };

        await reportTokenUsage(req as Request, res as Response, next);

        expect(next).toHaveBeenCalledWith(
          expect.objectContaining({
            message: 'Chat session ID is required',
            statusCode: 400,
          })
        );
      });

      it('should reject missing tokenUsage', async () => {
        req.body = {
          messageId: 'message-123',
          chatSessionId: 'session-123',
        };

        await reportTokenUsage(req as Request, res as Response, next);

        expect(next).toHaveBeenCalledWith(
          expect.objectContaining({
            message: 'Token usage is required',
            statusCode: 400,
          })
        );
      });
    });

    describe('token usage validation (Option 3 - bounds checking)', () => {
      it('should reject negative totalTokens', async () => {
        req.body = {
          messageId: 'external-message-id',
          chatSessionId: 'external-chat-id',
          tokenUsage: { totalTokens: -100 },
        };

        await reportTokenUsage(req as Request, res as Response, next);

        expect(next).toHaveBeenCalledWith(
          expect.objectContaining({
            message: expect.stringContaining('totalTokens cannot be negative'),
            statusCode: 400,
          })
        );
      });

      it('should reject totalTokens exceeding maximum', async () => {
        req.body = {
          messageId: 'external-message-id',
          chatSessionId: 'external-chat-id',
          tokenUsage: { totalTokens: 1000001 },
        };

        await reportTokenUsage(req as Request, res as Response, next);

        expect(next).toHaveBeenCalledWith(
          expect.objectContaining({
            message: expect.stringContaining('exceeds maximum allowed value'),
            statusCode: 400,
          })
        );
      });

      it('should reject token sum mismatch', async () => {
        req.body = {
          messageId: 'external-message-id',
          chatSessionId: 'external-chat-id',
          tokenUsage: {
            totalTokens: 1000,
            promptTokens: 600,
            completionTokens: 300, // Sum is 900, diff of 100 exceeds tolerance
          },
        };

        await reportTokenUsage(req as Request, res as Response, next);

        expect(next).toHaveBeenCalledWith(
          expect.objectContaining({
            message: expect.stringContaining('Token sum mismatch'),
            statusCode: 400,
          })
        );
      });
    });

    describe('the chat fee (Issue #34 R5)', () => {
      const body = { messageId: 'external-message-id', chatSessionId: 'external-chat-id', tokenUsage: { totalTokens: 100, model: 'gpt-4o-mini' } };

      it('a verified assistant answer is charged the flat fee once, keyed on the chat-copilot message id', async () => {
        req.body = body;

        await reportTokenUsage(req as Request, res as Response, next);

        expect(tokenVerificationService.confirmAssistantMessage).toHaveBeenCalledWith('external-chat-id', 'external-message-id', 'user-uuid-123');
        expect(tokenTrackingService.chargeFee).toHaveBeenCalledTimes(1);
        expect(tokenTrackingService.chargeFee).toHaveBeenCalledWith('user-uuid-123', expect.objectContaining({
          feeType: 'chat_fee',
          usdMicros: 20_000,
          idempotencyKey: 'external-message-id',
          chatSessionId: 'internal-session-id',
          modelId: 'gpt-4o-mini',
          actualTokensUsed: 100,
        }));
        expect(res.json).toHaveBeenCalledWith({
          status: 'success',
          data: { charged: true, outcome: 'charged', fee_usd: '0.02', balance_usd: '4.98', balanceUsdMicros: 4_980_000 },
        });
        expect(next).not.toHaveBeenCalled();
      });

      it('a repeat report of the same answer charges nothing (the service finds the earlier fee)', async () => {
        (tokenTrackingService.chargeFee as MockFn).mockResolvedValue({ outcome: 'already_charged', usdMicros: 0, balanceUsdMicros: 4_980_000, tokenTransactionId: 'tt-fee' });
        req.body = body;

        await reportTokenUsage(req as Request, res as Response, next);

        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ charged: false, outcome: 'already_charged', fee_usd: '0.00' }) }));
      });

      it('a user (non-assistant) message is not charged', async () => {
        (tokenVerificationService.confirmAssistantMessage as MockFn).mockResolvedValue({ confirmed: false, reason: 'message author role is 0, not the bot' });
        req.body = body;

        await reportTokenUsage(req as Request, res as Response, next);

        expect(tokenTrackingService.chargeFee).not.toHaveBeenCalled();
        expect(res.json).toHaveBeenCalledWith({ status: 'success', data: { charged: false, outcome: 'not_confirmed', fee_usd: '0.00' } });
      });

      it('the chat-copilot fetch failing charges nothing', async () => {
        (tokenVerificationService.confirmAssistantMessage as MockFn).mockResolvedValue({ confirmed: false, reason: 'message not found in chat-copilot, or chat-copilot unavailable' });
        req.body = body;

        await reportTokenUsage(req as Request, res as Response, next);

        expect(tokenTrackingService.chargeFee).not.toHaveBeenCalled();
        expect(next).not.toHaveBeenCalled();
      });

      it('a short balance at charge time debits nothing (the answer was already delivered)', async () => {
        (tokenTrackingService.chargeFee as MockFn).mockResolvedValue({ outcome: 'short_balance', usdMicros: 0, balanceUsdMicros: 10_000, tokenTransactionId: null });
        req.body = body;

        await reportTokenUsage(req as Request, res as Response, next);

        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ charged: false, outcome: 'short_balance', balance_usd: '0.01' }) }));
      });

      it("records the SERVER's token usage, not a manipulated client value", async () => {
        (tokenVerificationService.confirmAssistantMessage as MockFn).mockResolvedValue({ confirmed: true, serverTokenUsage: { totalTokens: 1000 } });
        req.body = { ...body, tokenUsage: { totalTokens: 1 } };

        await reportTokenUsage(req as Request, res as Response, next);

        expect(ChatMessage.update).toHaveBeenCalledWith({ tokenUsage: { totalTokens: 1000 } }, { where: { id: 'internal-message-id' } });
        expect(tokenTrackingService.chargeFee).toHaveBeenCalledWith('user-uuid-123', expect.objectContaining({ usdMicros: 20_000, actualTokensUsed: 1000 }));
      });

      it('follows PRICE_QUERY_USD', async () => {
        process.env.PRICE_QUERY_USD = '0.05';
        req.body = body;
        await reportTokenUsage(req as Request, res as Response, next);
        expect(tokenTrackingService.chargeFee).toHaveBeenCalledWith('user-uuid-123', expect.objectContaining({ usdMicros: 50_000 }));
        delete process.env.PRICE_QUERY_USD;
      });
    });

    describe('user and message validation', () => {
      // Note: User not found case is now handled by userResolver middleware
      // and tested in userResolver.test.ts

      it('should reject if message not found', async () => {
        (ChatMessage.findOne as MockFn).mockResolvedValue(null);

        req.body = {
          messageId: 'non-existent-message',
          chatSessionId: 'session-123',
          tokenUsage: { totalTokens: 100 },
        };

        await reportTokenUsage(req as Request, res as Response, next);

        expect(next).toHaveBeenCalledWith(
          expect.objectContaining({
            message: 'Chat message not found or access denied',
            statusCode: 404,
          })
        );
        // A message of another user is not found (the lookup is scoped to this user): no charge
        expect(tokenVerificationService.confirmAssistantMessage).not.toHaveBeenCalled();
        expect(tokenTrackingService.chargeFee).not.toHaveBeenCalled();
      });

      it('should reject if session ID does not match', async () => {
        // Message belongs to different session
        (ChatMessage.findOne as MockFn).mockResolvedValue({
          ...mockChatMessage,
          chatSessionId: 'different-internal-session',
          chatSession: {
            ...mockChatMessage.chatSession,
            externalSessionId: 'different-external-session',
          },
        });

        req.body = {
          messageId: 'external-message-id',
          chatSessionId: 'wrong-session-id', // Neither matches
          tokenUsage: { totalTokens: 100 },
        };

        await reportTokenUsage(req as Request, res as Response, next);

        expect(next).toHaveBeenCalledWith(
          expect.objectContaining({
            message: 'Chat session ID does not match message',
            statusCode: 400,
          })
        );
        expect(tokenTrackingService.chargeFee).not.toHaveBeenCalled();
      });
    });

    describe('attack prevention scenarios', () => {
      it('should reject attacker trying to submit negative tokens', async () => {
        req.body = {
          messageId: 'external-message-id',
          chatSessionId: 'external-chat-id',
          tokenUsage: { totalTokens: -1000 },
        };

        await reportTokenUsage(req as Request, res as Response, next);

        expect(next).toHaveBeenCalledWith(
          expect.objectContaining({
            statusCode: 400,
          })
        );
        expect(tokenTrackingService.chargeFee).not.toHaveBeenCalled();
      });

      it('should reject attacker trying to submit extremely large tokens (DoS)', async () => {
        req.body = {
          messageId: 'external-message-id',
          chatSessionId: 'external-chat-id',
          tokenUsage: { totalTokens: 999999999 },
        };

        await reportTokenUsage(req as Request, res as Response, next);

        expect(next).toHaveBeenCalledWith(
          expect.objectContaining({
            statusCode: 400,
          })
        );
        expect(tokenTrackingService.chargeFee).not.toHaveBeenCalled();
      });
    });
  });
});
