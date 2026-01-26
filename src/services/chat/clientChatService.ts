import { chatService } from './chatService';
import { ChatSession, ChatMessage } from './types';
import { createLogger } from '../../utils/logger';

const logger = createLogger('CLIENT CHAT');

/**
 * Client-side chat service that uses the API endpoints for persistence
 * This service maintains chat history across service restarts
 */
class ClientChatService {
  
  /**
   * Set the API URL for chat service
   */
  setApiUrl(apiUrl: string): void {
    chatService.setApiUrl(apiUrl);
  }

  /**
   * Get or create a chat session with persistence
   * @param channelId The ID of the channel
   * @param authToken Authentication token
   * @param userId The user ID
   * @param userName The user name
   * @param authenticatedFetch Function to make authenticated API calls
   * @param contextSlug Optional slug to use as contextId (for Qdrant collection naming)
   * @param contextName Optional human-readable name for the context
   */
  async getOrCreateChatSession(
    channelId: string,
    authToken: string,
    userId?: string,
    userName?: string,
    authenticatedFetch?: (url: string, options?: RequestInit) => Promise<Response>,
    contextSlug?: string,
    contextName?: string
  ): Promise<ChatSession> {
    logger.debug(`Getting or creating chat session for channel: ${channelId}, contextSlug: ${contextSlug}, contextName: ${contextName}, user: ${userId}`);
    
    if (!userId) {
      throw new Error('User ID is required for persistent chat sessions');
    }

    if (!authenticatedFetch) {
      // Fallback to original chat service
      return await chatService.getOrCreateChatSession(channelId, authToken, userId, userName, contextSlug, contextName);
    }

    try {
      // Try to get an existing session from our API
      const sessionResponse = await authenticatedFetch(`/api/chat/sessions/channel/${channelId}/active`);
      
      if (sessionResponse.ok) {
        const sessionData = await sessionResponse.json();
        const persistentSession = sessionData.data.chatSession;
        
        logger.debug(`Got persistent session ${persistentSession.id} with external ID: ${persistentSession.externalSessionId}`);

        // If we have an external session ID, try to get it from chat-copilot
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
              // Return external session with persistent ID added for billing
              return {
                ...externalSession,
                persistentSessionId: persistentSession.id
              };
            } else {
              logger.warn(`External session ${persistentSession.externalSessionId} not found, creating new one`);
            }
          } catch (error) {
            logger.warn('Failed to find external session, creating new one:', error);
          }
        }

        // Create a new session in chat-copilot
        const externalSession = await chatService.createChatSession(
          channelId,
          authToken,
          userId,
          userName,
          contextSlug,
          contextName
        );

        // Update our persistent session with the external ID
        await authenticatedFetch(`/api/chat/sessions/${persistentSession.id}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            externalSessionId: externalSession.id
          })
        });

        logger.info(`Created external session ${externalSession.id} and linked to persistent session ${persistentSession.id}`);

        // Return external session with persistent ID added for billing
        return {
          ...externalSession,
          persistentSessionId: persistentSession.id
        };
      } else {
        // Fallback to original chat service if API fails
        logger.warn('Failed to get session from API, falling back to original service');
        return await chatService.getOrCreateChatSession(channelId, authToken, userId, userName, contextSlug, contextName);
      }
    } catch (error) {
      logger.error('Error in getOrCreateChatSession:', error);
      // Fallback to original chat service
      return await chatService.getOrCreateChatSession(channelId, authToken, userId, userName, contextSlug, contextName);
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
    userName?: string,
    authenticatedFetch?: (url: string, options?: RequestInit) => Promise<Response>,
    channelId?: string
  ): Promise<ChatMessage[]> {
    logger.debug(`Getting messages for chat ${chatId}`);

    try {
      // If we have authenticated fetch and user ID, try to get from our API first
      if (authenticatedFetch && userId && channelId) {
        try {
          // Get the session to find the persistent session ID
          const sessionResponse = await authenticatedFetch(`/api/chat/sessions/channel/${channelId}`);
          
          if (sessionResponse.ok) {
            const sessionData = await sessionResponse.json();
            const sessions = sessionData.data.chatSessions;
            
            // Find the session with matching external ID
            const persistentSession = sessions.find((s: any) => s.externalSessionId === chatId);
            
            if (persistentSession) {
              const messagesResponse = await authenticatedFetch(
                `/api/chat/sessions/${persistentSession.id}/messages?limit=${count > 0 ? count : 50}&offset=${skip}`
              );
              
              if (messagesResponse.ok) {
                const messagesData = await messagesResponse.json();
                const persistentMessages = messagesData.data.messages;
                
                if (persistentMessages.length > 0) {
                  logger.debug(`Retrieved ${persistentMessages.length} messages from persistence`);
                  
                  // Convert to chat service format
                  return persistentMessages.map((msg: any) => ({
                    id: msg.externalMessageId || msg.id,
                    chatId: persistentSession.externalSessionId || persistentSession.id,
                    role: msg.authorRole === 'user' ? 'user' : (msg.authorRole === 'assistant' ? 'bot' : 'system'),
                    content: msg.content,
                    createdOn: msg.timestamp,
                    timestamp: msg.timestamp
                  }));
                }
              }
            }
          }
        } catch (error) {
          logger.warn('Failed to get messages from persistence, falling back to external service:', error);
        }
      }

      // Fallback to external service
      return await chatService.getChatMessages(chatId, authToken, skip, count, userId, userName);
    } catch (error) {
      logger.error('Error getting chat messages:', error);
      throw error;
    }
  }

  /**
   * Send a chat message with persistence
   * @param chatId The chat session ID
   * @param message The message content
   * @param channelId The channel ID
   * @param authToken Authentication token
   * @param messageType The type of message
   * @param userId The user ID
   * @param userName The user name
   * @param authenticatedFetch Function to make authenticated API calls
   * @param contextSlug Optional slug to use as contextId (for Qdrant collection naming)
   */
  async sendChatMessage(
    chatId: string,
    message: string,
    channelId: string,
    authToken: string,
    messageType: string = "message",
    userId?: string,
    userName?: string,
    authenticatedFetch?: (url: string, options?: RequestInit) => Promise<Response>,
    contextSlug?: string
  ): Promise<any> {
    logger.debug(`Sending message to chat ${chatId} (contextSlug: ${contextSlug})`);

    // Helper to check if a string is a valid UUID
    const isValidUUID = (str: string): boolean => {
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      return uuidRegex.test(str);
    };

    try {
      // Store user message in persistence if available
      // Only attempt channel-based persistence if channelId is a valid UUID
      // (Widgets pass slugs instead of UUIDs and handle persistence separately)
      if (authenticatedFetch && userId && isValidUUID(channelId)) {
        try {
          // Find the persistent session
          const sessionResponse = await authenticatedFetch(`/api/chat/sessions/channel/${channelId}`);
          
          if (sessionResponse.ok) {
            const sessionData = await sessionResponse.json();
            const sessions = sessionData.data.chatSessions;
            const persistentSession = sessions.find((s: any) => s.externalSessionId === chatId);
            
            if (persistentSession) {
              // Store the user message
              await authenticatedFetch('/api/chat/messages', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                  chatSessionId: persistentSession.id,
                  authorRole: 'user',
                  content: message,
                  metadata: { messageType }
                })
              });
              logger.debug('Stored user message in persistence');
            }
          }
        } catch (error) {
          logger.warn('Failed to store user message in persistence:', error);
        }
      }

      // Send to external service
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
   * @param channelId The channel ID
   * @param authToken Authentication token
   * @param skip Number of sessions to skip
   * @param count Number of sessions to return
   * @param userId The user ID
   * @param userName The user name
   * @param authenticatedFetch Function to make authenticated API calls
   * @param contextSlug Optional slug to use as contextId (for filtering sessions)
   */
  async getChatSessionsByChannel(
    channelId: string,
    authToken: string,
    skip: number = 0,
    count: number = -1,
    userId?: string,
    userName?: string,
    authenticatedFetch?: (url: string, options?: RequestInit) => Promise<Response>,
    contextSlug?: string
  ): Promise<ChatSession[]> {
    logger.debug(`Getting chat sessions for channel ${channelId} (contextSlug: ${contextSlug})`);

    try {
      // If we have authenticated fetch and user ID, try to get from our API first
      if (authenticatedFetch && userId) {
        try {
          const response = await authenticatedFetch(`/api/chat/sessions/channel/${channelId}`);
          
          if (response.ok) {
            const data = await response.json();
            const persistentSessions = data.data.chatSessions;
            
            if (persistentSessions.length > 0) {
              logger.debug(`Found ${persistentSessions.length} persistent sessions for channel ${channelId}`);
              
              // Convert to chat service format
              return persistentSessions.map((session: any) => ({
                id: session.externalSessionId || session.id,
                title: session.title,
                createdOn: session.createdAt,
                systemDescription: session.systemDescription,
                memoryBalance: session.memoryBalance,
                enabledPlugins: session.enabledPlugins,
                contextId: session.contextId
              }));
            }
          }
        } catch (error) {
          logger.warn('Failed to get sessions from persistence, falling back to external service:', error);
        }
      }

      // Fallback to external service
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
    metadata?: any,
    authenticatedFetch?: (url: string, options?: RequestInit) => Promise<Response>,
    channelId?: string
  ): Promise<void> {
    logger.debug('storeAssistantMessage called with:', { 
      chatId, 
      hasUserId: !!userId, 
      hasAuthenticatedFetch: !!authenticatedFetch, 
      hasChannelId: !!channelId,
      contentLength: content?.length 
    });

    // Helper to check if a string is a valid UUID
    const isValidUUID = (str: string): boolean => {
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      return uuidRegex.test(str);
    };

    if (!userId || !authenticatedFetch || !channelId) {
      logger.warn('Missing required parameters for assistant message persistence:', {
        hasUserId: !!userId,
        hasAuthenticatedFetch: !!authenticatedFetch,
        hasChannelId: !!channelId
      });
      return;
    }

    // Skip channel-based persistence if channelId is not a valid UUID
    // (Widgets pass slugs instead of UUIDs and handle persistence separately)
    if (!isValidUUID(channelId)) {
      logger.debug(`Skipping channel persistence for non-UUID channelId: ${channelId}`);
      return;
    }

    try {
      // Find the persistent session
      logger.debug(`Looking up sessions for channel: ${channelId}`);
      const sessionResponse = await authenticatedFetch(`/api/chat/sessions/channel/${channelId}`);
      
      if (!sessionResponse.ok) {
        const errorText = await sessionResponse.text();
        logger.warn(`Failed to find session for storing assistant message. Status: ${sessionResponse.status}, Error: ${errorText}`);
        return;
      }

      const sessionData = await sessionResponse.json();
      logger.debug('Session lookup response:', sessionData);
      
      const sessions = sessionData.data.chatSessions;
      logger.debug(`Found ${sessions.length} sessions for channel ${channelId}`);
      
      const persistentSession = sessions.find((s: any) => s.externalSessionId === chatId);
      logger.debug(`Looking for session with externalSessionId: ${chatId}`, {
        found: !!persistentSession,
        sessionIds: sessions.map((s: any) => ({ id: s.id, externalSessionId: s.externalSessionId }))
      });

      if (persistentSession) {
        const messageData = {
          chatSessionId: persistentSession.id,
          authorRole: 'assistant',
          content,
          externalMessageId,
          metadata: metadata || {}
        };
        
        logger.debug('Attempting to save assistant message with data:', messageData);
        
        const response = await authenticatedFetch('/api/chat/messages', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(messageData)
        });
        
        if (!response.ok) {
          const errorText = await response.text();
          logger.error(`Failed to save assistant message. Status: ${response.status}, Error: ${errorText}`);
          throw new Error(`Failed to save assistant message: ${response.status} - ${errorText}`);
        }
        
        const result = await response.json();
        logger.debug(`Successfully stored assistant message in persistence for session ${persistentSession.id}`, result);
      } else {
        logger.warn(`No persistent session found for external session ${chatId}. Sessions found:`, sessions);
      }
    } catch (error) {
      logger.error('Error storing assistant message:', error);
      // Don't throw - this shouldn't break the chat flow
    }
  }
}

// Export a singleton instance
export const clientChatService = new ClientChatService();