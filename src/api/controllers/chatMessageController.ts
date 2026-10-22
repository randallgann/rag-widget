import { Request, Response, NextFunction } from 'express';
import { Op, WhereOptions } from 'sequelize';
import { AppError } from '../middlewares/errorHandler';
import ChatMessage from '../../db/models/ChatMessage';
import ChatSession from '../../db/models/ChatSession';
import { tokenTrackingService } from '../../services/billing/tokenTrackingService';
import { tokenVerificationService } from '../../services/chat/tokenVerificationService';
import { ReportTokenUsageRequest, validateTokenUsage } from '../../types/tokenUsage';
import { loadPricingConfig, microsToUsdString, queryFee } from '../../services/pricing/pricingService';
import { createLogger } from '../../utils/logger';
// Note: User model import removed - use req.resolvedUser from userResolver middleware

const logger = createLogger('CHAT MESSAGE');

/**
 * Input for bulk message creation
 */
interface BulkMessageInput {
  authorRole: 'user' | 'assistant' | 'system' | 'tool' | 'function';
  content: string;
  prompt?: string;
  externalMessageId?: string;
  tokenUsage?: Record<string, number>;
  citations?: string[];
  metadata?: Record<string, unknown>;
  timestamp?: string;
}

/**
 * Message attributes for update operations
 */
interface MessageUpdateData {
  content?: string;
  externalMessageId?: string;
  tokenUsage?: Record<string, number>;
  citations?: string[];
  metadata?: Record<string, unknown>;
}

/**
 * ChatMessage with included associations
 */
interface ChatMessageWithSession extends ChatMessage {
  chatSession?: ChatSession;
}

/**
 * Create a new chat message
 */
export const createChatMessage = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // User resolved by userResolver middleware
    const userId = req.resolvedUser!.id;
    const { 
      chatSessionId, 
      authorRole, 
      content, 
      prompt, 
      externalMessageId,
      tokenUsage,
      citations,
      metadata,
      timestamp 
    } = req.body;

    // Validate required fields
    if (!chatSessionId) {
      throw new AppError('Chat session ID is required', 400);
    }

    if (!authorRole) {
      throw new AppError('Author role is required', 400);
    }

    if (!content) {
      throw new AppError('Content is required', 400);
    }

    // Verify chat session exists and belongs to user
    const chatSession = await ChatSession.findOne({
      where: { id: chatSessionId, userId }
    });

    if (!chatSession) {
      throw new AppError('Chat session not found or access denied', 404);
    }

    // Create chat message
    const chatMessage = await ChatMessage.create({
      chatSessionId,
      authorRole,
      content,
      prompt,
      externalMessageId,
      tokenUsage,
      citations,
      metadata: metadata || {},
      timestamp: timestamp ? new Date(timestamp) : new Date()
    });

    // Update session's last message time
    await chatSession.update({
      lastMessageAt: chatMessage.timestamp
    });

    logger.info(`Created chat message ${chatMessage.id} for session ${chatSessionId}`);

    res.status(201).json({
      status: 'success',
      data: {
        chatMessage
      }
    });
  } catch (error) {
    logger.error('Error creating chat message:', error);
    next(error);
  }
};

/**
 * Get messages for a chat session
 */
export const getChatMessages = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // User resolved by userResolver middleware
    const userId = req.resolvedUser!.id;
    const { sessionId } = req.params;
    const { limit = 50, offset = 0, since } = req.query;

    // Verify chat session exists and belongs to user
    const chatSession = await ChatSession.findOne({
      where: { id: sessionId, userId }
    });

    if (!chatSession) {
      throw new AppError('Chat session not found or access denied', 404);
    }

    // Build where clause
    const whereClause: WhereOptions<ChatMessage> = {
      chatSessionId: sessionId
    };

    // Add timestamp filter if provided
    if (since) {
      (whereClause as Record<string, unknown>).timestamp = {
        [Op.gte]: new Date(since as string)
      };
    }

    // Get messages
    const messages = await ChatMessage.findAll({
      where: whereClause,
      order: [['timestamp', 'ASC']],
      limit: parseInt(limit as string),
      offset: parseInt(offset as string)
    });

    logger.debug(`Found ${messages.length} messages for session ${sessionId}`);

    res.json({
      status: 'success',
      data: {
        messages,
        pagination: {
          limit: parseInt(limit as string),
          offset: parseInt(offset as string),
          total: messages.length
        }
      }
    });
  } catch (error) {
    logger.error('Error getting chat messages:', error);
    next(error);
  }
};

/**
 * Bulk create chat messages
 */
export const bulkCreateChatMessages = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // User resolved by userResolver middleware
    const userId = req.resolvedUser!.id;
    const { sessionId } = req.params;
    const { messages } = req.body;

    if (!Array.isArray(messages) || messages.length === 0) {
      throw new AppError('Messages array is required and must not be empty', 400);
    }

    // Verify chat session exists and belongs to user
    const chatSession = await ChatSession.findOne({
      where: { id: sessionId, userId }
    });

    if (!chatSession) {
      throw new AppError('Chat session not found or access denied', 404);
    }

    // Prepare messages for bulk insert
    const messagesToCreate = (messages as BulkMessageInput[]).map((msg) => ({
      chatSessionId: sessionId,
      authorRole: msg.authorRole,
      content: msg.content,
      prompt: msg.prompt,
      externalMessageId: msg.externalMessageId,
      tokenUsage: msg.tokenUsage,
      citations: msg.citations,
      metadata: msg.metadata || {},
      timestamp: msg.timestamp ? new Date(msg.timestamp) : new Date()
    }));

    // Validate all messages
    for (const msg of messagesToCreate) {
      if (!msg.authorRole || !msg.content) {
        throw new AppError('All messages must have authorRole and content', 400);
      }
    }

    // Bulk create messages
    const createdMessages = await ChatMessage.bulkCreate(messagesToCreate);

    // Update session's last message time with the latest message
    const latestTimestamp = Math.max(...messagesToCreate.map(m => m.timestamp.getTime()));
    await chatSession.update({
      lastMessageAt: new Date(latestTimestamp)
    });

    logger.info(`Bulk created ${createdMessages.length} messages for session ${sessionId}`);

    res.status(201).json({
      status: 'success',
      data: {
        messages: createdMessages,
        count: createdMessages.length
      }
    });
  } catch (error) {
    logger.error('Error bulk creating chat messages:', error);
    next(error);
  }
};

/**
 * Update a chat message
 */
export const updateChatMessage = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // User resolved by userResolver middleware
    const userId = req.resolvedUser!.id;
    const { messageId } = req.params;
    const { content, externalMessageId, tokenUsage, citations, metadata } = req.body;

    // Find message and verify ownership through session
    const chatMessage = await ChatMessage.findOne({
      where: { id: messageId },
      include: [
        {
          model: ChatSession,
          as: 'chatSession',
          where: { userId }
        }
      ]
    });

    if (!chatMessage) {
      throw new AppError('Chat message not found or access denied', 404);
    }

    // Update fields
    const updateData: MessageUpdateData = {};
    if (content !== undefined) updateData.content = content;
    if (externalMessageId !== undefined) updateData.externalMessageId = externalMessageId;
    if (tokenUsage !== undefined) updateData.tokenUsage = tokenUsage;
    if (citations !== undefined) updateData.citations = citations;
    if (metadata !== undefined) updateData.metadata = metadata;

    await chatMessage.update(updateData);

    logger.info(`Updated chat message ${messageId}`);

    res.json({
      status: 'success',
      data: {
        chatMessage
      }
    });
  } catch (error) {
    logger.error('Error updating chat message:', error);
    next(error);
  }
};

/**
 * Delete a chat message
 */
export const deleteChatMessage = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // User resolved by userResolver middleware
    const userId = req.resolvedUser!.id;
    const { messageId } = req.params;

    // Find message and verify ownership through session
    const chatMessage = await ChatMessage.findOne({
      where: { id: messageId },
      include: [
        {
          model: ChatSession,
          as: 'chatSession',
          where: { userId }
        }
      ]
    });

    if (!chatMessage) {
      throw new AppError('Chat message not found or access denied', 404);
    }

    await chatMessage.destroy();

    logger.info(`Deleted chat message ${messageId}`);

    res.json({
      status: 'success',
      message: 'Chat message deleted successfully'
    });
  } catch (error) {
    logger.error('Error deleting chat message:', error);
    next(error);
  }
};

/**
 * The browser's after-answer report for a dashboard channel chat message (POST /api/chat/usage).
 * Charges the flat chat fee once chat-copilot confirms the answer (Issue #34 R5) and records the
 * token usage unpriced. Channel chat goes browser -> chat-copilot directly, so this report is the
 * only point rag-widget learns an answer finished.
 */
export const reportTokenUsage = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // User resolved by userResolver middleware
    const userId = req.resolvedUser!.id;

    const { messageId, chatSessionId, tokenUsage } = req.body as ReportTokenUsageRequest;

    // Validate required fields
    if (!messageId) {
      throw new AppError('Message ID is required', 400);
    }

    if (!chatSessionId) {
      throw new AppError('Chat session ID is required', 400);
    }

    if (!tokenUsage) {
      throw new AppError('Token usage is required', 400);
    }

    // Validate token usage for reasonable bounds and consistency (Option 3 - immediate mitigation)
    const validationResult = validateTokenUsage(tokenUsage);
    if (!validationResult.valid) {
      logger.info(`Token usage validation failed for user ${userId}: ${validationResult.error}`);
      throw new AppError(`Invalid token usage: ${validationResult.error}`, 400);
    }

    // The messageId from the frontend is chat-copilot's external message ID
    // We need to look it up by externalMessageId to find our internal record
    const chatMessage = await ChatMessage.findOne({
      where: { externalMessageId: messageId },
      include: [
        {
          model: ChatSession,
          as: 'chatSession',
          where: { userId }
        }
      ]
    });

    if (!chatMessage) {
      logger.info(`Message lookup failed for externalMessageId: ${messageId}, userId: ${userId}`);
      throw new AppError('Chat message not found or access denied', 404);
    }

    // Verify the session ID matches - check both internal ID and external session ID
    // Frontend might send either our persistentSessionId (internal) or chat-copilot's chatId (external)
    const session = (chatMessage as ChatMessageWithSession).chatSession;
    const sessionMatches =
      chatMessage.chatSessionId === chatSessionId ||
      session?.externalSessionId === chatSessionId;

    if (!sessionMatches) {
      logger.info(`Session mismatch: message.chatSessionId=${chatMessage.chatSessionId}, session.externalSessionId=${session?.externalSessionId}, provided=${chatSessionId}`);
      throw new AppError('Chat session ID does not match message', 400);
    }

    // Issue #34 R5: the flat chat fee ($0.02 by default, the /v1 query fee) is charged only once
    // chat-copilot confirms this message is an assistant answer in this chat. That fetch is the
    // server-side "answer finished" proof; the client's numbers never price anything. Idempotent on
    // the chat-copilot message id: a repeat report charges nothing.
    const externalChatId = session?.externalSessionId || chatSessionId;
    const confirmation = await tokenVerificationService.confirmAssistantMessage(externalChatId, messageId, userId);

    // Token usage and the model are recorded unpriced, for a later cost analysis (§1.4).
    const usage = confirmation.serverTokenUsage ?? tokenUsage;
    const modelId = tokenUsage.model ?? usage.model ?? null;
    try {
      await ChatMessage.update(
        { tokenUsage: { ...usage, ...(modelId && { model: modelId }) } },
        { where: { id: chatMessage.id } }
      );
    } catch (recordError: any) {
      logger.warn(`Could not record token usage on message ${chatMessage.id}: ${recordError.message}`);
    }

    if (!confirmation.confirmed) {
      logger.warn(`chat_fee not charged for message ${messageId} (user ${userId}): ${confirmation.reason}`);
      res.json({
        status: 'success',
        data: { charged: false, outcome: 'not_confirmed', fee_usd: '0.00' }
      });
      return;
    }

    const charge = await tokenTrackingService.chargeFee(userId, {
      feeType: 'chat_fee',
      usdMicros: queryFee(loadPricingConfig()),
      idempotencyKey: messageId,
      description: `Channel chat answer ${messageId}`,
      chatSessionId: chatMessage.chatSessionId,
      modelId,
      actualTokensUsed: usage.totalTokens
    });

    res.json({
      status: 'success',
      data: {
        charged: charge.outcome === 'charged',
        outcome: charge.outcome,
        fee_usd: microsToUsdString(charge.usdMicros),
        balance_usd: microsToUsdString(charge.balanceUsdMicros),
        balanceUsdMicros: charge.balanceUsdMicros
      }
    });
  } catch (error) {
    logger.error('Error reporting token usage:', error);
    next(error);
  }
};