import { Request, Response, NextFunction } from 'express';
import { AppError } from '../middlewares/errorHandler';
import ChatSession from '../../db/models/ChatSession';
import ChatMessage from '../../db/models/ChatMessage';
import Channel from '../../db/models/Channel';
import User from '../../db/models/User';
import { createLogger } from '../../utils/logger';
import { resolveForChannel } from '../../services/context/knowledgeContextResolver';
// Note: User model kept for associations - use req.resolvedUser from userResolver middleware for lookups

const logger = createLogger('CHAT SESSION');

/**
 * Create a new chat session
 */
export const createChatSession = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // User resolved by userResolver middleware
    const userId = req.resolvedUser!.id;
    const { channelId, title, systemDescription, externalSessionId } = req.body;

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

    // Resolve the knowledge context from the ALREADY-OWNERSHIP-CHECKED channel row (KC-03).
    // A foldered channel yields its folder slug; a legacy folderless channel yields channel.id.
    // Storing the raw channelId here was F-01: it pointed sessions at a Qdrant collection
    // (cc-{userId}-{channelId}-default) that never existed for foldered channels.
    const ref = await resolveForChannel(channel);

    // Create chat session
    const chatSession = await ChatSession.create({
      userId,
      channelId,
      title,
      systemDescription,
      externalSessionId,
      contextId: ref.contextId,
      isActive: true
    });

    logger.info(`Created chat session ${chatSession.id} for user ${userId} and channel ${channelId} (contextId=${ref.contextId}, source=${ref.source})`);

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
    // User resolved by userResolver middleware
    const userId = req.resolvedUser!.id;
    const { channelId } = req.params;
    const { limit = 20, offset = 0, includeInactive = false } = req.query;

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
    // User resolved by userResolver middleware
    const userId = req.resolvedUser!.id;
    const { sessionId } = req.params;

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
    // User resolved by userResolver middleware
    const userId = req.resolvedUser!.id;
    const { sessionId } = req.params;
    const { title, systemDescription, externalSessionId, isActive, lastMessageAt } = req.body;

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
    // User resolved by userResolver middleware
    const userId = req.resolvedUser!.id;
    const { sessionId } = req.params;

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
    // User resolved by userResolver middleware
    const userId = req.resolvedUser!.id;
    const { channelId } = req.params;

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
      // Resolve from the already-ownership-checked channel row (KC-03 / F-01).
      const ref = await resolveForChannel(channel);

      chatSession = await ChatSession.create({
        userId,
        channelId,
        title: `Channel Chat - ${channel.name}`,
        contextId: ref.contextId,
        isActive: true
      });

      logger.info(`Created new chat session ${chatSession.id} for channel ${channelId} (contextId=${ref.contextId}, source=${ref.source})`);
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