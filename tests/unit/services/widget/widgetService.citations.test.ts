import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * T2-P4: citations (and usage) read off the persisted assistant message when the
 * immediate chat-copilot response has none, on the non-streaming, JSON-instead-of-SSE and
 * real SSE paths. Setup mirrors widgetService.test.ts.
 */

// Mock dependencies BEFORE importing the service
const mockDebug = jest.fn();
jest.mock('../../../../src/config/logger', () => ({
  logger: {
    debug: (...a: unknown[]) => mockDebug(...a),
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

import { widgetService } from '../../../../src/services/widget/widgetService';
import Folder from '../../../../src/db/models/Folder';
import { tokenService } from '../../../../src/services/auth/tokenService';

type FetchArgs = [string, RequestInit | undefined];
const channel = { id: 'channel-456', name: 'Test Channel', userId: 'user-789', folderId: 'folder-abc' };
const PERSISTED = [
  { authorRole: 0, tokenUsage: null },
  {
    authorRole: 1,
    tokenUsage: { metaPromptTemplate: 120, responseCompletion: 45 },
    citations: [
      { link: 'video_12345678-1234-1234-1234-123456789012_007', sourceContentType: 'text', sourceName: 'Batteries 101', snippet: 'lithium...', relevanceScore: 0.91 },
      { link: '', sourceName: 'Only a name', relevanceScore: 0.5 },
      { link: '', sourceName: '' },
    ],
  },
];
const json = (body: unknown, contentType = 'application/json') =>
  ({ ok: true, headers: { get: () => contentType }, json: async () => body } as unknown as Response);

async function session() {
  mockFetch.mockResolvedValueOnce(json({ chatSession: { id: `chat-${Math.random()}` } }));
  return widgetService.createSession({ widget: { id: 'w', name: 'W', config: {} } as never, channel: channel as never, apiKeyId: 'k' });
}
const persistedGets = () => (mockFetch.mock.calls as unknown as FetchArgs[]).filter(c => String(c[0]).includes('/messages?skip=0&count=3'));

beforeEach(() => {
  jest.clearAllMocks();
  (tokenService.getToken as jest.Mock<() => Promise<string>>).mockResolvedValue('t');
  (Folder.findByPk as jest.Mock<() => Promise<unknown>>).mockResolvedValue({ id: 'folder-abc', slug: 'slug' });
});

describe('non-streaming', () => {
  it('fills sources from persisted citations (link, else name) and usage when the response has neither', async () => {
    const s = await session();
    mockFetch.mockResolvedValueOnce(json({ value: 'answer', variables: [] }));
    mockFetch.mockResolvedValueOnce(json(PERSISTED));
    const result = await widgetService.executeQuery({ channel: channel as never, question: 'q', sessionId: s.id, streaming: false });
    expect(result.sources).toEqual([
      { documentId: 'video_12345678-1234-1234-1234-123456789012_007', title: 'Batteries 101', relevanceScore: 0.91, snippet: 'lithium...',
        link: 'video_12345678-1234-1234-1234-123456789012_007' },
      { documentId: 'Only a name', title: 'Only a name', relevanceScore: 0.5, snippet: undefined },
    ]);
    expect(result.usage).toEqual({ promptTokens: 120, completionTokens: 45 });
    expect(persistedGets()).toHaveLength(1);
  });

  it('keeps sources the response already carried, and does not fetch when nothing is missing', async () => {
    const s = await session();
    mockFetch.mockResolvedValueOnce(json({
      value: 'answer',
      sources: [{ documentId: 'd', title: 't', relevanceScore: 1 }],
      variables: [{ key: 'tokenUsage', value: JSON.stringify({ metaPromptTemplate: 5, responseCompletion: 6 }) }],
    }));
    const result = await widgetService.executeQuery({ channel: channel as never, question: 'q', sessionId: s.id, streaming: false });
    expect(result.sources).toEqual([{ documentId: 'd', title: 't', relevanceScore: 1 }]);
    expect(result.usage).toEqual({ promptTokens: 5, completionTokens: 6 });
    expect(persistedGets()).toHaveLength(0);
  });

  it('usage present but no sources: one fetch fills sources only', async () => {
    const s = await session();
    mockFetch.mockResolvedValueOnce(json({ value: 'a', variables: [{ key: 'tokenUsage', value: JSON.stringify({ metaPromptTemplate: 5, responseCompletion: 6 }) }] }));
    mockFetch.mockResolvedValueOnce(json(PERSISTED));
    const result = await widgetService.executeQuery({ channel: channel as never, question: 'q', sessionId: s.id, streaming: false });
    expect(result.usage).toEqual({ promptTokens: 5, completionTokens: 6 });
    expect(result.sources).toHaveLength(2);
  });

  it('zero usage after the fetch logs the persisted tokenUsage keys (or absent) at debug', async () => {
    const s = await session();
    mockFetch.mockResolvedValueOnce(json({ value: 'a' }));
    mockFetch.mockResolvedValueOnce(json([{ authorRole: 1, tokenUsage: { somethingElse: 3 } }]));
    await widgetService.executeQuery({ channel: channel as never, question: 'q', sessionId: s.id, streaming: false });
    expect(mockDebug).toHaveBeenCalledWith(expect.stringContaining('persisted tokenUsage keys: somethingElse'));

    mockFetch.mockResolvedValueOnce(json({ value: 'a' }));
    mockFetch.mockResolvedValueOnce(json([{ authorRole: 1 }]));
    await widgetService.executeQuery({ channel: channel as never, question: 'q', sessionId: s.id, streaming: false });
    expect(mockDebug).toHaveBeenCalledWith(expect.stringContaining('persisted tokenUsage keys: absent'));
  });

  it('a failed fetch leaves empty sources and zero usage (never throws)', async () => {
    const s = await session();
    mockFetch.mockResolvedValueOnce(json({ value: 'a' }));
    mockFetch.mockRejectedValueOnce(new Error('kernel down'));
    const result = await widgetService.executeQuery({ channel: channel as never, question: 'q', sessionId: s.id, streaming: false });
    expect(result.sources).toEqual([]);
    expect(result.usage).toEqual({ promptTokens: 0, completionTokens: 0 });
  });

  it('picks the newest assistant message even when it has no tokenUsage', async () => {
    const s = await session();
    mockFetch.mockResolvedValueOnce(json({ value: 'a' }));
    mockFetch.mockResolvedValueOnce(json([
      { authorRole: 1, citations: [{ link: 'video_dQw4w9WgXcQ_001', sourceName: 'new', relevanceScore: 0.7 }] },
      { authorRole: 1, tokenUsage: { metaPromptTemplate: 9, responseCompletion: 9 }, citations: [{ link: 'old', sourceName: 'old' }] },
    ]));
    const result = await widgetService.executeQuery({ channel: channel as never, question: 'q', sessionId: s.id, streaming: false });
    expect(result.sources.map(x => x.documentId)).toEqual(['video_dQw4w9WgXcQ_001']);
  });
});

describe('issue #13: structured citation fields (chat-copilot P2) pass through to sources', () => {
  it('maps documentId/contentId/contentTitle/contentUrl/startSeconds/endSeconds when present, drops malformed ones', async () => {
    const s = await session();
    mockFetch.mockResolvedValueOnce(json({ value: 'a' }));
    mockFetch.mockResolvedValueOnce(json([{
      authorRole: 1,
      citations: [
        { link: 'cc-u-c-default/content_x_007/f', sourceName: 'content_x_007.txt', snippet: 's', relevanceScore: 0.8,
          documentId: 'content_x_007', contentId: 'x', contentTitle: 'Me at the zoo', contentUrl: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
          startSeconds: 12.3, endSeconds: 18 },
        { link: 'cc-u-c-default/content_y_001/f', sourceName: 'content_y_001.txt', relevanceScore: 0.4,
          documentId: 3, contentTitle: '', startSeconds: 'soon', endSeconds: Number.NaN },
      ],
    }]));
    const result = await widgetService.executeQuery({ channel: channel as never, question: 'q', sessionId: s.id, streaming: false });
    expect(result.sources).toEqual([
      { documentId: 'cc-u-c-default/content_x_007/f', title: 'content_x_007.txt', relevanceScore: 0.8, snippet: 's',
        link: 'cc-u-c-default/content_x_007/f', memoryDocumentId: 'content_x_007', contentId: 'x', contentTitle: 'Me at the zoo',
        contentUrl: 'https://www.youtube.com/watch?v=jNQXAC9IVRw', startSeconds: 12.3, endSeconds: 18 },
      { documentId: 'cc-u-c-default/content_y_001/f', title: 'content_y_001.txt', relevanceScore: 0.4, snippet: undefined,
        link: 'cc-u-c-default/content_y_001/f' },
    ]);
    expect(Object.keys(result.sources[1]).sort()).toEqual(['documentId', 'link', 'relevanceScore', 'snippet', 'title']);
  });
});

describe('streaming', () => {
  it('JSON-instead-of-SSE path fills sources the same way', async () => {
    const s = await session();
    mockFetch.mockResolvedValueOnce(json({ value: 'answer' }));
    mockFetch.mockResolvedValueOnce(json(PERSISTED));
    const chunks: string[] = [];
    const result = await widgetService.executeQuery({ channel: channel as never, question: 'q', sessionId: s.id, streaming: true, onChunk: c => chunks.push(c) });
    expect(chunks).toEqual(['answer']);
    expect(result.sources).toHaveLength(2);
    expect(result.usage).toEqual({ promptTokens: 120, completionTokens: 45 });
  });

  it('real SSE: after the stream ends, sources come from the persisted message; stream usage is kept', async () => {
    const s = await session();
    const encoder = new TextEncoder();
    const parts = ['data: {"content":"hel"}\n', 'data: {"content":"lo","usage":{"promptTokens":3,"completionTokens":4}}\n'];
    const reader = { read: jest.fn<() => Promise<{ done: boolean; value?: Uint8Array }>>() };
    parts.forEach(p => reader.read.mockResolvedValueOnce({ done: false, value: encoder.encode(p) }));
    reader.read.mockResolvedValueOnce({ done: true });
    mockFetch.mockResolvedValueOnce({ ok: true, headers: { get: () => 'text/event-stream' }, body: { getReader: () => reader } } as unknown as Response);
    mockFetch.mockResolvedValueOnce(json(PERSISTED));
    const result = await widgetService.executeQuery({ channel: channel as never, question: 'q', sessionId: s.id, streaming: true, onChunk: () => undefined });
    expect(result.answer).toBe('hello');
    expect(result.usage).toEqual({ promptTokens: 3, completionTokens: 4 });
    expect(result.sources).toHaveLength(2);
  });
});
