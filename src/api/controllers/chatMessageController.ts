import { Request, Response, NextFunction } from 'express';
import { AppError } from '../middlewares/errorHandler';
import ChatMessage from '../../db/models/ChatMessage';
import ChatSession from '../../db/models/ChatSession';
import User from '../../db/models/User';
import { tokenTrackingService } from '../../services/billing/tokenTrackingService';
import { tokenVerificationService } from '../../services/chat/tokenVerificationService';
import { ReportTokenUsageRequest, validateTokenUsage } from '../../types/tokenUsage';

// Create a simple logger
const logger = {
  debug: (message: string, data?: any) => {
    if (process.env.NODE_ENV !== 'production') {
      console.log(`[CHAT MESSAGE DEBUG] ${message}`, data || '');
    }
  },
  error: (message: string, data?: any) => {
    console.error(`[CHAT MESSAGE ERROR] ${message}`, data || '');
  },
  info: (message: string, data?: any) => {
    console.log(`[CHAT MESSAGE INFO] ${message}`, data || '');
  }
};

/**
 * Create a new chat message
 */
export const createChatMessage = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth0Id = req.user!.userId;

    // Get the actual user UUID from auth0_id
    const user = await User.findOne({ where: { auth0Id } });
    if (!user) {
      throw new AppError('User not found', 404);
    }
    const userId = user.id;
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
    const auth0Id = req.user!.userId;

    // Get the actual user UUID from auth0_id
    const user = await User.findOne({ where: { auth0Id } });
    if (!user) {
      throw new AppError('User not found', 404);
    }
    const userId = user.id;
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
    const whereClause: any = {
      chatSessionId: sessionId
    };

    // Add timestamp filter if provided
    if (since) {
      whereClause.timestamp = {
        $gte: new Date(since as string)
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
    const auth0Id = req.user!.userId;

    // Get the actual user UUID from auth0_id
    const user = await User.findOne({ where: { auth0Id } });
    if (!user) {
      throw new AppError('User not found', 404);
    }
    const userId = user.id;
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
    const messagesToCreate = messages.map((msg: any) => ({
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
    const auth0Id = req.user!.userId;

    // Get the actual user UUID from auth0_id
    const user = await User.findOne({ where: { auth0Id } });
    if (!user) {
      throw new AppError('User not found', 404);
    }
    const userId = user.id;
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
    const updateData: any = {};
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
    const auth0Id = req.user!.userId;

    // Get the actual user UUID from auth0_id
    const user = await User.findOne({ where: { auth0Id } });
    if (!user) {
      throw new AppError('User not found', 404);
    }
    const userId = user.id;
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
 * Report actual token usage from chat-copilot for reconciliation
 * This is called by the frontend after receiving token usage data via SignalR
 */
export const reportTokenUsage = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth0Id = req.user!.userId;

    // Get the actual user UUID from auth0_id
    const user = await User.findOne({ where: { auth0Id } });
    if (!user) {
      throw new AppError('User not found', 404);
    }
    const userId = user.id;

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
    const session = (chatMessage as any).chatSession as ChatSession;
    const sessionMatches =
      chatMessage.chatSessionId === chatSessionId ||
      session?.externalSessionId === chatSessionId;

    if (!sessionMatches) {
      logger.info(`Session mismatch: message.chatSessionId=${chatMessage.chatSessionId}, session.externalSessionId=${session?.externalSessionId}, provided=${chatSessionId}`);
      throw new AppError('Chat session ID does not match message', 400);
    }

    // Server-side verification against chat-copilot (Option 1 - full security)
    // Use the external session ID for chat-copilot API call
    const externalChatId = session?.externalSessionId || chatSessionId;
    const verificationResult = await tokenVerificationService.verifyTokenUsage(
      externalChatId,
      messageId,
      tokenUsage,
      userId
    );

    // Log verification result
    if (!verificationResult.verified && !verificationResult.useFallback) {
      logger.info(`Token usage verification failed for user ${userId}, message ${messageId}: ${verificationResult.error}`);
      // Use server data instead of rejecting - this prevents DoS while ensuring correct billing
    }

    // Get the authoritative token usage (server if available, client if not)
    const authoritativeTokenUsage = tokenVerificationService.getAuthoritativeTokenUsage(verificationResult);

    // Use our internal IDs for the reconciliation service
    const internalMessageId = chatMessage.id;
    const internalSessionId = chatMessage.chatSessionId;

    // Reconcile using the authoritative token usage
    const result = await tokenTrackingService.reconcileTokenUsage(
      userId,
      internalMessageId,
      internalSessionId,
      authoritativeTokenUsage
    );

    logger.info(
      `Token usage reported for message ${messageId}: estimated=${result.originalEstimate}, actual=${result.actualUsage}, adjusted=${result.adjustmentApplied}`
    );

    res.json({
      status: 'success',
      data: result
    });
  } catch (error) {
    logger.error('Error reporting token usage:', error);
    next(error);
  }
};