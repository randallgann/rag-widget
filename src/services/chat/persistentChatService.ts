import { chatService } from './chatService';
import { chatPersistenceService } from './chatPersistenceService';
import { ChatSession, ChatMessage } from './types';
import ChatSessionModel from '../../db/models/ChatSession';
import ChannelModel from '../../db/models/Channel';
import { createLogger } from '../../utils/logger';
import { resolveForChannel } from '../context/knowledgeContextResolver';
// ChatMessageModel imported for type reference only

const logger = createLogger('PERSISTENT CHAT');

/**
 * Persistent chat service that integrates database persistence with chat-copilot
 * This service maintains chat history across service restarts
 */
class PersistentChatService {

  /**
   * Set the API URL for chat service
   */
  setApiUrl(apiUrl: string): void {
    chatService.setApiUrl(apiUrl);
  }

  /**
   * Resolve a channel's contextId for the chat-copilot transport (F-01 / KC-03).
   *
   * `chatService` is bundled into the BROWSER bundle (it is imported from
   * src/views/widgets/components/WidgetChatInterface.tsx), so it must never import the
   * Sequelize-backed resolver (spec AMENDMENT 2). Its `contextSlug || channelId` fallback is a
   * transport default for a parameter its callers are expected to supply — and this server-side
   * caller supplied nothing, so every call fell back to the RAW channelId. That is the same F-01
   * defect: a foldered channel would target cc-{userId}-{channelId}-default, which does not exist.
   *
   * Returns undefined when the channel row is missing, preserving chatService's existing fallback.
   */
  private async resolveContextSlug(channelId: string): Promise<string | undefined> {
    try {
      const channel = await ChannelModel.findByPk(channelId);
      if (!channel) {
        logger.warn(`Channel ${channelId} not found; falling back to channelId as contextId`);
        return undefined;
      }
      const ref = await resolveForChannel(channel);
      logger.debug(`Resolved contextId=${ref.contextId} (source=${ref.source}) for channel ${channelId}`);
      return ref.contextId;
    } catch (error: any) {
      logger.error(`Error resolving context for channel ${channelId}:`, error);
      return undefined;
    }
  }

  /**
   * Get or create a chat session with persistence
   */
  async getOrCreateChatSession(
    channelId: string, 
    authToken: string, 
    userId?: string, 
    userName?: string
  ): Promise<ChatSession> {
    logger.debug(`Getting or creating chat session for channel: ${channelId}, user: ${userId}`);
    
    if (!userId) {
      throw new Error('User ID is required for persistent chat sessions');
    }

    try {
      // First, get or create a session in our database
      const persistentSession = await chatPersistenceService.getOrCreateSession(
        userId,
        channelId,
        `Channel Chat - ${channelId}`
      );

      logger.debug(`Got persistent session ${persistentSession.id} with external ID: ${persistentSession.externalSessionId}`);

      // Resolve once and use for BOTH the lookup and the create below — they must agree on the
      // context or the lookup would search a different namespace than the one we create into.
      const contextSlug = await this.resolveContextSlug(channelId);

      // If we already have an external session ID, try to get it from chat-copilot
      if (persistentSession.externalSessionId) {
        try {
          const sessions = await chatService.getChatSessionsByChannel(
            channelId,
            authToken,
            0,
            -1,
            userId,
            userName,
            contextSlug
          );

          // Find the session with matching external ID
          const externalSession = sessions.find(s => s.id === persistentSession.externalSessionId);
          if (externalSession) {
            logger.debug(`Found existing external session ${externalSession.id}`);
            return externalSession;
          } else {
            logger.warn(`External session ${persistentSession.externalSessionId} not found, creating new one`);
          }
        } catch (error) {
          logger.warn('Failed to find external session, creating new one:', error);
        }
      }

      // Create a new session in chat-copilot (contextSlug is the 5th positional arg)
      const externalSession = await chatService.createChatSession(
        channelId,
        authToken,
        userId,
        userName,
        contextSlug
      );

      // Update our persistent session with the external ID
      await chatPersistenceService.updateExternalSessionId(
        persistentSession.id,
        externalSession.id
      );

      logger.info(`Created external session ${externalSession.id} and linked to persistent session ${persistentSession.id}`);

      return externalSession;
    } catch (error) {
      logger.error('Error in getOrCreateChatSession:', error);
      throw error;
    }
  }

  /**
   * Get chat messages with persistence
   */
  async getChatMessages(
    chatId: string, 
    authToken: string, 
    skip: number = 0, 
    count: number = -1,
    userId?: string,
    userName?: string
  ): Promise<ChatMessage[]> {
    logger.debug(`Getting messages for chat ${chatId}`);

    try {
      // First, try to get from our persistent storage
      let persistentSession: ChatSessionModel | null = null;
      
      if (userId) {
        // Find the persistent session by external ID or channel context
        persistentSession = await ChatSessionModel.findOne({
          where: {
            userId,
            externalSessionId: chatId
          }
        });

        if (persistentSession) {
          logger.debug(`Found persistent session ${persistentSession.id} for external session ${chatId}`);
          
          // Get messages from persistence
          const persistentMessages = await chatPersistenceService.getMessages(
            persistentSession.id,
            count > 0 ? count : undefined,
            skip
          );

          if (persistentMessages.length > 0) {
            logger.debug(`Retrieved ${persistentMessages.length} messages from persistence`);
            
            // Convert to chat service format and return
            const chatServiceMessages = persistentMessages.map(msg => 
              chatPersistenceService.toChatServiceMessage(msg)
            );

            // Optionally sync with external service for any new messages
            this.syncMessagesInBackground(persistentSession, authToken, userId, userName);

            return chatServiceMessages;
          }
        }
      }

      // Fallback to external service
      logger.debug('Fetching messages from external chat service');
      const externalMessages = await chatService.getChatMessages(
        chatId,
        authToken,
        skip,
        count,
        userId,
        userName
      );

      // Store messages in persistence if we have a session
      if (persistentSession && externalMessages.length > 0) {
        logger.debug(`Storing ${externalMessages.length} messages in persistence`);
        const convertedMessages = chatPersistenceService.fromChatServiceMessages(externalMessages);
        await chatPersistenceService.syncMessages(persistentSession.id, convertedMessages);
      }

      return externalMessages;
    } catch (error) {
      logger.error('Error getting chat messages:', error);
      throw error;
    }
  }

  /**
   * Send a chat message with persistence
   */
  async sendChatMessage(
    chatId: string, 
    message: string, 
    channelId: string, 
    authToken: string, 
    messageType: string = "message",
    userId?: string,
    userName?: string
  ): Promise<any> {
    logger.debug(`Sending message to chat ${chatId}`);

    try {
      // Store user message immediately in persistence
      let persistentSession: ChatSessionModel | null = null;
      
      if (userId) {
        persistentSession = await ChatSessionModel.findOne({
          where: {
            userId,
            externalSessionId: chatId
          }
        });

        if (persistentSession) {
          await chatPersistenceService.storeMessage(
            persistentSession.id,
            'user',
            message,
            undefined, // No external ID yet
            new Date(),
            { messageType }
          );
          logger.debug('Stored user message in persistence');
        }
      }

      // Send to external service (contextSlug is the 8th positional arg) — without it the message
      // would be routed at the raw channelId namespace while the session lives at the folder slug.
      const contextSlug = await this.resolveContextSlug(channelId);

      const response = await chatService.sendChatMessage(
        chatId,
        message,
        channelId,
        authToken,
        messageType,
        userId,
        userName,
        contextSlug
      );

      logger.info(`Sent message to external chat service for session ${chatId}`);

      return response;
    } catch (error) {
      logger.error('Error sending chat message:', error);
      throw error;
    }
  }

  /**
   * Get chat sessions for a channel with persistence
   */
  async getChatSessionsByChannel(
    channelId: string, 
    authToken: string, 
    skip: number = 0, 
    count: number = -1,
    userId?: string,
    userName?: string
  ): Promise<ChatSession[]> {
    logger.debug(`Getting chat sessions for channel ${channelId}`);

    try {
      // If we have a user ID, get from persistence first
      if (userId) {
        const persistentSessions = await chatPersistenceService.getSessionsForChannel(userId, channelId);
        
        if (persistentSessions.length > 0) {
          logger.debug(`Found ${persistentSessions.length} persistent sessions for channel ${channelId}`);
          
          // Convert to chat service format
          return persistentSessions.map(session => 
            chatPersistenceService.toChatServiceSession(session)
          );
        }
      }

      // Fallback to external service (contextSlug is the 7th positional arg — without it this
      // would list sessions from the raw-channelId namespace rather than the folder-slug one)
      const contextSlug = await this.resolveContextSlug(channelId);

      return await chatService.getChatSessionsByChannel(
        channelId,
        authToken,
        skip,
        count,
        userId,
        userName,
        contextSlug
      );
    } catch (error) {
      logger.error('Error getting chat sessions by channel:', error);
      throw error;
    }
  }

  /**
   * Store an assistant message (typically called from SignalR handlers)
   */
  async storeAssistantMessage(
    chatId: string,
    content: string,
    externalMessageId?: string,
    userId?: string,
    metadata?: any
  ): Promise<void> {
    if (!userId) {
      logger.debug('No user ID provided, skipping message persistence');
      return;
    }

    try {
      const persistentSession = await ChatSessionModel.findOne({
        where: {
          userId,
          externalSessionId: chatId
        }
      });

      if (persistentSession) {
        await chatPersistenceService.storeMessage(
          persistentSession.id,
          'assistant',
          content,
          externalMessageId,
          new Date(),
          metadata
        );
        logger.debug(`Stored assistant message in persistence for session ${persistentSession.id}`);
      } else {
        logger.warn(`No persistent session found for external session ${chatId} and user ${userId}`);
      }
    } catch (error) {
      logger.error('Error storing assistant message:', error);
      // Don't throw - this shouldn't break the chat flow
    }
  }

  /**
   * Background sync of messages from external service
   */
  private async syncMessagesInBackground(
    persistentSession: ChatSessionModel,
    authToken: string,
    userId?: string,
    userName?: string
  ): Promise<void> {
    try {
      if (!persistentSession.externalSessionId) {
        logger.debug('No external session ID, skipping background sync');
        return;
      }

      // Get latest messages from external service
      const externalMessages = await chatService.getChatMessages(
        persistentSession.externalSessionId,
        authToken,
        0,
        -1,
        userId,
        userName
      );

      if (externalMessages.length > 0) {
        const convertedMessages = chatPersistenceService.fromChatServiceMessages(externalMessages);
        const syncedCount = await chatPersistenceService.syncMessages(
          persistentSession.id,
          convertedMessages
        );

        if (syncedCount > 0) {
          logger.info(`Background sync: stored ${syncedCount} new messages for session ${persistentSession.id}`);
        }
      }
    } catch (error) {
      logger.error('Error in background message sync:', error);
      // Don't throw - this is background operation
    }
  }
}

// Export a singleton instance
export const persistentChatService = new PersistentChatService();