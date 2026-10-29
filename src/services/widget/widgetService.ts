import { logger } from '../../config/logger';
import { config } from '../../config/environment';
import Widget from '../../db/models/Widget';
import Channel from '../../db/models/Channel';
import ContentSource from '../../db/models/ContentSource';
import ChatSession, { SessionOrigin } from '../../db/models/ChatSession';
import User from '../../db/models/User';
import { tokenService } from '../auth/tokenService';
import { kernelService } from '../kernel/kernelService';
import {
  resolveForChannel,
  resolveForWidget,
  collectionName,
  collectionNameForWidget,
  ensureKnowledgeContext,
} from '../context/knowledgeContextResolver';
import sequelize from '../../config/db';
import crypto from 'crypto';

/**
 * DTO for creating a widget-centric widget (without channel dependency)
 */
export interface CreateWidgetCentricDto {
  name: string;
  description?: string;
  config?: {
    greeting?: string;
    systemPrompt?: string;
    placeholder?: string;
    theme?: 'light' | 'dark' | 'auto';
  };
  branding?: {
    primaryColor?: string;
    logo?: string;
    position?: 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
  };
  showPoweredBy?: boolean;
}

interface QueryOptions {
  widget?: Widget; // Optional for channel-scoped programmatic (/v1) queries
  channel?: Channel; // Optional for widget-centric widgets
  question: string;
  context?: string[];
  sessionId?: string;
  streaming?: boolean;
  onChunk?: (chunk: string) => void;
  /** Restrict retrieval to these content_id tags (TC3 search); sent to chat-copilot only when non-empty. */
  contentIds?: string[];
}

/**
 * Where a cited passage came from, when the persisted citation says so (issue #13). chat-copilot
 * writes these from the import's partition tags (P2); until then they are absent and the /v1
 * mapper reads the same facts from the link and the snippet's import header.
 */
interface CitationLocatorFields {
  /** Kernel Memory document id, e.g. content_<ref>_<NNN>. */
  memoryDocumentId?: string;
  contentId?: string;
  contentTitle?: string;
  contentUrl?: string;
  startSeconds?: number;
  endSeconds?: number;
}

interface QueryResult {
  answer: string;
  sources: Array<{
    /** link, else sourceName (what the widget controllers have always passed through). */
    documentId: string;
    title: string;
    relevanceScore: number;
    snippet?: string;
    /** The raw Kernel Memory link, `<index>/<documentId>/<fileId>`, when persisted. */
    link?: string;
  } & CitationLocatorFields>;
  usage?: {
    promptTokens: number;
    completionTokens: number;
  };
}

/** A citation as chat-copilot persists it on the assistant message (camelCase JSON). */
interface PersistedCitation extends CitationLocatorFields {
  link: string;
  sourceName: string;
  snippet?: string;
  relevanceScore: number;
  sourceContentType?: string;
}

interface WidgetSession {
  id: string;
  widgetId: string;
  apiKeyId: string;
  chatId: string;          // Chat-copilot session ID
  contextId: string;       // Resolved context ID (folder slug or channel ID)
  expiresAt: Date;
  createdAt: Date;
  sessionOrigin?: SessionOrigin;
  embedUrl?: string;
}

interface CreateSessionOptions {
  widget: Widget;
  channel?: Channel; // Optional for widget-centric widgets
  apiKeyId: string;
  sessionOrigin?: SessionOrigin;
  embedUrl?: string;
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
   * Get the context ID for a channel (folder slug or channel ID).
   * Delegates to the knowledge-context resolver — the single owner of the rules (D-03).
   */
  private async getContextId(channel: Channel): Promise<string> {
    return (await resolveForChannel(channel)).contextId;
  }

  /**
   * Public accessor for a channel's resolved chat-copilot contextId — the SAME
   * value the /v1 (and widget) query path uses when creating a session. The
   * dashboard needs this to target the persona (UserKernelConfig) under the key
   * that answers are actually resolved against: (channel.userId, contextId).
   * Editing persona against any other contextId (e.g. a widget slug) silently
   * fails to apply, so this is the single source of truth for that key.
   */
  async resolveChannelContextId(channel: Channel): Promise<string> {
    return this.getContextId(channel);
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
    widget?: Widget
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
      title: `Widget Chat - ${channel.name || widget?.name || channel.id}`,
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
    const { widget, channel, question, sessionId, streaming, onChunk, contentIds } = options;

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
      const systemPrompt = widget?.config?.systemPrompt ||
        `You are a helpful assistant answering questions about ${widget?.name || channel?.name || 'this content'}. ` +
        'Answer based on the provided context. If the answer is not in the context, say so.';

      // Get auth token
      const token = await this.getAuthToken();

      // Build headers - use channel userId if available, otherwise widget userId
      const userId = channel?.userId || widget?.userId;
      if (!userId) {
        throw new Error('No user ID available for query');
      }
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'Accept': streaming ? 'text/event-stream' : 'application/json',
        'X-User-Id': userId,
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
          { key: 'systemPrompt', value: systemPrompt },
          // TC3: chat-copilot restricts its transcript search to these content ids (absent: today's search).
          ...(contentIds && contentIds.length > 0 ? [{ key: 'contentIds', value: JSON.stringify(contentIds) }] : [])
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
          // Fallback to other possible fields. Current chat-copilot
          // (ChatCopilotAgent) puts the answer in top-level `value`.
          if (!answer) {
            answer = data.value || data.chatMessage?.content || data.content || data.message || '';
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

          // Same fallback as the non-streaming path: ChatCopilotAgent omits
          // tokenUsage from the immediate response and records it only on the
          // persisted assistant message. Without this fetch, streamed turns
          // (e.g. /v1/chat) report zero usage and never debit the wallet.
          const filled = await this.fillFromPersistedMessage(chatId, headers, tokenUsage, data.sources || []);

          return {
            answer,
            sources: filled.sources,
            usage: filled.usage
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

        // The stream carries no sources; read citations (and usage, when the stream sent
        // none) off the persisted assistant message, as the other paths do.
        const filled = await this.fillFromPersistedMessage(chatId, headers, usage, []);

        return {
          answer: fullAnswer,
          sources: filled.sources,
          usage: filled.usage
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
        // Fallback to other possible fields. Current chat-copilot
        // (ChatCopilotAgent) puts the answer in top-level `value` and only
        // echoes the request variables back.
        if (!answer) {
          answer = data.value || data.chatMessage?.content || data.content || data.message || '';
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

        // Current chat-copilot omits tokenUsage from the immediate response
        // but records it on the persisted assistant message — fetch it so
        // metering isn't silently zero
        const filled = await this.fillFromPersistedMessage(chatId, headers, tokenUsage, data.sources || []);

        return {
          answer,
          sources: filled.sources,
          usage: filled.usage
        };
      }
    } catch (error) {
      logger.error('Error executing widget query:', error);
      throw error;
    }
  }

  /**
   * Fill what the immediate chat-copilot response left out from the persisted assistant
   * message: usage when both numbers are zero, and sources from its citations when the
   * response carried none (T2-P4). One GET, only when something is missing.
   */
  private async fillFromPersistedMessage(
    chatId: string,
    headers: Record<string, string>,
    usage: { promptTokens: number; completionTokens: number },
    sources: QueryResult['sources']
  ): Promise<{ usage: { promptTokens: number; completionTokens: number }; sources: QueryResult['sources'] }> {
    const needUsage = usage.promptTokens === 0 && usage.completionTokens === 0;
    const needSources = !Array.isArray(sources) || sources.length === 0;
    if (!needUsage && !needSources) {
      return { usage, sources };
    }
    const persisted = await this.fetchLatestAssistantMessage(chatId, headers);
    let filledUsage = usage;
    if (needUsage) {
      filledUsage = persisted.usage;
      if (filledUsage.promptTokens === 0 && filledUsage.completionTokens === 0) {
        logger.debug(`Zero token usage for chat ${chatId}; persisted tokenUsage keys: ${persisted.tokenUsageKeys ?? 'absent'}`);
      }
    }
    let filledSources = Array.isArray(sources) ? sources : [];
    if (needSources && persisted.citations.length > 0) {
      filledSources = persisted.citations.map(citation => ({
        documentId: citation.link || citation.sourceName,
        title: citation.sourceName,
        relevanceScore: citation.relevanceScore,
        snippet: citation.snippet,
        ...(citation.link && { link: citation.link }),
        ...(citation.memoryDocumentId && { memoryDocumentId: citation.memoryDocumentId }),
        ...(citation.contentId && { contentId: citation.contentId }),
        ...(citation.contentTitle && { contentTitle: citation.contentTitle }),
        ...(citation.contentUrl && { contentUrl: citation.contentUrl }),
        ...(citation.startSeconds !== undefined && { startSeconds: citation.startSeconds }),
        ...(citation.endSeconds !== undefined && { endSeconds: citation.endSeconds })
      }));
    }
    return { usage: filledUsage, sources: filledSources };
  }

  /**
   * The most recent persisted assistant message (authorRole 1; messages come newest
   * first): its token usage ({ metaPromptTemplate, responseCompletion }) and citations
   * ({ link, sourceContentType, sourceName, snippet, relevanceScore }, plus, once chat-copilot
   * writes them, documentId, contentId, contentTitle, contentUrl, startSeconds, endSeconds).
   * Chat-copilot's immediate response carries neither. Best-effort: empty on any failure.
   */
  private async fetchLatestAssistantMessage(
    chatId: string,
    headers: Record<string, string>
  ): Promise<{ usage: { promptTokens: number; completionTokens: number }; citations: PersistedCitation[]; tokenUsageKeys?: string }> {
    const empty = { usage: { promptTokens: 0, completionTokens: 0 }, citations: [] as PersistedCitation[] };
    try {
      const response = await fetch(`${this.apiBaseUrl}/chats/${chatId}/messages?skip=0&count=3`, {
        headers: { ...headers, 'Accept': 'application/json' }
      });
      if (!response.ok) {
        return empty;
      }
      const messages = await response.json();
      if (!Array.isArray(messages)) {
        return empty;
      }
      const assistant = messages.find((m: { authorRole: unknown }) => String(m.authorRole) === '1');
      if (!assistant) {
        return empty;
      }
      const usage = typeof assistant.tokenUsage === 'string'
        ? JSON.parse(assistant.tokenUsage)
        : assistant.tokenUsage;
      const rawCitations = typeof assistant.citations === 'string'
        ? JSON.parse(assistant.citations)
        : assistant.citations;
      const citations: PersistedCitation[] = Array.isArray(rawCitations)
        ? rawCitations
          .filter((c: unknown): c is Record<string, unknown> => !!c && typeof c === 'object')
          .map((c: Record<string, unknown>) => ({
            link: typeof c.link === 'string' ? c.link : '',
            sourceName: typeof c.sourceName === 'string' ? c.sourceName : '',
            snippet: typeof c.snippet === 'string' ? c.snippet : undefined,
            relevanceScore: typeof c.relevanceScore === 'number' ? c.relevanceScore : 0,
            sourceContentType: typeof c.sourceContentType === 'string' ? c.sourceContentType : undefined,
            ...(typeof c.documentId === 'string' && c.documentId && { memoryDocumentId: c.documentId }),
            ...(typeof c.contentId === 'string' && c.contentId && { contentId: c.contentId }),
            ...(typeof c.contentTitle === 'string' && c.contentTitle && { contentTitle: c.contentTitle }),
            ...(typeof c.contentUrl === 'string' && c.contentUrl && { contentUrl: c.contentUrl }),
            ...(typeof c.startSeconds === 'number' && Number.isFinite(c.startSeconds) && { startSeconds: c.startSeconds }),
            ...(typeof c.endSeconds === 'number' && Number.isFinite(c.endSeconds) && { endSeconds: c.endSeconds })
          }))
          .filter((c: PersistedCitation) => c.link || c.sourceName)
        : [];
      return {
        usage: {
          promptTokens: usage?.metaPromptTemplate || 0,
          completionTokens: usage?.responseCompletion || 0
        },
        citations,
        tokenUsageKeys: usage && typeof usage === 'object' ? Object.keys(usage).join(',') || '(empty object)' : undefined
      };
    } catch (error: unknown) {
      logger.warn(`Failed to fetch the persisted assistant message for chat ${chatId}: ${error instanceof Error ? error.message : error}`);
      return empty;
    }
  }

  /**
   * Create a new chat session for the widget
   * Now persists to database instead of in-memory store
   */
  async createSession(options: CreateSessionOptions): Promise<WidgetSession> {
    const { widget, channel, apiKeyId, sessionOrigin = 'embed', embedUrl } = options;

    // For widget-centric widgets (no channel), use the widget-centric session method
    if (!channel) {
      return this.createWidgetCentricSession(widget, apiKeyId, sessionOrigin, embedUrl);
    }

    // Create chat-copilot session FIRST (legacy channel-based flow)
    const { chatId, contextId } = await this.createChatCopilotSession(channel, widget);

    const sessionId = crypto.randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + SESSION_TIMEOUT);

    // Persist session to database
    try {
      await ChatSession.create({
        id: sessionId,
        userId: channel.userId,
        widgetId: widget.id,
        channelId: channel.id,
        externalSessionId: chatId,
        title: `Widget Chat - ${widget.name}`,
        sessionOrigin,
        embedUrl,
        contextId,
        isActive: true
      });
      logger.debug(`Persisted widget session ${sessionId} to database`);
    } catch (error: any) {
      logger.warn(`Failed to persist session to database: ${error.message}, using in-memory fallback`);
    }

    const session: WidgetSession = {
      id: sessionId,
      widgetId: widget.id,
      apiKeyId,
      chatId,        // Store chat-copilot session ID
      contextId,     // Store resolved context ID
      expiresAt,
      createdAt: now,
      sessionOrigin,
      embedUrl
    };

    // Also store in memory for fast validation (cache layer)
    sessionStore.set(sessionId, session);

    // Clean up expired sessions periodically
    this.cleanupExpiredSessions();

    logger.debug(`Created widget session ${sessionId} with chat-copilot session ${chatId}`);

    return session;
  }

  /**
   * Create a chat session scoped to a channel only — no widget involved.
   * Used by the /v1 programmatic API: the retrieval pathway (chat-copilot
   * session + contextId resolution) is identical to the widget flow; only the
   * container differs. The session is persisted to chat_sessions so token
   * transactions can reference it for attribution.
   */
  async createChannelSession(channel: Channel, apiKeyId: string): Promise<WidgetSession> {
    const { chatId, contextId } = await this.createChatCopilotSession(channel);

    const sessionId = crypto.randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + SESSION_TIMEOUT);

    await ChatSession.create({
      id: sessionId,
      userId: channel.userId,
      widgetId: null,
      channelId: channel.id,
      externalSessionId: chatId,
      title: `API Query - ${channel.name || channel.id}`,
      sessionOrigin: 'api',
      contextId,
      isActive: true
    });

    const session: WidgetSession = {
      id: sessionId,
      // Sentinel ties the cached session to its channel so /v1 can verify
      // a reused session_id belongs to the queried channel
      widgetId: `v1:${channel.id}`,
      apiKeyId,
      chatId,
      contextId,
      expiresAt,
      createdAt: now,
      sessionOrigin: 'api'
    };

    sessionStore.set(sessionId, session);
    this.cleanupExpiredSessions();

    logger.debug(`Created /v1 channel session ${sessionId} for channel ${channel.id} (chat ${chatId})`);

    return session;
  }

  /**
   * Look up a session by id, falling back to the database when the in-memory
   * cache misses.
   *
   * The in-memory `sessionStore` is process-local and lost on any api-service
   * restart. For the /v1 programmatic surface that means resuming an older
   * `session_id` after a restart would silently miss the cache, create a fresh
   * chat-copilot session, and drop all model context — a coherent-looking but
   * contextless reply rather than a loud failure (ADR-0023). The write path
   * already persists the mapping in a `ChatSession` row (`externalSessionId`
   * = chat-copilot `chatId`), so this read path rehydrates from it.
   *
   * Only `sessionOrigin: 'api'` rows are eligible here — widget/embed sessions
   * resume through `validateSession`, which carries the real `widgetId`. For a
   * /v1 row the persisted `widgetId` is null, so the `v1:${channelId}` sentinel
   * the caller matches against is reconstructed from the row's `channelId`.
   */
  async getCachedSession(sessionId: string): Promise<WidgetSession | undefined> {
    const cached = sessionStore.get(sessionId);
    if (cached) {
      if (new Date() > cached.expiresAt) {
        sessionStore.delete(sessionId);
        return undefined;
      }
      return cached;
    }

    // Cache miss — rehydrate a durable /v1 session from Postgres.
    try {
      const dbSession = await ChatSession.findOne({
        where: {
          id: sessionId,
          sessionOrigin: 'api',
          isActive: true
        }
      });

      // No row, or a row with no chat-copilot mapping to resume against.
      if (!dbSession || !dbSession.externalSessionId) {
        return undefined;
      }

      const createdAt = new Date(dbSession.createdAt);
      if (Date.now() - createdAt.getTime() > SESSION_TIMEOUT) {
        await dbSession.update({ isActive: false });
        return undefined;
      }

      const session: WidgetSession = {
        id: sessionId,
        // Reconstruct the channel sentinel the /v1 query path verifies against;
        // /v1 rows persist widgetId as null.
        widgetId: `v1:${dbSession.channelId}`,
        apiKeyId: 'restored', // Not persisted; unused on the /v1 query path.
        chatId: dbSession.externalSessionId,
        contextId: dbSession.contextId || '',
        expiresAt: new Date(createdAt.getTime() + SESSION_TIMEOUT),
        createdAt,
        sessionOrigin: dbSession.sessionOrigin
      };

      // Re-warm the cache so subsequent turns in this process skip the DB.
      sessionStore.set(sessionId, session);
      return session;
    } catch (error) {
      logger.warn(`Failed to rehydrate /v1 session from database: ${error}`);
      return undefined;
    }
  }

  /**
   * Populate the session cache manually
   * Used by Test Chat to ensure sessions created through the dashboard are available for executeQuery
   */
  _populateSessionCache(sessionId: string, session: WidgetSession): void {
    sessionStore.set(sessionId, session);
    logger.debug(`Populated session cache for ${sessionId} (chatId: ${session.chatId})`);
  }

  /**
   * Validate that a session exists and is not expired
   * Checks in-memory cache first, then falls back to database
   */
  async validateSession(sessionId: string, widgetId: string): Promise<boolean> {
    // First check in-memory cache
    const session = sessionStore.get(sessionId);

    if (session) {
      if (session.widgetId !== widgetId) {
        return false;
      }

      if (new Date() > session.expiresAt) {
        sessionStore.delete(sessionId);
        // Also deactivate in database
        try {
          await ChatSession.update({ isActive: false }, { where: { id: sessionId } });
        } catch (_error) {
          // Ignore DB errors during cleanup
        }
        return false;
      }

      return true;
    }

    // Not in memory, check database
    try {
      const dbSession = await ChatSession.findOne({
        where: {
          id: sessionId,
          widgetId,
          isActive: true
        }
      });

      if (!dbSession) {
        return false;
      }

      // Session found in DB - check if created too long ago (1 hour timeout)
      const sessionAge = Date.now() - new Date(dbSession.createdAt).getTime();
      if (sessionAge > SESSION_TIMEOUT) {
        // Mark as inactive
        await dbSession.update({ isActive: false });
        return false;
      }

      // Restore to in-memory cache for faster subsequent lookups
      const expiresAt = new Date(new Date(dbSession.createdAt).getTime() + SESSION_TIMEOUT);
      sessionStore.set(sessionId, {
        id: sessionId,
        widgetId,
        apiKeyId: 'restored', // We don't store apiKeyId in DB, use placeholder
        chatId: dbSession.externalSessionId || '',
        contextId: dbSession.contextId || '',
        expiresAt,
        createdAt: new Date(dbSession.createdAt),
        sessionOrigin: dbSession.sessionOrigin,
        embedUrl: dbSession.embedUrl || undefined
      });

      return true;
    } catch (error) {
      logger.warn(`Failed to validate session in database: ${error}`);
      return false;
    }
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

  // ============================================================================
  // Widget-Centric Methods (Phase 4)
  // These methods support the new widget-centric architecture where widgets
  // own kernels and content sources directly, without requiring a channel.
  // ============================================================================

  /**
   * Generate a URL-safe slug from a name
   */
  private generateSlug(name: string): string {
    const base = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .substring(0, 50);
    return `${base}-${Date.now().toString(36)}`;
  }

  /**
   * Get context ID for a widget-centric widget.
   * Resolver-owned (D-03): a channel-bound widget yields its CHANNEL's contextId.
   */
  async getWidgetContextId(widget: Widget): Promise<string> {
    return (await resolveForWidget(widget)).contextId;
  }

  /**
   * Create a widget without channel dependency (widget-centric mode)
   * The widget owns its own kernel and content sources directly.
   */
  async createWidgetCentric(userId: string, dto: CreateWidgetCentricDto): Promise<Widget> {
    const slug = this.generateSlug(dto.name);
    // The widget row does not exist yet, so resolveForWidget cannot be used — build the ref
    // for a not-yet-persisted STANDALONE widget inline. Byte-identical to the previous
    // hand-built name (D-07: no rename).
    const resolvedCollectionName = collectionName(
      { userId, contextId: slug, source: 'widget-slug' as const },
      'default',
    );

    // KC-17: the widget row, its knowledge_contexts registry row and the FK commit together.
    //
    // 🔴 If `slug` collides with an existing context of this user, `ensureKnowledgeContext`
    // attaches to the EXISTING row — which may have `origin='channel'`. That is CORRECT: the same
    // `(userId, contextId)` pair names the same Qdrant collection, so it is the same namespace and
    // there can only be one row for it. The widget stays STANDALONE (channelId is null), so
    // `collectionNameForWidget` still honors its STORED name — the shared row changes NOTHING
    // about which collection it reads. This is precisely why name authority is keyed on
    // `widget.channelId` and never on the row's `origin`.
    //
    // `qdrantCollectionName` is written from `resolvedCollectionName` above, unchanged and
    // byte-identical to the pre-KC-3 value (D-07: no rename).
    const widget = await sequelize.transaction(async (t) => {
      const created = await Widget.create({
        userId,
        name: dto.name,
        slug,
        description: dto.description || null,
        config: dto.config || {},
        branding: dto.branding || { primaryColor: '#3B82F6', position: 'bottom-right' },
        showPoweredBy: dto.showPoweredBy !== false,
        status: 'active',
        kernelStatus: 'pending',
        qdrantCollectionStatus: 'pending',
        qdrantCollectionName: resolvedCollectionName,
        retryCount: 0
      }, { transaction: t });

      const kc = await ensureKnowledgeContext(
        { userId, contextId: slug, origin: 'widget', displayName: dto.name },
        t,
      );
      await created.update({ knowledgeContextId: kc.id }, { transaction: t });

      return created;
    });

    logger.info(`Created widget-centric widget: ${widget.id} (slug: ${slug}) for user ${userId}`);

    return widget;
  }

  /**
   * Initialize kernel for a widget-centric widget
   * Should be called lazily when first content is added or explicitly by user
   */
  async initializeWidgetKernel(widget: Widget, authToken?: string): Promise<void> {
    if (!widget.userId) {
      throw new Error('Widget must have a userId for kernel initialization');
    }

    if (widget.kernelStatus === 'created') {
      logger.debug(`Kernel already exists for widget ${widget.id}`);
      return;
    }

    logger.info(`Initializing kernel for widget ${widget.id}`);

    try {
      await kernelService.createKernelForWidget(widget, authToken);
      logger.info(`Kernel initialized successfully for widget ${widget.id}`);
    } catch (error: any) {
      logger.error(`Failed to initialize kernel for widget ${widget.id}:`, error);
      throw error;
    }
  }

  /**
   * Delete a widget-centric widget with full cleanup
   * Removes vectors from Qdrant, releases kernel, and deletes GCS files
   */
  async deleteWidgetCentric(widgetId: string, userId: string): Promise<void> {
    const widget = await Widget.findByPk(widgetId);
    if (!widget) {
      throw new Error('Widget not found');
    }

    // Verify ownership
    if (widget.userId !== userId) {
      throw new Error('Widget not found or access denied');
    }

    logger.info(`Deleting widget-centric widget: ${widgetId}`);

    // 1. Delete all vectors from Qdrant.
    //    KC-10: this is NO LONGER gated on `qdrantCollectionStatus === 'created' &&
    //    qdrantCollectionName`. Both were skip-gates that made vector cleanup DEAD for any widget
    //    with a null stored name — the points were simply orphaned forever. The stored column is a
    //    CACHE, not a precondition: the resolver can always compute where the points live. Best
    //    effort — a cleanup failure must never block the widget row delete.
    try {
      await this.deleteWidgetVectors(widget);
      logger.info(`Deleted vectors for widget ${widgetId}`);
    } catch (error: any) {
      logger.warn(`Failed to delete vectors for widget ${widgetId}:`, error.message);
      // Continue with deletion even if vector cleanup fails
    }

    // 2. Release kernel (if created)
    if (widget.kernelStatus === 'created') {
      try {
        await kernelService.releaseKernelForWidget(widget);
        logger.info(`Released kernel for widget ${widgetId}`);
      } catch (error: any) {
        logger.warn(`Failed to release kernel for widget ${widgetId}:`, error.message);
        // Continue with deletion even if kernel release fails
      }
    }

    // 3. Note: GCS file cleanup is handled by cascade delete trigger or separately
    // ContentSource records will be deleted by database cascade

    // 4. Delete the widget (cascades to ContentSource, ApiKey, ChatMessage)
    await widget.destroy();

    logger.info(`Widget ${widgetId} deleted successfully`);
  }

  /**
   * Delete all vectors for a widget from Qdrant.
   *
   * KC-10 — TWO defects are fixed here, and the second one is the interesting one.
   *
   * 1. THE SKIP. This method used to `return` early when `widget.qdrantCollectionName` was null,
   *    so the resolver was never consulted and the widget's points were orphaned forever. The
   *    stored column is a CACHE, not a precondition — the resolver always knows where the points
   *    live, so we resolve instead of skipping.
   *
   * 2. THE FILTER KEY (verified read-only against a LIVE Qdrant point payload, 2026-07-11).
   *    There used to be a `kernelService.deleteVectorsByWidgetId` that filtered on the payload key
   *    `widget_id`. That key DOES NOT EXIST. The payload chat-copilot writes has top-level keys
   *    ['id','payload','tags'], where `tags` is an array of "key:value" strings:
   *      user_id:…, channel_id:…, content_id:…, content_title:…, import_id:…, __document_id:…
   *    There is no `widget_id` anywhere — not top-level, not in tags (0 occurrences across a
   *    20-point scroll). So the widget_id filter matched ZERO points: it was a SILENT NO-OP, and
   *    had been since it was written. Un-skipping (1) while keeping that filter would just have
   *    produced a delete that runs, logs success, passes its unit test, and removes nothing.
   *    That method is gone (#80); this is the only widget vector-delete path.
   *
   *    So we delete by the key the import PROVABLY writes: `tags = content_id:{contentSource.id}`,
   *    enumerating this widget's own ContentSource rows and reusing the proven
   *    `deleteVectorsByContentSourceId` primitive (the same filter the content-source delete path
   *    has always used successfully).
   *
   * D-07: the delete stays FILTERED and bounded to rows this widget owns, so resolving to a shared
   * CHANNEL collection can only ever remove this widget's own points — never the channel's.
   */
  private async deleteWidgetVectors(widget: Widget): Promise<void> {
    // Resolver precedence contract: channel-bound -> the CHANNEL's collection (KC-04/F-02);
    // standalone / adopted-demo -> its STORED collection (D-07).
    const target = await collectionNameForWidget(widget, 'default');

    if (!widget.qdrantCollectionName) {
      logger.info('[knowledge-context] widget collection resolved for delete (no stored name)', {
        widgetId: widget.id,
        target,
      });
    }

    const contentSources = await ContentSource.findAll({
      where: { widgetId: widget.id },
      attributes: ['id'],
    });

    if (contentSources.length === 0) {
      logger.info(`No content sources for widget ${widget.id}; no vectors to delete from ${target}`);
      return;
    }

    // Per-source best effort: one failing source must not strand the others' points.
    const failed: string[] = [];
    for (const contentSource of contentSources) {
      try {
        await kernelService.deleteVectorsByContentSourceId(target, contentSource.id);
      } catch (error: any) {
        failed.push(contentSource.id);
        logger.warn(
          `Failed to delete vectors for content source ${contentSource.id} from ${target}:`,
          error?.message,
        );
      }
    }

    if (failed.length > 0) {
      throw new Error(
        `Failed to delete vectors for ${failed.length} content source(s) from ${target}: ${failed.join(', ')}`,
      );
    }
  }

  /**
   * Get all widgets for a user (widget-centric mode)
   * Returns widgets owned directly by the user (userId set)
   */
  async getWidgetsByUser(userId: string): Promise<Widget[]> {
    return Widget.findAll({
      where: { userId },
      include: [{
        model: ContentSource,
        as: 'contentSources',
        attributes: ['id', 'sourceType', 'title', 'processingStatus']
      }],
      order: [['createdAt', 'DESC']]
    });
  }

  /**
   * Get a single widget with its content sources (widget-centric mode)
   */
  async getWidgetWithContent(widgetId: string, userId: string): Promise<Widget | null> {
    const widget = await Widget.findByPk(widgetId, {
      include: [{
        model: ContentSource,
        as: 'contentSources',
        order: [['createdAt', 'DESC']]
      }]
    });

    if (!widget || widget.userId !== userId) {
      return null;
    }

    return widget;
  }

  /**
   * Create a chat session for a widget-centric widget
   * Uses the widget's context directly instead of resolving from channel
   * Persists to database for history tracking
   */
  async createWidgetCentricSession(
    widget: Widget,
    apiKeyId: string,
    sessionOrigin: SessionOrigin = 'embed',
    embedUrl?: string
  ): Promise<WidgetSession> {
    if (!widget.userId) {
      throw new Error('Widget must have userId for widget-centric sessions');
    }

    // Get context directly from widget (resolver-owned; channel-bound -> channel's context)
    const contextId = await this.getWidgetContextId(widget);

    // Get auth token
    const token = await this.getAuthToken();

    // Build headers
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'X-User-Id': widget.userId,
      'X-User-Name': 'Widget User'
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    // Create chat session
    const url = `${this.apiBaseUrl}/chats`;
    const payload = {
      title: `Widget Chat - ${widget.name}`,
      contextId
    };

    logger.debug(`Creating widget-centric chat session at ${url}`, { contextId, widgetId: widget.id });

    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      const errorText = await response.text();
      logger.error(`Failed to create widget-centric chat session: ${response.status}`, { errorText });
      throw new Error(`Failed to create chat session: ${response.status} - ${errorText}`);
    }

    const data = await response.json();

    if (!data.chatSession?.id) {
      logger.error('Invalid chat session response format:', data);
      throw new Error('Invalid chat session response format');
    }

    const sessionId = crypto.randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + SESSION_TIMEOUT);

    // Persist session to database for history tracking
    try {
      await ChatSession.create({
        id: sessionId,
        userId: widget.userId,
        widgetId: widget.id,
        channelId: null, // Widget-centric, no channel
        externalSessionId: data.chatSession.id,
        title: `Widget Chat - ${widget.name}`,
        sessionOrigin,
        embedUrl,
        contextId,
        isActive: true
      });
      logger.debug(`Persisted widget-centric session ${sessionId} to database`);
    } catch (error: any) {
      logger.warn(`Failed to persist widget-centric session to database: ${error.message}, using in-memory fallback`);
    }

    const session: WidgetSession = {
      id: sessionId,
      widgetId: widget.id,
      apiKeyId,
      chatId: data.chatSession.id,
      contextId,
      expiresAt,
      createdAt: now,
      sessionOrigin,
      embedUrl
    };

    // Also store in memory for fast validation
    sessionStore.set(sessionId, session);
    this.cleanupExpiredSessions();

    logger.debug(`Created widget-centric session ${sessionId} with chat-copilot session ${data.chatSession.id}`);

    return session;
  }
}

export const widgetService = new WidgetService();
