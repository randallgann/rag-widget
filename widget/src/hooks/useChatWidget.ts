import { useState, useCallback, useRef, useEffect } from 'react';
import type { Message, WidgetConfig, ChatSession, ApiResponse } from '../types';
import { isVisitorMessage, visitorErrorMessage } from '../utils/visitorError';

interface UseChatWidgetOptions {
  apiKey: string;
  widgetId: string;
  apiBaseUrl: string;
  onError?: (error: Error) => void;
  onMessageSent?: (message: string) => void;
  onMessageReceived?: (message: Message) => void;
}

interface UseChatWidgetReturn {
  messages: Message[];
  isLoading: boolean;
  isConnected: boolean;
  config: WidgetConfig | null;
  error: Error | null;
  sendMessage: (content: string) => Promise<void>;
  clearMessages: () => void;
  retry: () => void;
}

export function useChatWidget(options: UseChatWidgetOptions): UseChatWidgetReturn {
  const { apiKey, widgetId, apiBaseUrl, onError, onMessageSent, onMessageReceived } = options;

  const [messages, setMessages] = useState<Message[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  const [config, setConfig] = useState<WidgetConfig | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [session, setSession] = useState<ChatSession | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);

  // Fetch widget configuration on mount
  useEffect(() => {
    fetchConfig();
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, [apiKey, widgetId]);

  const fetchConfig = useCallback(async () => {
    try {
      const response = await fetch(`${apiBaseUrl}/api/v1/widget/${widgetId}/config`, {
        headers: {
          'X-API-Key': apiKey
        }
      });

      if (!response.ok) {
        throw new Error(`Failed to fetch config: ${response.status}`);
      }

      const result: ApiResponse<WidgetConfig> = await response.json();

      if (result.status === 'success' && result.data) {
        setConfig(result.data);
        setIsConnected(true);
        setError(null);
      } else {
        throw new Error(result.message || 'Failed to load widget configuration');
      }
    } catch (err) {
      const error = err instanceof Error ? err : new Error('Unknown error');
      setError(error);
      setIsConnected(false);
      onError?.(error);
    }
  }, [apiKey, widgetId, apiBaseUrl, onError]);

  const createSession = useCallback(async (): Promise<ChatSession> => {
    const response = await fetch(`${apiBaseUrl}/api/v1/widget/${widgetId}/sessions`, {
      method: 'POST',
      headers: {
        'X-API-Key': apiKey,
        'Content-Type': 'application/json'
      }
    });

    if (!response.ok) {
      throw new Error(`Failed to create session: ${response.status}`);
    }

    const result: ApiResponse<ChatSession> = await response.json();

    if (result.status === 'success' && result.data) {
      return result.data;
    }

    throw new Error(result.message || 'Failed to create session');
  }, [apiKey, widgetId, apiBaseUrl]);

  const sendMessage = useCallback(async (content: string) => {
    if (!content.trim() || isLoading) return;

    // Cancel any ongoing request
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    abortControllerRef.current = new AbortController();

    const userMessage: Message = {
      id: `msg-${Date.now()}`,
      role: 'user',
      content: content.trim(),
      timestamp: new Date()
    };

    setMessages(prev => [...prev, userMessage]);
    setIsLoading(true);
    setError(null);
    onMessageSent?.(content);

    try {
      // Ensure we have a session
      let currentSession = session;
      if (!currentSession || new Date() > new Date(currentSession.expiresAt)) {
        currentSession = await createSession();
        setSession(currentSession);
      }

      // Create placeholder for assistant message
      const assistantMessageId = `msg-${Date.now()}-assistant`;
      const assistantMessage: Message = {
        id: assistantMessageId,
        role: 'assistant',
        content: '',
        timestamp: new Date(),
        isStreaming: true
      };
      setMessages(prev => [...prev, assistantMessage]);

      // Send message with SSE streaming
      const response = await fetch(
        `${apiBaseUrl}/api/v1/widget/${widgetId}/sessions/${currentSession.sessionId}/messages`,
        {
          method: 'POST',
          headers: {
            'X-API-Key': apiKey,
            'Content-Type': 'application/json',
            'Accept': 'text/event-stream'
          },
          body: JSON.stringify({ message: content }),
          signal: abortControllerRef.current.signal
        }
      );

      if (!response.ok) {
        // Issue #34: the visitor sees one polite line, never a status code or a billing error.
        const body = await response.json().catch(() => null) as { message?: string } | null;
        throw new Error(visitorErrorMessage(response.status, body?.message));
      }

      const reader = response.body?.getReader();
      const decoder = new TextDecoder();
      let fullContent = '';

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

                if (data.type === 'chunk') {
                  fullContent += data.content;
                  setMessages(prev =>
                    prev.map(msg =>
                      msg.id === assistantMessageId
                        ? { ...msg, content: fullContent }
                        : msg
                    )
                  );
                } else if (data.type === 'done') {
                  setMessages(prev =>
                    prev.map(msg =>
                      msg.id === assistantMessageId
                        ? { ...msg, isStreaming: false, sources: data.sources }
                        : msg
                    )
                  );

                  const finalMessage: Message = {
                    id: assistantMessageId,
                    role: 'assistant',
                    content: fullContent,
                    timestamp: new Date(),
                    sources: data.sources
                  };
                  onMessageReceived?.(finalMessage);
                }
              } catch {
                // Ignore parse errors for partial SSE data
              }
            }
          }
        }
      }
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        // Request was cancelled, ignore
        return;
      }

      // Only the lines written for visitors reach the screen; anything else (network, session) reads as one line.
      const message = err instanceof Error ? err.message : '';
      const error = new Error(isVisitorMessage(message) ? message : visitorErrorMessage(undefined));
      setError(error);
      onError?.(error);

      // Remove the incomplete assistant message
      setMessages(prev => prev.filter(msg => !msg.isStreaming));
    } finally {
      setIsLoading(false);
    }
  }, [apiKey, widgetId, apiBaseUrl, session, isLoading, createSession, onError, onMessageSent, onMessageReceived]);

  const clearMessages = useCallback(() => {
    setMessages([]);
    setSession(null);
  }, []);

  const retry = useCallback(() => {
    setError(null);
    fetchConfig();
  }, [fetchConfig]);

  return {
    messages,
    isLoading,
    isConnected,
    config,
    error,
    sendMessage,
    clearMessages,
    retry
  };
}
