import { Request, Response, NextFunction } from 'express';
import { AppError } from '../middlewares/errorHandler';
import ChatSession from '../../db/models/ChatSession';
import ChatMessage from '../../db/models/ChatMessage';
import Widget from '../../db/models/Widget';
import User from '../../db/models/User';
import { createLogger } from '../../utils/logger';
import { SessionOrigin } from '../../db/models/ChatSession';

const logger = createLogger('WIDGET CHAT');

/**
 * Create a new chat session for a widget
 */
export const createWidgetChatSession = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.resolvedUser!.id;
    const { widgetId, title, systemDescription, externalSessionId, sessionOrigin = 'dashboard' } = req.body;

    if (!widgetId) {
      throw new AppError('Widget ID is required', 400);
    }

    if (!title) {
      throw new AppError('Title is required', 400);
    }

    // Verify widget exists and user has access (either owns it directly or via channel)
    const widget = await Widget.findOne({
      where: { id: widgetId }
    });

    if (!widget) {
      throw new AppError('Widget not found', 404);
    }

    // Check ownership - either direct owner or owner via channel
    const hasAccess = widget.userId === userId ||
      await Widget.findOne({
        where: { id: widgetId },
        include: [{
          model: require('../../db/models/Channel').default,
          as: 'channel',
          where: { userId }
        }]
      });

    if (!hasAccess) {
      throw new AppError('Widget not found or access denied', 404);
    }

    // Create chat session with widget reference
    const chatSession = await ChatSession.create({
      userId,
      widgetId,
      channelId: widget.channelId, // Also set channelId if widget is channel-based
      title,
      systemDescription,
      externalSessionId,
      sessionOrigin: sessionOrigin as SessionOrigin,
      contextId: widget.slug || widgetId, // Use widget slug as contextId for Qdrant
      isActive: true
    });

    logger.info(`Created chat session ${chatSession.id} for user ${userId} and widget ${widgetId}`);

    res.status(201).json({
      status: 'success',
      data: {
        chatSession
      }
    });
  } catch (error) {
    logger.error('Error creating widget chat session:', error);
    next(error);
  }
};

/**
 * Get chat sessions for a widget
 */
export const getChatSessionsByWidget = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.resolvedUser!.id;
    const { widgetId } = req.params;
    const {
      limit = 20,
      offset = 0,
      includeInactive = false,
      sessionOrigin
    } = req.query;

    // Verify widget exists and user has access
    const widget = await Widget.findOne({
      where: { id: widgetId }
    });

    if (!widget) {
      throw new AppError('Widget not found', 404);
    }

    // Check ownership
    const hasAccess = widget.userId === userId ||
      await Widget.findOne({
        where: { id: widgetId },
        include: [{
          model: require('../../db/models/Channel').default,
          as: 'channel',
          where: { userId }
        }]
      });

    if (!hasAccess) {
      throw new AppError('Widget not found or access denied', 404);
    }

    // Build where clause
    const whereClause: any = {
      widgetId
    };

    // Only filter by userId for dashboard sessions (user's own sessions)
    // Embed sessions are from end users and should be visible to widget owner
    if (sessionOrigin === 'dashboard') {
      whereClause.userId = userId;
    }

    if (!includeInactive) {
      whereClause.isActive = true;
    }

    if (sessionOrigin) {
      whereClause.sessionOrigin = sessionOrigin;
    }

    // Get chat sessions with latest message preview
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
        },
        {
          model: User,
          as: 'user',
          attributes: ['id', 'name', 'email']
        }
      ]
    });

    // Get total count for pagination
    const total = await ChatSession.count({ where: whereClause });

    logger.debug(`Found ${chatSessions.length} chat sessions for widget ${widgetId}`);

    res.json({
      status: 'success',
      data: {
        chatSessions,
        pagination: {
          limit: parseInt(limit as string),
          offset: parseInt(offset as string),
          total
        }
      }
    });
  } catch (error) {
    logger.error('Error getting widget chat sessions:', error);
    next(error);
  }
};

/**
 * Get or create an active chat session for a widget (dashboard use)
 */
export const getOrCreateWidgetChatSession = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.resolvedUser!.id;
    const { widgetId } = req.params;

    // Verify widget exists and user has access
    const widget = await Widget.findOne({
      where: { id: widgetId }
    });

    if (!widget) {
      throw new AppError('Widget not found', 404);
    }

    // Check ownership
    const hasAccess = widget.userId === userId ||
      await Widget.findOne({
        where: { id: widgetId },
        include: [{
          model: require('../../db/models/Channel').default,
          as: 'channel',
          where: { userId }
        }]
      });

    if (!hasAccess) {
      throw new AppError('Widget not found or access denied', 404);
    }

    // Try to find an active dashboard session first
    let chatSession = await ChatSession.findOne({
      where: {
        widgetId,
        userId,
        sessionOrigin: 'dashboard',
        isActive: true
      },
      order: [['lastMessageAt', 'DESC'], ['createdAt', 'DESC']]
    });

    // If no active session exists, create one
    if (!chatSession) {
      chatSession = await ChatSession.create({
        userId,
        widgetId,
        channelId: widget.channelId, // Also set channelId if widget is channel-based
        title: `Widget Chat - ${widget.name}`,
        sessionOrigin: 'dashboard',
        contextId: widget.slug || widgetId,
        isActive: true
      });

      logger.info(`Created new chat session ${chatSession.id} for widget ${widgetId}`);
    } else {
      logger.debug(`Found existing chat session ${chatSession.id} for widget ${widgetId}`);
    }

    res.json({
      status: 'success',
      data: {
        chatSession,
        widget: {
          id: widget.id,
          name: widget.name,
          slug: widget.slug,
          kernelStatus: widget.kernelStatus,
          qdrantCollectionStatus: widget.qdrantCollectionStatus
        }
      }
    });
  } catch (error) {
    logger.error('Error getting or creating widget chat session:', error);
    next(error);
  }
};

/**
 * Get a specific chat session by ID
 */
export const getWidgetChatSession = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.resolvedUser!.id;
    const { sessionId } = req.params;

    const chatSession = await ChatSession.findOne({
      where: { id: sessionId },
      include: [
        {
          model: Widget,
          as: 'widget',
          attributes: ['id', 'name', 'slug', 'kernelStatus', 'qdrantCollectionStatus']
        },
        {
          model: User,
          as: 'user',
          attributes: ['id', 'name', 'email']
        }
      ]
    });

    if (!chatSession) {
      throw new AppError('Chat session not found', 404);
    }

    // Check access - owner of session OR owner of widget
    const isSessionOwner = chatSession.userId === userId;
    let isWidgetOwner = false;
    if (chatSession.widgetId) {
      const widget = await Widget.findByPk(chatSession.widgetId);
      isWidgetOwner = !!(widget && (widget.userId === userId ||
        await Widget.findOne({
          where: { id: chatSession.widgetId! },
          include: [{
            model: require('../../db/models/Channel').default,
            as: 'channel',
            where: { userId }
          }]
        })));
    }

    if (!isSessionOwner && !isWidgetOwner) {
      throw new AppError('Chat session not found or access denied', 404);
    }

    res.json({
      status: 'success',
      data: {
        chatSession
      }
    });
  } catch (error) {
    logger.error('Error getting widget chat session:', error);
    next(error);
  }
};

/**
 * Update a chat session
 */
export const updateWidgetChatSession = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.resolvedUser!.id;
    const { sessionId } = req.params;
    const { title, systemDescription, externalSessionId, isActive, lastMessageAt } = req.body;

    const chatSession = await ChatSession.findOne({
      where: { id: sessionId }
    });

    if (!chatSession) {
      throw new AppError('Chat session not found', 404);
    }

    // Check access - owner of session OR owner of widget
    const isSessionOwner = chatSession.userId === userId;
    let isWidgetOwner = false;
    if (chatSession.widgetId) {
      const widget = await Widget.findByPk(chatSession.widgetId);
      isWidgetOwner = !!(widget && (widget.userId === userId ||
        await Widget.findOne({
          where: { id: chatSession.widgetId! },
          include: [{
            model: require('../../db/models/Channel').default,
            as: 'channel',
            where: { userId }
          }]
        })));
    }

    if (!isSessionOwner && !isWidgetOwner) {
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

    logger.info(`Updated chat session ${sessionId}`);

    res.json({
      status: 'success',
      data: {
        chatSession
      }
    });
  } catch (error) {
    logger.error('Error updating widget chat session:', error);
    next(error);
  }
};

/**
 * Delete a chat session
 */
export const deleteWidgetChatSession = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.resolvedUser!.id;
    const { sessionId } = req.params;

    const chatSession = await ChatSession.findOne({
      where: { id: sessionId }
    });

    if (!chatSession) {
      throw new AppError('Chat session not found', 404);
    }

    // Check access - owner of session OR owner of widget
    const isSessionOwner = chatSession.userId === userId;
    let isWidgetOwner = false;
    if (chatSession.widgetId) {
      const widget = await Widget.findByPk(chatSession.widgetId);
      isWidgetOwner = !!(widget && (widget.userId === userId ||
        await Widget.findOne({
          where: { id: chatSession.widgetId! },
          include: [{
            model: require('../../db/models/Channel').default,
            as: 'channel',
            where: { userId }
          }]
        })));
    }

    if (!isSessionOwner && !isWidgetOwner) {
      throw new AppError('Chat session not found or access denied', 404);
    }

    // Delete the session (CASCADE will delete messages)
    await chatSession.destroy();

    logger.info(`Deleted chat session ${sessionId}`);

    res.json({
      status: 'success',
      message: 'Chat session deleted successfully'
    });
  } catch (error) {
    logger.error('Error deleting widget chat session:', error);
    next(error);
  }
};

/**
 * Get messages for a widget chat session
 */
export const getWidgetChatMessages = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.resolvedUser!.id;
    const { sessionId } = req.params;
    const { limit = 50, offset = 0 } = req.query;

    const chatSession = await ChatSession.findOne({
      where: { id: sessionId }
    });

    if (!chatSession) {
      throw new AppError('Chat session not found', 404);
    }

    // Check access
    const isSessionOwner = chatSession.userId === userId;
    let isWidgetOwner = false;
    if (chatSession.widgetId) {
      const widget = await Widget.findByPk(chatSession.widgetId);
      isWidgetOwner = !!(widget && (widget.userId === userId ||
        await Widget.findOne({
          where: { id: chatSession.widgetId! },
          include: [{
            model: require('../../db/models/Channel').default,
            as: 'channel',
            where: { userId }
          }]
        })));
    }

    if (!isSessionOwner && !isWidgetOwner) {
      throw new AppError('Chat session not found or access denied', 404);
    }

    const messages = await ChatMessage.findAll({
      where: { chatSessionId: sessionId },
      order: [['timestamp', 'ASC']],
      limit: parseInt(limit as string),
      offset: parseInt(offset as string)
    });

    const total = await ChatMessage.count({ where: { chatSessionId: sessionId } });

    res.json({
      status: 'success',
      data: {
        messages,
        pagination: {
          limit: parseInt(limit as string),
          offset: parseInt(offset as string),
          total
        }
      }
    });
  } catch (error) {
    logger.error('Error getting widget chat messages:', error);
    next(error);
  }
};

/**
 * Create a message in a widget chat session
 */
export const createWidgetChatMessage = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.resolvedUser!.id;
    const { chatSessionId, authorRole, content, externalMessageId, metadata } = req.body;

    if (!chatSessionId) {
      throw new AppError('Chat session ID is required', 400);
    }

    if (!content) {
      throw new AppError('Content is required', 400);
    }

    const chatSession = await ChatSession.findOne({
      where: { id: chatSessionId }
    });

    if (!chatSession) {
      throw new AppError('Chat session not found', 404);
    }

    // Check access
    const isSessionOwner = chatSession.userId === userId;
    let isWidgetOwner = false;
    if (chatSession.widgetId) {
      const widget = await Widget.findByPk(chatSession.widgetId);
      isWidgetOwner = !!(widget && (widget.userId === userId ||
        await Widget.findOne({
          where: { id: chatSession.widgetId! },
          include: [{
            model: require('../../db/models/Channel').default,
            as: 'channel',
            where: { userId }
          }]
        })));
    }

    if (!isSessionOwner && !isWidgetOwner) {
      throw new AppError('Chat session not found or access denied', 404);
    }

    // Create the message
    const message = await ChatMessage.create({
      chatSessionId,
      authorRole: authorRole || 'user',
      content,
      externalMessageId,
      metadata: metadata || {}
    });

    // Update session's lastMessageAt
    await chatSession.update({
      lastMessageAt: new Date()
    });

    logger.info(`Created message ${message.id} in session ${chatSessionId}`);

    res.status(201).json({
      status: 'success',
      data: {
        message
      }
    });
  } catch (error) {
    logger.error('Error creating widget chat message:', error);
    next(error);
  }
};
