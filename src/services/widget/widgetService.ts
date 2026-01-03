import { logger } from '../../config/logger';
import { config } from '../../config/environment';
import Widget from '../../db/models/Widget';
import Channel from '../../db/models/Channel';
import Folder from '../../db/models/Folder';
import { tokenService } from '../auth/tokenService';
import crypto from 'crypto';

interface QueryOptions {
  widget: Widget;
  channel: Channel;
  question: string;
  context?: string[];
  sessionId?: string;
  streaming?: boolean;
  onChunk?: (chunk: string) => void;
}

interface QueryResult {
  answer: string;
  sources: Array<{
    documentId: string;
    title: string;
    relevanceScore: number;
    snippet?: string;
  }>;
  usage?: {
    promptTokens: number;
    completionTokens: number;
  };
}

interface WidgetSession {
  id: string;
  widgetId: string;
  apiKeyId: string;
  chatId: string;          // Chat-copilot session ID
  contextId: string;       // Resolved context ID (folder slug or channel ID)
  expiresAt: Date;
  createdAt: Date;
}

interface CreateSessionOptions {
  widget: Widget;
  channel: Channel;
  apiKeyId: string;
}

// In-memory session store (in production, use Redis)
const sessionStore = new Map<string, WidgetSession>();

// Session timeout in milliseconds (1 hour)
const SESSION_TIMEOUT = 60 * 60 * 1000;

class WidgetService {
  private readonly apiBaseUrl: string;

  constructor() {
    this.apiBaseUrl = config.kernelApi?.baseUrl || 'http://localhost:3080';
    logger.info(`WidgetService initialized with API base URL: ${this.apiBaseUrl}`);
  }

  /**
   * Get the Qdrant collection name for a channel
   */
  private async getCollectionName(channel: Channel): Promise<string> {
    let contextId = channel.id;

    if (channel.folderId) {
      const folder = await Folder.findByPk(channel.folderId);
      if (folder && folder.slug) {
        contextId = folder.slug;
        logger.debug(`Using folder slug "${folder.slug}" for channel ${channel.id} collection name`);
      }
    }

    return `cc-${channel.userId}-${contextId}-default`;
  }

  /**
   * Get the context ID for a channel (folder slug or channel ID)
   */
  private async getContextId(channel: Channel): Promise<string> {
    if (channel.folderId) {
      const folder = await Folder.findByPk(channel.folderId);
      if (folder && folder.slug) {
        logger.debug(`Using folder slug "${folder.slug}" as contextId for channel ${channel.id}`);
        return folder.slug;
      }
    }
    return channel.id;
  }

  /**
   * Get authentication token for chat-copilot API
   */
  private async getAuthToken(): Promise<string> {
    try {
      const token = await tokenService.getToken();
      return token || '';
    } catch (error) {
      if (config.kernelApi?.authType?.toLowerCase() === 'none') {
        return '';
      }
      throw error;
    }
  }

  /**
   * Create a chat-copilot session for the widget
   */
  private async createChatCopilotSession(
    channel: Channel,
    widget: Widget
  ): Promise<{ chatId: string; contextId: string }> {
    // 1. Resolve contextId from folder slug
    const contextId = await this.getContextId(channel);

    // 2. Get auth token
    const token = await this.getAuthToken();

    // 3. Build headers
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'X-User-Id': channel.userId,
      'X-User-Name': 'Widget User'
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    // 4. Create chat session
    const url = `${this.apiBaseUrl}/chats`;
    const payload = {
      title: `Widget Chat - ${channel.name || widget.name}`,
      contextId
    };

    logger.debug(`Creating chat-copilot session at ${url}`, { contextId, channelId: channel.id });

    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      const errorText = await response.text();
      logger.error(`Failed to create chat-copilot session: ${response.status}`, { errorText });
      throw new Error(`Failed to create chat session: ${response.status} - ${errorText}`);
    }

    const data = await response.json();

    if (!data.chatSession?.id) {
      logger.error('Invalid chat session response format:', data);
      throw new Error('Invalid chat session response format');
    }

    logger.debug(`Created chat-copilot session ${data.chatSession.id} for channel ${channel.id}`);

    return {
      chatId: data.chatSession.id,
      contextId
    };
  }

  /**
   * Execute a query against the widget's knowledge base
   * Requires a valid session with chatId
   */
  async executeQuery(options: QueryOptions): Promise<QueryResult> {
    const { widget, channel, question, sessionId, streaming, onChunk } = options;

    // Session is required for queries
    if (!sessionId) {
      throw new Error('Valid session required for query. Create a session first via POST /sessions');
    }

    // Get session to retrieve chatId and contextId
    const session = sessionStore.get(sessionId);
    if (!session) {
      throw new Error('Session not found or expired');
    }

    const { chatId, contextId } = session;

    try {
      // Build the system prompt
      const systemPrompt = widget.config?.systemPrompt ||
        `You are a helpful assistant answering questions about ${channel.name || 'this content'}. ` +
        'Answer based on the provided context. If the answer is not in the context, say so.';

      // Get auth token
      const token = await this.getAuthToken();

      // Build headers
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'Accept': streaming ? 'text/event-stream' : 'application/json',
        'X-User-Id': channel.userId,
        'X-User-Name': 'Widget User'
      };

      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }

      // Use correct endpoint with chatId
      const url = `${this.apiBaseUrl}/chats/${chatId}/messages`;

      // Correct payload format with messageType variable
      const payload = {
        input: question,
        contextId,
        variables: [
          { key: 'messageType', value: 'Message' },
          { key: 'systemPrompt', value: systemPrompt }
        ]
      };

      logger.debug(`Sending widget query to ${url}`, { chatId, contextId, question: question.substring(0, 50) });

      if (streaming && onChunk) {
        // Handle streaming response
        const response = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload)
        });

        if (!response.ok) {
          const errorText = await response.text();
          throw new Error(`Chat API error: ${response.status} - ${errorText}`);
        }

        // Check if response is actually SSE or JSON
        const contentType = response.headers.get('content-type') || '';
        const isSSE = contentType.includes('text/event-stream');

        if (!isSSE) {
          // Chat-copilot returned JSON instead of SSE, handle as non-streaming
          const data = await response.json();

          // Log response structure for debugging
          logger.debug('Chat-copilot response structure:', JSON.stringify(data, null, 2).substring(0, 500));

          // Chat-copilot returns response in variables array with key='input'
          // Format: { value: "...", variables: [{ key: "input", value: "actual answer" }, ...] }
          let answer = '';
          if (data.variables && Array.isArray(data.variables)) {
            const inputVar = data.variables.find((v: { key: string; value: string }) => v.key === 'input');
            if (inputVar) {
              answer = inputVar.value;
            }
          }
          // Fallback to other possible fields
          if (!answer) {
            answer = data.chatMessage?.content || data.content || data.message || '';
          }

          // Send the full answer as a single chunk
          if (answer) {
            onChunk(answer);
          }

          // Extract token usage from variables if available
          let tokenUsage = { promptTokens: 0, completionTokens: 0 };
          if (data.variables && Array.isArray(data.variables)) {
            const tokenVar = data.variables.find((v: { key: string; value: string }) => v.key === 'tokenUsage');
            if (tokenVar) {
              try {
                const parsed = JSON.parse(tokenVar.value);
                tokenUsage = {
                  promptTokens: parsed.metaPromptTemplate || 0,
                  completionTokens: parsed.responseCompletion || 0
                };
              } catch (_e) {
                // Ignore parse errors
              }
            }
          }

          return {
            answer,
            sources: data.sources || [],
            usage: tokenUsage
          };
        }

        // Handle actual SSE streaming
        const reader = response.body?.getReader();
        const decoder = new TextDecoder();
        let fullAnswer = '';
        let usage = { promptTokens: 0, completionTokens: 0 };

        if (reader) {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            const chunk = decoder.decode(value, { stream: true });
            const lines = chunk.split('\n');

            for (const line of lines) {
              if (line.startsWith('data: ')) {
                try {
                  const data = JSON.parse(line.slice(6));
                  if (data.content) {
                    fullAnswer += data.content;
                    onChunk(data.content);
                  }
                  if (data.usage) {
                    usage = data.usage;
                  }
                } catch (_e) {
                  // Ignore parse errors for SSE
                }
              }
            }
          }
        }

        return {
          answer: fullAnswer,
          sources: [], // Sources would come from RAG pipeline
          usage
        };
      } else {
        // Non-streaming response
        const response = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload)
        });

        if (!response.ok) {
          const errorText = await response.text();
          throw new Error(`Chat API error: ${response.status} - ${errorText}`);
        }

        const data = await response.json();

        // Chat-copilot returns response in variables array with key='input'
        let answer = '';
        if (data.variables && Array.isArray(data.variables)) {
          const inputVar = data.variables.find((v: { key: string; value: string }) => v.key === 'input');
          if (inputVar) {
            answer = inputVar.value;
          }
        }
        // Fallback to other possible fields
        if (!answer) {
          answer = data.chatMessage?.content || data.content || data.message || '';
        }

        // Extract token usage from variables if available
        let tokenUsage = { promptTokens: 0, completionTokens: 0 };
        if (data.variables && Array.isArray(data.variables)) {
          const tokenVar = data.variables.find((v: { key: string; value: string }) => v.key === 'tokenUsage');
          if (tokenVar) {
            try {
              const parsed = JSON.parse(tokenVar.value);
              tokenUsage = {
                promptTokens: parsed.metaPromptTemplate || 0,
                completionTokens: parsed.responseCompletion || 0
              };
            } catch (_e) {
              // Ignore parse errors
            }
          }
        }

        return {
          answer,
          sources: data.sources || [],
          usage: tokenUsage
        };
      }
    } catch (error) {
      logger.error('Error executing widget query:', error);
      throw error;
    }
  }

  /**
   * Create a new chat session for the widget
   */
  async createSession(options: CreateSessionOptions): Promise<WidgetSession> {
    const { widget, channel, apiKeyId } = options;

    // Create chat-copilot session FIRST
    const { chatId, contextId } = await this.createChatCopilotSession(channel, widget);

    const sessionId = crypto.randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + SESSION_TIMEOUT);

    const session: WidgetSession = {
      id: sessionId,
      widgetId: widget.id,
      apiKeyId,
      chatId,        // Store chat-copilot session ID
      contextId,     // Store resolved context ID
      expiresAt,
      createdAt: now
    };

    // Store session (in production, use Redis with TTL)
    sessionStore.set(sessionId, session);

    // Clean up expired sessions periodically
    this.cleanupExpiredSessions();

    logger.debug(`Created widget session ${sessionId} with chat-copilot session ${chatId}`);

    return session;
  }

  /**
   * Validate that a session exists and is not expired
   */
  async validateSession(sessionId: string, widgetId: string): Promise<boolean> {
    const session = sessionStore.get(sessionId);

    if (!session) {
      return false;
    }

    if (session.widgetId !== widgetId) {
      return false;
    }

    if (new Date() > session.expiresAt) {
      sessionStore.delete(sessionId);
      return false;
    }

    return true;
  }

  /**
   * Clean up expired sessions
   */
  private cleanupExpiredSessions(): void {
    const now = new Date();
    for (const [sessionId, session] of sessionStore.entries()) {
      if (now > session.expiresAt) {
        sessionStore.delete(sessionId);
        logger.debug(`Cleaned up expired session ${sessionId}`);
      }
    }
  }
}

export const widgetService = new WidgetService();
