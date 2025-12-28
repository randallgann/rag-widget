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
   * Execute a query against the widget's knowledge base
   */
  async executeQuery(options: QueryOptions): Promise<QueryResult> {
    const { widget, channel, question, context, sessionId, streaming, onChunk } = options;

    try {
      // Get collection name for this channel
      const collectionName = await this.getCollectionName(channel);

      // Get the context ID (folder slug or channel ID)
      let contextId = channel.id;
      if (channel.folderId) {
        const folder = await Folder.findByPk(channel.folderId);
        if (folder && folder.slug) {
          contextId = folder.slug;
        }
      }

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

      // For now, use the chat completion endpoint
      // This will be replaced with proper RAG pipeline integration
      const url = `${this.apiBaseUrl}/api/chat/messages`;

      const payload = {
        contextId,
        message: question,
        variables: [
          { key: 'systemPrompt', value: systemPrompt }
        ]
      };

      logger.debug(`Sending widget query to ${url}`, { contextId, question: question.substring(0, 50) });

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

        return {
          answer: data.message || data.content || '',
          sources: data.sources || [],
          usage: {
            promptTokens: data.usage?.promptTokens || 0,
            completionTokens: data.usage?.completionTokens || 0
          }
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

    const sessionId = crypto.randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + SESSION_TIMEOUT);

    const session: WidgetSession = {
      id: sessionId,
      widgetId: widget.id,
      apiKeyId,
      expiresAt,
      createdAt: now
    };

    // Store session (in production, use Redis with TTL)
    sessionStore.set(sessionId, session);

    // Clean up expired sessions periodically
    this.cleanupExpiredSessions();

    logger.debug(`Created widget session ${sessionId} for widget ${widget.id}`);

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
