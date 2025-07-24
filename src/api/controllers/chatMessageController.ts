import { Request, Response, NextFunction } from 'express';
import { AppError } from '../middlewares/errorHandler';
import ChatMessage from '../../db/models/ChatMessage';
import ChatSession from '../../db/models/ChatSession';
import User from '../../db/models/User';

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