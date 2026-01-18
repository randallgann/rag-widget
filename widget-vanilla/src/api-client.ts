import type { ApiResponse, WidgetConfig, ChatSession, WidgetError } from './types';

export class ApiClient {
  private apiKey: string;
  private apiBaseUrl: string;
  private widgetId: string;

  constructor(widgetId: string, apiKey: string, apiBaseUrl: string) {
    this.widgetId = widgetId;
    this.apiKey = apiKey;
    this.apiBaseUrl = apiBaseUrl.replace(/\/$/, ''); // Remove trailing slash
  }

  private async request<T>(
    endpoint: string,
    options: RequestInit = {}
  ): Promise<ApiResponse<T>> {
    const url = `${this.apiBaseUrl}${endpoint}`;

    const headers: HeadersInit = {
      'Content-Type': 'application/json',
      'X-API-Key': this.apiKey,
      ...options.headers,
    };

    try {
      const response = await fetch(url, {
        ...options,
        headers,
      });

      if (!response.ok) {
        const error: WidgetError = {
          code: `HTTP_${response.status}`,
          message: response.statusText,
          status: response.status,
        };

        if (response.status === 401) {
          error.code = 'INVALID_API_KEY';
          error.message = 'Invalid API key';
        } else if (response.status === 403) {
          error.code = 'DOMAIN_NOT_WHITELISTED';
          error.message = 'Domain not whitelisted for this API key';
        } else if (response.status === 429) {
          error.code = 'RATE_LIMITED';
          error.message = 'Rate limit exceeded';
        }

        return { status: 'error', message: error.message };
      }

      const data = await response.json();
      return { status: 'success', data: data.data || data };
    } catch (err) {
      return {
        status: 'error',
        message: err instanceof Error ? err.message : 'Network error',
      };
    }
  }

  /**
   * Fetch widget configuration
   */
  async getConfig(): Promise<ApiResponse<WidgetConfig>> {
    return this.request<WidgetConfig>(`/api/v1/widget/${this.widgetId}/config`);
  }

  /**
   * Create a new chat session
   */
  async createSession(): Promise<ApiResponse<ChatSession>> {
    return this.request<ChatSession>(`/api/v1/widget/${this.widgetId}/sessions`, {
      method: 'POST',
    });
  }

  /**
   * Send a message and receive streaming response
   * @param sessionId The session ID
   * @param message The user message
   * @param onChunk Callback for each streamed chunk
   * @param onComplete Callback when streaming completes
   * @param onError Callback for errors
   */
  async sendMessage(
    sessionId: string,
    message: string,
    onChunk: (chunk: string) => void,
    onComplete: (sources?: Array<{ title: string; url?: string }>) => void,
    onError: (error: WidgetError) => void
  ): Promise<void> {
    const url = `${this.apiBaseUrl}/api/v1/widget/${this.widgetId}/sessions/${sessionId}/messages`;

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': this.apiKey,
          'Accept': 'text/event-stream',
        },
        body: JSON.stringify({ message }),
      });

      if (!response.ok) {
        const error: WidgetError = {
          code: `HTTP_${response.status}`,
          message: response.statusText,
          status: response.status,
        };

        // Try to get error message from response
        try {
          const errorData = await response.json();
          if (errorData.message) {
            error.message = errorData.message;
          }
        } catch {
          // Ignore JSON parse errors
        }

        onError(error);
        return;
      }

      const reader = response.body?.getReader();
      if (!reader) {
        onError({ code: 'NO_READER', message: 'Response body not readable' });
        return;
      }

      const decoder = new TextDecoder();
      let buffer = '';
      let sources: Array<{ title: string; url?: string }> | undefined;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            const data = line.slice(6);
            if (data === '[DONE]') {
              onComplete(sources);
              return;
            }
            try {
              const parsed = JSON.parse(data);
              if (parsed.type === 'chunk' && parsed.content) {
                onChunk(parsed.content);
              } else if (parsed.type === 'done') {
                sources = parsed.sources;
                onComplete(sources);
                return;
              }
            } catch {
              // Not JSON, treat as plain text chunk
              if (data.trim()) {
                onChunk(data);
              }
            }
          }
        }
      }

      // If we reach here without a [DONE] signal, complete anyway
      onComplete(sources);
    } catch (err) {
      onError({
        code: 'NETWORK_ERROR',
        message: err instanceof Error ? err.message : 'Network error',
      });
    }
  }
}
