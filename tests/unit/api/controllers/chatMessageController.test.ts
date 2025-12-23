import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { Request, Response, NextFunction } from 'express';

// Mock all dependencies BEFORE importing the controller
jest.mock('../../../../src/db/models/User', () => ({
  __esModule: true,
  default: {
    findOne: jest.fn(),
  },
}));

jest.mock('../../../../src/db/models/ChatMessage', () => ({
  __esModule: true,
  default: {
    findOne: jest.fn(),
  },
}));

jest.mock('../../../../src/db/models/ChatSession', () => ({
  __esModule: true,
  default: {},
}));

jest.mock('../../../../src/services/billing/tokenTrackingService', () => ({
  __esModule: true,
  tokenTrackingService: {
    reconcileTokenUsage: jest.fn(),
  },
}));

jest.mock('../../../../src/services/chat/tokenVerificationService', () => ({
  __esModule: true,
  tokenVerificationService: {
    verifyTokenUsage: jest.fn(),
    getAuthoritativeTokenUsage: jest.fn(),
  },
}));

// Now import after mocks are set up
import { reportTokenUsage } from '../../../../src/api/controllers/chatMessageController';
import User from '../../../../src/db/models/User';
import ChatMessage from '../../../../src/db/models/ChatMessage';
import { tokenTrackingService } from '../../../../src/services/billing/tokenTrackingService';
import { tokenVerificationService } from '../../../../src/services/chat/tokenVerificationService';

type MockFn = jest.Mock<any>;

describe('chatMessageController', () => {
  let req: any;
  let res: any;
  let next: NextFunction;

  const mockUser = {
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
      body: {},
    };

    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    next = jest.fn();

    // Default mock implementations
    (User.findOne as MockFn).mockResolvedValue(mockUser);
    (ChatMessage.findOne as MockFn).mockResolvedValue(mockChatMessage);
    (tokenVerificationService.verifyTokenUsage as MockFn).mockResolvedValue({
      verified: true,
      clientTokenUsage: { totalTokens: 100 },
      useFallback: false,
    });
    (tokenVerificationService.getAuthoritativeTokenUsage as MockFn).mockReturnValue({
      totalTokens: 100,
    });
    (tokenTrackingService.reconcileTokenUsage as MockFn).mockResolvedValue({
      originalEstimate: 100,
      actualUsage: 100,
      difference: 0,
      percentDifference: 0,
      adjustmentApplied: false,
      adjustmentAmount: 0,
      adjustmentDirection: 'none',
      newBalance: { tokenBalance: 1000, trialTokensRemaining: 500 },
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

    describe('successful token usage reporting', () => {
      it('should process valid token usage and return success', async () => {
        req.body = {
          messageId: 'external-message-id',
          chatSessionId: 'external-chat-id',
          tokenUsage: { totalTokens: 100 },
        };

        await reportTokenUsage(req as Request, res as Response, next);

        expect(res.json).toHaveBeenCalledWith({
          status: 'success',
          data: expect.objectContaining({
            originalEstimate: 100,
            actualUsage: 100,
            adjustmentApplied: false,
          }),
        });
        expect(next).not.toHaveBeenCalled();
      });

      it('should use server-side verification', async () => {
        req.body = {
          messageId: 'external-message-id',
          chatSessionId: 'external-chat-id',
          tokenUsage: { totalTokens: 100 },
        };

        await reportTokenUsage(req as Request, res as Response, next);

        expect(tokenVerificationService.verifyTokenUsage).toHaveBeenCalledWith(
          'external-chat-id', // External chat ID from session
          'external-message-id',
          { totalTokens: 100 },
          'user-uuid-123'
        );
      });

      it('should use authoritative token usage from verification service', async () => {
        const serverTokenUsage = { totalTokens: 150 };
        (tokenVerificationService.getAuthoritativeTokenUsage as MockFn).mockReturnValue(serverTokenUsage);

        req.body = {
          messageId: 'external-message-id',
          chatSessionId: 'external-chat-id',
          tokenUsage: { totalTokens: 100 }, // Client says 100
        };

        await reportTokenUsage(req as Request, res as Response, next);

        // Should call reconcile with server's authoritative value
        expect(tokenTrackingService.reconcileTokenUsage).toHaveBeenCalledWith(
          'user-uuid-123',
          'internal-message-id',
          'internal-session-id',
          serverTokenUsage
        );
      });
    });

    describe('user and message validation', () => {
      it('should reject if user not found', async () => {
        (User.findOne as MockFn).mockResolvedValue(null);

        req.body = {
          messageId: 'message-123',
          chatSessionId: 'session-123',
          tokenUsage: { totalTokens: 100 },
        };

        await reportTokenUsage(req as Request, res as Response, next);

        expect(next).toHaveBeenCalledWith(
          expect.objectContaining({
            message: 'User not found',
            statusCode: 404,
          })
        );
      });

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
        expect(tokenTrackingService.reconcileTokenUsage).not.toHaveBeenCalled();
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
        expect(tokenTrackingService.reconcileTokenUsage).not.toHaveBeenCalled();
      });

      it('should use server token usage when client submits manipulated low value', async () => {
        // Attacker submits 1 token but server says 1000
        const serverTokenUsage = { totalTokens: 1000 };
        (tokenVerificationService.verifyTokenUsage as MockFn).mockResolvedValue({
          verified: false,
          clientTokenUsage: { totalTokens: 1 },
          serverTokenUsage,
          discrepancy: 999,
          discrepancyPercent: 0.999,
          useFallback: false,
          error: 'Token usage discrepancy of 99.9% exceeds threshold',
        });
        (tokenVerificationService.getAuthoritativeTokenUsage as MockFn).mockReturnValue(serverTokenUsage);

        req.body = {
          messageId: 'external-message-id',
          chatSessionId: 'external-chat-id',
          tokenUsage: { totalTokens: 1 }, // Attacker submits very low value
        };

        await reportTokenUsage(req as Request, res as Response, next);

        // Should use server's authoritative value (1000), not client's (1)
        expect(tokenTrackingService.reconcileTokenUsage).toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          expect.anything(),
          serverTokenUsage
        );
      });
    });
  });
});
