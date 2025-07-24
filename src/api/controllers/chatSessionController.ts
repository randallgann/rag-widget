import { Request, Response, NextFunction } from 'express';
import { AppError } from '../middlewares/errorHandler';
import ChatSession from '../../db/models/ChatSession';
import ChatMessage from '../../db/models/ChatMessage';
import Channel from '../../db/models/Channel';
import User from '../../db/models/User';

// Create a simple logger
const logger = {
  debug: (message: string, data?: any) => {
    if (process.env.NODE_ENV !== 'production') {
      console.log(`[CHAT SESSION DEBUG] ${message}`, data || '');
    }
  },
  error: (message: string, data?: any) => {
    console.error(`[CHAT SESSION ERROR] ${message}`, data || '');
  },
  info: (message: string, data?: any) => {
    console.log(`[CHAT SESSION INFO] ${message}`, data || '');
  }
};

/**
 * Create a new chat session
 */
export const createChatSession = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth0Id = req.user!.userId;
    const { channelId, title, systemDescription, externalSessionId } = req.body;

    // Get the actual user UUID from auth0_id
    const user = await User.findOne({ where: { auth0Id } });
    if (!user) {
      throw new AppError('User not found', 404);
    }
    const userId = user.id;

    // Validate required fields
    if (!channelId) {
      throw new AppError('Channel ID is required', 400);
    }

    if (!title) {
      throw new AppError('Title is required', 400);
    }

    // Verify channel exists and belongs to user
    const channel = await Channel.findOne({
      where: { id: channelId, userId }
    });

    if (!channel) {
      throw new AppError('Channel not found or access denied', 404);
    }

    // Create chat session
    const chatSession = await ChatSession.create({
      userId,
      channelId,
      title,
      systemDescription,
      externalSessionId,
      contextId: channelId, // Use channelId as contextId by default
      isActive: true
    });

    logger.info(`Created chat session ${chatSession.id} for user ${userId} and channel ${channelId}`);

    res.status(201).json({
      status: 'success',
      data: {
        chatSession
      }
    });
  } catch (error) {
    logger.error('Error creating chat session:', error);
    next(error);
  }
};

/**
 * Get chat sessions for a channel
 */
export const getChatSessionsByChannel = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth0Id = req.user!.userId;
    const { channelId } = req.params;
    const { limit = 20, offset = 0, includeInactive = false } = req.query;

    // Get the actual user UUID from auth0_id
    const user = await User.findOne({ where: { auth0Id } });
    if (!user) {
      throw new AppError('User not found', 404);
    }
    const userId = user.id;

    // Verify channel exists and belongs to user
    const channel = await Channel.findOne({
      where: { id: channelId, userId }
    });

    if (!channel) {
      throw new AppError('Channel not found or access denied', 404);
    }

    // Build where clause
    const whereClause: any = {
      channelId,
      userId
    };

    if (!includeInactive) {
      whereClause.isActive = true;
    }

    // Get chat sessions
    const chatSessions = await ChatSession.findAll({
      where: whereClause,
      order: [['lastMessageAt', 'DESC'], ['createdAt', 'DESC']],
      limit: parseInt(limit as string),
      offset: parseInt(offset as string),
      include: [
        {
          model: ChatMessage,
          as: 'messages',
          attributes: ['id', 'authorRole', 'content', 'timestamp'],
          limit: 1,
          order: [['timestamp', 'DESC']]
        }
      ]
    });

    logger.debug(`Found ${chatSessions.length} chat sessions for channel ${channelId}`);

    res.json({
      status: 'success',
      data: {
        chatSessions,
        pagination: {
          limit: parseInt(limit as string),
          offset: parseInt(offset as string),
          total: chatSessions.length
        }
      }
    });
  } catch (error) {
    logger.error('Error getting chat sessions:', error);
    next(error);
  }
};

/**
 * Get a specific chat session
 */
export const getChatSession = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth0Id = req.user!.userId;
    const { sessionId } = req.params;

    // Get the actual user UUID from auth0_id
    const user = await User.findOne({ where: { auth0Id } });
    if (!user) {
      throw new AppError('User not found', 404);
    }
    const userId = user.id;

    const chatSession = await ChatSession.findOne({
      where: { id: sessionId, userId },
      include: [
        {
          model: Channel,
          as: 'channel',
          attributes: ['id', 'name']
        },
        {
          model: User,
          as: 'user',
          attributes: ['id', 'name', 'email']
        }
      ]
    });

    if (!chatSession) {
      throw new AppError('Chat session not found or access denied', 404);
    }

    res.json({
      status: 'success',
      data: {
        chatSession
      }
    });
  } catch (error) {
    logger.error('Error getting chat session:', error);
    next(error);
  }
};

/**
 * Update a chat session
 */
export const updateChatSession = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth0Id = req.user!.userId;
    const { sessionId } = req.params;
    const { title, systemDescription, externalSessionId, isActive, lastMessageAt } = req.body;

    // Get the actual user UUID from auth0_id
    const user = await User.findOne({ where: { auth0Id } });
    if (!user) {
      throw new AppError('User not found', 404);
    }
    const userId = user.id;

    const chatSession = await ChatSession.findOne({
      where: { id: sessionId, userId }
    });

    if (!chatSession) {
      throw new AppError('Chat session not found or access denied', 404);
    }

    // Update fields
    const updateData: any = {};
    if (title !== undefined) updateData.title = title;
    if (systemDescription !== undefined) updateData.systemDescription = systemDescription;
    if (externalSessionId !== undefined) updateData.externalSessionId = externalSessionId;
    if (isActive !== undefined) updateData.isActive = isActive;
    if (lastMessageAt !== undefined) updateData.lastMessageAt = new Date(lastMessageAt);

    await chatSession.update(updateData);

    logger.info(`Updated chat session ${sessionId} for user ${userId}`);

    res.json({
      status: 'success',
      data: {
        chatSession
      }
    });
  } catch (error) {
    logger.error('Error updating chat session:', error);
    next(error);
  }
};

/**
 * Delete a chat session
 */
export const deleteChatSession = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth0Id = req.user!.userId;
    const { sessionId } = req.params;

    // Get the actual user UUID from auth0_id
    const user = await User.findOne({ where: { auth0Id } });
    if (!user) {
      throw new AppError('User not found', 404);
    }
    const userId = user.id;

    const chatSession = await ChatSession.findOne({
      where: { id: sessionId, userId }
    });

    if (!chatSession) {
      throw new AppError('Chat session not found or access denied', 404);
    }

    // Delete the session (CASCADE will delete messages)
    await chatSession.destroy();

    logger.info(`Deleted chat session ${sessionId} for user ${userId}`);

    res.json({
      status: 'success',
      message: 'Chat session deleted successfully'
    });
  } catch (error) {
    logger.error('Error deleting chat session:', error);
    next(error);
  }
};

/**
 * Get or create an active chat session for a channel
 * This is used by the chat interface to get the current session
 */
export const getOrCreateChatSession = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth0Id = req.user!.userId;
    const { channelId } = req.params;

    // Get the actual user UUID from auth0_id
    const user = await User.findOne({ where: { auth0Id } });
    if (!user) {
      throw new AppError('User not found', 404);
    }
    const userId = user.id;

    // Verify channel exists and belongs to user
    const channel = await Channel.findOne({
      where: { id: channelId, userId }
    });

    if (!channel) {
      throw new AppError('Channel not found or access denied', 404);
    }

    // Try to find an active session first
    let chatSession = await ChatSession.findOne({
      where: {
        channelId,
        userId,
        isActive: true
      },
      order: [['lastMessageAt', 'DESC'], ['createdAt', 'DESC']]
    });

    // If no active session exists, create one
    if (!chatSession) {
      chatSession = await ChatSession.create({
        userId,
        channelId,
        title: `Channel Chat - ${channel.name}`,
        contextId: channelId,
        isActive: true
      });

      logger.info(`Created new chat session ${chatSession.id} for channel ${channelId}`);
    } else {
      logger.debug(`Found existing chat session ${chatSession.id} for channel ${channelId}`);
    }

    res.json({
      status: 'success',
      data: {
        chatSession
      }
    });
  } catch (error) {
    logger.error('Error getting or creating chat session:', error);
    next(error);
  }
};