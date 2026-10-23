import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';

// Mock dependencies BEFORE importing the service
jest.mock('../../../../src/config/logger', () => ({
  logger: {
    debug: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
  },
}));

jest.mock('../../../../src/config/environment', () => ({
  config: {
    kernelApi: {
      baseUrl: 'http://test-api:3080',
      authType: 'bearer',
    },
    database: {
      host: 'localhost',
      port: 5432,
      username: 'test',
      password: 'test',
      database: 'test',
    },
  },
}));

jest.mock('../../../../src/db/models/Widget', () => ({
  __esModule: true,
  default: {},
}));

jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: {},
}));

jest.mock('../../../../src/db/models/Folder', () => ({
  __esModule: true,
  default: {
    findByPk: jest.fn(),
  },
}));

jest.mock('../../../../src/db/models/ContentSource', () => ({
  __esModule: true,
  default: {},
}));

jest.mock('../../../../src/services/auth/tokenService', () => ({
  tokenService: {
    getToken: jest.fn(),
  },
}));

jest.mock('../../../../src/services/kernel/kernelService', () => ({
  kernelService: {
    createChatSession: jest.fn(),
    sendMessage: jest.fn(),
  },
}));

jest.mock('../../../../src/db/models/ChatSession', () => ({
  __esModule: true,
  default: {
    findOne: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  },
}));

// Mock global fetch
const mockFetch = jest.fn() as jest.Mock<typeof fetch>;
global.fetch = mockFetch;

// Now import after mocks
import { widgetService } from '../../../../src/services/widget/widgetService';
import Folder from '../../../../src/db/models/Folder';
import ChatSession from '../../../../src/db/models/ChatSession';
import { tokenService } from '../../../../src/services/auth/tokenService';

type MockFn = jest.Mock<any>;

describe('WidgetService', () => {
  const mockWidget = {
    id: 'widget-123',
    name: 'Test Widget',
    config: {
      systemPrompt: 'You are a helpful assistant.',
    },
  };

  const mockChannel = {
    id: 'channel-456',
    name: 'Test Channel',
    userId: 'user-789',
    folderId: 'folder-abc',
  };

  const mockFolder = {
    id: 'folder-abc',
    slug: 'test-folder-slug',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (tokenService.getToken as MockFn).mockResolvedValue('test-auth-token');
    (Folder.findByPk as MockFn).mockResolvedValue(mockFolder);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('createSession', () => {
    it('should create chat-copilot session and return widget session with chatId', async () => {
      const mockChatResponse = {
        chatSession: {
          id: 'chat-session-id-123',
          title: 'Widget Chat - Test Channel',
        },
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockChatResponse,
      } as Response);

      const session = await widgetService.createSession({
        widget: mockWidget as any,
        channel: mockChannel as any,
        apiKeyId: 'api-key-123',
      });

      // Verify session structure
      expect(session).toMatchObject({
        widgetId: 'widget-123',
        apiKeyId: 'api-key-123',
        chatId: 'chat-session-id-123',
        contextId: 'test-folder-slug',
      });
      expect(session.id).toBeDefined();
      expect(session.expiresAt).toBeDefined();

      // Verify fetch was called with correct parameters
      expect(mockFetch).toHaveBeenCalledWith(
        'http://test-api:3080/chats',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            'Content-Type': 'application/json',
            'Authorization': 'Bearer test-auth-token',
            'X-User-Id': 'user-789',
          }),
        })
      );

      // Verify request body
      const fetchCall = mockFetch.mock.calls[0];
      const body = JSON.parse((fetchCall[1] as RequestInit).body as string);
      expect(body).toEqual({
        title: 'Widget Chat - Test Channel',
        contextId: 'test-folder-slug',
      });
    });

    it('should use channel.id as contextId when no folder exists', async () => {
      const channelWithoutFolder = { ...mockChannel, folderId: null };
      (Folder.findByPk as MockFn).mockResolvedValue(null);

      const mockChatResponse = {
        chatSession: {
          id: 'chat-session-id-456',
        },
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockChatResponse,
      } as Response);

      const session = await widgetService.createSession({
        widget: mockWidget as any,
        channel: channelWithoutFolder as any,
        apiKeyId: 'api-key-123',
      });

      expect(session.contextId).toBe('channel-456');
    });

    it('should throw error when chat-copilot session creation fails', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        text: async () => 'Internal Server Error',
      } as Response);

      await expect(
        widgetService.createSession({
          widget: mockWidget as any,
          channel: mockChannel as any,
          apiKeyId: 'api-key-123',
        })
      ).rejects.toThrow('Failed to create chat session: 500');
    });

    it('should throw error when response format is invalid', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ invalidData: true }),
      } as Response);

      await expect(
        widgetService.createSession({
          widget: mockWidget as any,
          channel: mockChannel as any,
          apiKeyId: 'api-key-123',
        })
      ).rejects.toThrow('Invalid chat session response format');
    });
  });

  describe('executeQuery', () => {
    it('should throw error when sessionId is not provided', async () => {
      await expect(
        widgetService.executeQuery({
          widget: mockWidget as any,
          channel: mockChannel as any,
          question: 'What is AI?',
        })
      ).rejects.toThrow('Valid session required for query');
    });

    it('should throw error when session is not found', async () => {
      await expect(
        widgetService.executeQuery({
          widget: mockWidget as any,
          channel: mockChannel as any,
          question: 'What is AI?',
          sessionId: 'non-existent-session',
        })
      ).rejects.toThrow('Session not found or expired');
    });

    it('should use correct endpoint and payload format', async () => {
      // Mock session creation response
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          chatSession: { id: 'chat-session-id-123' },
        }),
      } as Response);

      // Create a session
      const session = await widgetService.createSession({
        widget: mockWidget as any,
        channel: mockChannel as any,
        apiKeyId: 'api-key-123',
      });

      // Mock the message response
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          variables: [
            { key: 'input', value: 'AI is artificial intelligence.' }
          ],
          sources: [],
        }),
      } as Response);

      const result = await widgetService.executeQuery({
        widget: mockWidget as any,
        channel: mockChannel as any,
        question: 'What is AI?',
        sessionId: session.id,
        streaming: false,
      });

      expect(result.answer).toBe('AI is artificial intelligence.');

      // Verify fetch was called with correct endpoint (the message POST —
      // a usage-lookup GET may follow when the response carries no tokenUsage)
      const postCall = mockFetch.mock.calls.find(
        (call) => call[0] === `http://test-api:3080/chats/${session.chatId}/messages`
          && (call[1] as RequestInit)?.method === 'POST'
      )!;
      expect(postCall).toBeDefined();

      // Verify request body format
      const body = JSON.parse((postCall[1] as RequestInit).body as string);
      expect(body).toEqual({
        input: 'What is AI?',
        contextId: 'test-folder-slug',
        variables: [
          { key: 'messageType', value: 'Message' },
          { key: 'systemPrompt', value: 'You are a helpful assistant.' },
        ],
      });
    });

    it('should include messageType variable in payload', async () => {
      // Mock session creation response
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          chatSession: { id: 'chat-session-id-456' },
        }),
      } as Response);

      const session = await widgetService.createSession({
        widget: mockWidget as any,
        channel: mockChannel as any,
        apiKeyId: 'api-key-123',
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ variables: [{ key: 'input', value: 'Response' }] }),
      } as Response);

      await widgetService.executeQuery({
        widget: mockWidget as any,
        channel: mockChannel as any,
        question: 'Test question',
        sessionId: session.id,
        streaming: false,
      });

      const postCall = mockFetch.mock.calls.find(
        (call) => String(call[0]).endsWith('/messages') && (call[1] as RequestInit)?.method === 'POST'
      )!;
      const body = JSON.parse((postCall[1] as RequestInit).body as string);

      expect(body.variables).toContainEqual({ key: 'messageType', value: 'Message' });
    });

    it('TC3: sends contentIds (a JSON array string) only when the query is restricted', async () => {
      const sendQuery = async (contentIds?: string[]) => {
        mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ chatSession: { id: 'chat-session-tc3' } }) } as Response);
        const session = await widgetService.createSession({ widget: mockWidget as never, channel: mockChannel as never, apiKeyId: 'api-key-123' });
        mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ variables: [{ key: 'input', value: 'Response' }] }) } as Response);
        await widgetService.executeQuery({
          widget: mockWidget as never, channel: mockChannel as never, question: 'q', sessionId: session.id, streaming: false,
          ...(contentIds && { contentIds }),
        });
        const postCall = mockFetch.mock.calls.filter(
          (call) => String(call[0]).endsWith('/messages') && (call[1] as RequestInit)?.method === 'POST'
        ).pop()!;
        return JSON.parse((postCall[1] as RequestInit).body as string).variables as Array<{ key: string; value: string }>;
      };

      const restricted = await sendQuery(['11111111-1111-4111-8111-111111111111', 'jNQXAC9IVRw']);
      expect(restricted).toContainEqual({ key: 'contentIds', value: '["11111111-1111-4111-8111-111111111111","jNQXAC9IVRw"]' });
      expect(restricted).toContainEqual({ key: 'messageType', value: 'Message' });

      for (const unrestricted of [await sendQuery(), await sendQuery([])]) {
        expect(unrestricted.map(v => v.key)).toEqual(['messageType', 'systemPrompt']);
      }
    });

    it('extracts the answer from top-level value (current ChatCopilotAgent shape)', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ chatSession: { id: 'chat-session-value-1' } }),
      } as Response);

      const session = await widgetService.createSession({
        widget: mockWidget as any,
        channel: mockChannel as any,
        apiKeyId: 'api-key-123',
      });

      // Message response: answer in `value`, variables only echo the request
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          value: 'Answer from value field.',
          variables: [{ key: 'messageType', value: 'Message' }],
        }),
      } as Response);
      // Usage-lookup GET on the persisted assistant message
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ([
          { authorRole: 1, tokenUsage: { metaPromptTemplate: 120, responseCompletion: 45 } },
          { authorRole: 0, tokenUsage: null },
        ]),
      } as Response);

      const result = await widgetService.executeQuery({
        widget: mockWidget as any,
        channel: mockChannel as any,
        question: 'Test question',
        sessionId: session.id,
        streaming: false,
      });

      expect(result.answer).toBe('Answer from value field.');
      expect(result.usage).toEqual({ promptTokens: 120, completionTokens: 45 });
    });

    it('should throw error on API failure', async () => {
      // Mock session creation response
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          chatSession: { id: 'chat-session-id-789' },
        }),
      } as Response);

      const session = await widgetService.createSession({
        widget: mockWidget as any,
        channel: mockChannel as any,
        apiKeyId: 'api-key-123',
      });

      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        text: async () => 'Chat not found',
      } as Response);

      await expect(
        widgetService.executeQuery({
          widget: mockWidget as any,
          channel: mockChannel as any,
          question: 'What is AI?',
          sessionId: session.id,
          streaming: false,
        })
      ).rejects.toThrow('Chat API error: 404');
    });
  });

  describe('validateSession', () => {
    it('should return true for valid session', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          chatSession: { id: 'chat-session-validate-1' },
        }),
      } as Response);

      const session = await widgetService.createSession({
        widget: mockWidget as any,
        channel: mockChannel as any,
        apiKeyId: 'api-key-123',
      });

      const isValid = await widgetService.validateSession(session.id, 'widget-123');
      expect(isValid).toBe(true);
    });

    it('should return false for non-existent session', async () => {
      const isValid = await widgetService.validateSession('non-existent', 'widget-123');
      expect(isValid).toBe(false);
    });

    it('should return false for wrong widget ID', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          chatSession: { id: 'chat-session-validate-2' },
        }),
      } as Response);

      const session = await widgetService.createSession({
        widget: mockWidget as any,
        channel: mockChannel as any,
        apiKeyId: 'api-key-123',
      });

      const isValid = await widgetService.validateSession(session.id, 'wrong-widget-id');
      expect(isValid).toBe(false);
    });
  });

  // Durable /v1 session resume (ADR-0023): on a cold cache the mapping is
  // rehydrated from the persisted `ChatSession` row so a resumed session_id
  // keeps its chat-copilot context across an api-service restart instead of
  // silently spawning a fresh, contextless session.
  describe('getCachedSession (durable /v1 resume)', () => {
    const findOne = ChatSession.findOne as MockFn;

    it('rehydrates an api-origin session from the database on a cache miss', async () => {
      findOne.mockResolvedValueOnce({
        id: 'sess-restart-1',
        channelId: 'channel-456',
        externalSessionId: 'chat-copilot-abc',
        contextId: 'test-folder-slug',
        sessionOrigin: 'api',
        createdAt: new Date(),
        update: jest.fn(),
      });

      const session = await widgetService.getCachedSession('sess-restart-1');

      expect(findOne).toHaveBeenCalledWith({
        where: { id: 'sess-restart-1', sessionOrigin: 'api', isActive: true },
      });
      expect(session).toBeDefined();
      expect(session!.chatId).toBe('chat-copilot-abc');
      expect(session!.contextId).toBe('test-folder-slug');
      // The channel sentinel is reconstructed from the row (v1 rows store widgetId=null).
      expect(session!.widgetId).toBe('v1:channel-456');
    });

    it('serves a re-warmed session from cache without a second DB hit', async () => {
      findOne.mockResolvedValueOnce({
        id: 'sess-restart-2',
        channelId: 'channel-456',
        externalSessionId: 'chat-copilot-def',
        contextId: 'test-folder-slug',
        sessionOrigin: 'api',
        createdAt: new Date(),
        update: jest.fn(),
      });

      await widgetService.getCachedSession('sess-restart-2');
      await widgetService.getCachedSession('sess-restart-2');

      expect(findOne).toHaveBeenCalledTimes(1);
    });

    it('returns undefined when the persisted row has no chat-copilot mapping', async () => {
      findOne.mockResolvedValueOnce({
        id: 'sess-no-chat',
        channelId: 'channel-456',
        externalSessionId: null,
        contextId: 'test-folder-slug',
        sessionOrigin: 'api',
        createdAt: new Date(),
        update: jest.fn(),
      });

      const session = await widgetService.getCachedSession('sess-no-chat');
      expect(session).toBeUndefined();
    });

    it('deactivates and rejects a row older than the session timeout', async () => {
      const update = jest.fn();
      findOne.mockResolvedValueOnce({
        id: 'sess-stale',
        channelId: 'channel-456',
        externalSessionId: 'chat-copilot-old',
        contextId: 'test-folder-slug',
        sessionOrigin: 'api',
        createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000), // 2h ago > 1h TTL
        update,
      });

      const session = await widgetService.getCachedSession('sess-stale');
      expect(session).toBeUndefined();
      expect(update).toHaveBeenCalledWith({ isActive: false });
    });

    it('returns undefined for an unknown session id', async () => {
      findOne.mockResolvedValueOnce(null);
      const session = await widgetService.getCachedSession('nope');
      expect(session).toBeUndefined();
    });
  });

  // The persona-alignment fix: the dashboard resolves persona against this
  // exact contextId so edits land under the key /v1/chat reads.
  describe('resolveChannelContextId', () => {
    it('returns the folder slug when the channel has a folder', async () => {
      (Folder.findByPk as MockFn).mockResolvedValue(mockFolder);
      const contextId = await widgetService.resolveChannelContextId(mockChannel as any);
      expect(contextId).toBe('test-folder-slug');
    });

    it('falls back to the channel id when there is no folder', async () => {
      (Folder.findByPk as MockFn).mockResolvedValue(null);
      const contextId = await widgetService.resolveChannelContextId({ ...mockChannel, folderId: null } as any);
      expect(contextId).toBe('channel-456');
    });
  });
});
