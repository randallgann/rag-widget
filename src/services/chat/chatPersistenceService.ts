import ChatSession from '../../db/models/ChatSession';
import ChatMessage from '../../db/models/ChatMessage';
import Channel from '../../db/models/Channel';
import { ChatSession as ChatServiceSession, ChatMessage as ChatServiceMessage } from './types';
import { createLogger } from '../../utils/logger';
import { resolveForChannel } from '../context/knowledgeContextResolver';

const logger = createLogger('CHAT PERSISTENCE');

/**
 * Service for managing chat persistence operations
 */
class ChatPersistenceService {
  
  /**
   * Get or create a chat session for a user and channel
   */
  async getOrCreateSession(userId: string, channelId: string, title?: string): Promise<ChatSession> {
    logger.debug(`Getting or creating session for user ${userId} and channel ${channelId}`);
    
    try {
      // Try to find an existing active session
      let session = await ChatSession.findOne({
        where: {
          userId,
          channelId,
          isActive: true
        },
        order: [['lastMessageAt', 'DESC'], ['createdAt', 'DESC']]
      });

      if (!session) {
        // Resolve the knowledge context rather than storing the raw channelId (F-01 / KC-03).
        // This function only receives a channelId, so the row must be loaded here.
        const channel = await Channel.findByPk(channelId);
        if (!channel) {
          throw new Error(`Channel not found: ${channelId}`);
        }
        const ref = await resolveForChannel(channel);

        // Create a new session
        session = await ChatSession.create({
          userId,
          channelId,
          title: title || `Channel Chat - ${channelId}`,
          contextId: ref.contextId,
          isActive: true
        });
        logger.info(`Created new chat session ${session.id} for user ${userId} and channel ${channelId} (contextId=${ref.contextId}, source=${ref.source})`);
      } else {
        logger.debug(`Found existing chat session ${session.id} for user ${userId} and channel ${channelId}`);
      }

      return session;
    } catch (error) {
      logger.error('Error getting or creating session:', error);
      throw error;
    }
  }

  /**
   * Store external session ID from chat-copilot
   */
  async updateExternalSessionId(sessionId: string, externalSessionId: string): Promise<void> {
    logger.debug(`Updating session ${sessionId} with external ID ${externalSessionId}`);
    
    try {
      await ChatSession.update(
        { externalSessionId },
        { where: { id: sessionId } }
      );
      logger.info(`Updated session ${sessionId} with external ID ${externalSessionId}`);
    } catch (error) {
      logger.error('Error updating external session ID:', error);
      throw error;
    }
  }

  /**
   * Store a chat message
   */
  async storeMessage(
    sessionId: string,
    authorRole: 'user' | 'assistant' | 'system' | 'tool' | 'function',
    content: string,
    externalMessageId?: string,
    timestamp?: Date,
    metadata?: any
  ): Promise<ChatMessage> {
    logger.debug(`Storing message for session ${sessionId}`);
    
    try {
      const message = await ChatMessage.create({
        chatSessionId: sessionId,
        authorRole,
        content,
        externalMessageId,
        timestamp: timestamp || new Date(),
        metadata: metadata || {}
      });

      // Update session's last message time
      await ChatSession.update(
        { lastMessageAt: message.timestamp },
        { where: { id: sessionId } }
      );

      logger.info(`Stored message ${message.id} for session ${sessionId}`);
      return message;
    } catch (error) {
      logger.error('Error storing message:', error);
      throw error;
    }
  }

  /**
   * Get messages for a session
   */
  async getMessages(sessionId: string, limit?: number, offset?: number): Promise<ChatMessage[]> {
    logger.debug(`Getting messages for session ${sessionId}`);
    
    try {
      const messages = await ChatMessage.findAll({
        where: { chatSessionId: sessionId },
        order: [['timestamp', 'ASC']],
        limit: limit || 50,
        offset: offset || 0
      });

      logger.debug(`Found ${messages.length} messages for session ${sessionId}`);
      return messages;
    } catch (error) {
      logger.error('Error getting messages:', error);
      throw error;
    }
  }

  /**
   * Sync messages from chat-copilot
   */
  async syncMessages(sessionId: string, externalMessages: any[]): Promise<number> {
    logger.debug(`Syncing ${externalMessages.length} messages for session ${sessionId}`);
    
    try {
      let syncedCount = 0;

      for (const extMsg of externalMessages) {
        // Check if message already exists
        const existingMessage = await ChatMessage.findOne({
          where: {
            chatSessionId: sessionId,
            externalMessageId: extMsg.id
          }
        });

        if (!existingMessage) {
          // Convert role from chat-copilot format to our format
          let authorRole: 'user' | 'assistant' | 'system' | 'tool' | 'function' = 'system';
          
          if (extMsg.role === 'user' || extMsg.authorRole === 0) {
            authorRole = 'user';
          } else if (extMsg.role === 'bot' || extMsg.role === 'assistant' || extMsg.authorRole === 1) {
            authorRole = 'assistant';
          } else if (extMsg.role === 'system') {
            authorRole = 'system';
          }

          await this.storeMessage(
            sessionId,
            authorRole,
            extMsg.content,
            extMsg.id,
            new Date(extMsg.timestamp || extMsg.createdOn),
            {
              synced: true,
              originalRole: extMsg.role,
              originalAuthorRole: extMsg.authorRole
            }
          );
          syncedCount++;
        }
      }

      logger.info(`Synced ${syncedCount} new messages for session ${sessionId}`);
      return syncedCount;
    } catch (error) {
      logger.error('Error syncing messages:', error);
      throw error;
    }
  }

  /**
   * Get sessions for a channel
   */
  async getSessionsForChannel(userId: string, channelId: string): Promise<ChatSession[]> {
    logger.debug(`Getting sessions for user ${userId} and channel ${channelId}`);
    
    try {
      const sessions = await ChatSession.findAll({
        where: {
          userId,
          channelId,
          isActive: true
        },
        order: [['lastMessageAt', 'DESC'], ['createdAt', 'DESC']],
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

      logger.debug(`Found ${sessions.length} sessions for user ${userId} and channel ${channelId}`);
      return sessions;
    } catch (error) {
      logger.error('Error getting sessions for channel:', error);
      throw error;
    }
  }

  /**
   * Convert our ChatSession to chat service format
   */
  toChatServiceSession(session: ChatSession): ChatServiceSession {
    return {
      id: session.externalSessionId || session.id,
      title: session.title,
      createdOn: session.createdAt.toISOString(),
      systemDescription: session.systemDescription || undefined,
      memoryBalance: parseFloat(session.memoryBalance.toString()),
      enabledPlugins: session.enabledPlugins,
      contextId: session.contextId || undefined
    };
  }

  /**
   * Convert our ChatMessage to chat service format
   */
  toChatServiceMessage(message: ChatMessage): ChatServiceMessage {
    // Map our author roles to chat service format
    let role: 'user' | 'bot' | 'system' = 'system';
    if (message.authorRole === 'user') {
      role = 'user';
    } else if (message.authorRole === 'assistant') {
      role = 'bot';
    } else if (message.authorRole === 'system') {
      role = 'system';
    }

    return {
      id: message.externalMessageId || message.id,
      chatId: message.chatSessionId,
      role,
      content: message.content,
      createdOn: message.timestamp.toISOString(),
      timestamp: message.timestamp.toISOString()
    };
  }

  /**
   * Convert chat service messages to our format
   */
  fromChatServiceMessages(messages: ChatServiceMessage[]): any[] {
    return messages.map(msg => ({
      id: msg.id,
      role: msg.role,
      authorRole: msg.role === 'user' ? 0 : 1, // 0 for user, 1 for bot/assistant
      content: msg.content,
      timestamp: msg.timestamp || msg.createdOn,
      createdOn: msg.createdOn
    }));
  }
}

// Export a singleton instance
export const chatPersistenceService = new ChatPersistenceService();