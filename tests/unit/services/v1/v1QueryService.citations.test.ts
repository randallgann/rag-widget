import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { Op } from 'sequelize';

/**
 * T2-P4 citations on /v1 query answers: source_id from chat-copilot's document id
 * (video_<uuid|ytid>_<NNN>), locator.url for videos of the queried channel, dedupe by
 * source_id, both billing paths, and R6 start_seconds from the transcript cache (bounded:
 * 10 reads, 2 s, LRU). Mocks mirror v1QueryService.test.ts.
 */

jest.mock('../../../../src/config/db', () => ({
  __esModule: true,
  default: { transaction: (cb: (t: unknown) => unknown) => Promise.resolve(cb({ id: 'tx' })) },
}));
jest.mock('../../../../src/config/environment', () => ({ __esModule: true, config: { kernelApi: { defaultModel: 'gpt-4' } } }));
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../../../src/db/models/Widget', () => ({ __esModule: true, default: { findOne: () => Promise.resolve(null) } }));
jest.mock('../../../../src/db/models/Channel', () => ({ __esModule: true, default: {} }));
let mockSources: unknown[] = [];
jest.mock('../../../../src/services/widget/widgetService', () => ({
  __esModule: true,
  widgetService: {
    getCachedSession: () => Promise.resolve(undefined),
    createChannelSession: () => Promise.resolve({ id: 'sess-1', widgetId: 'v1:chan-1' }),
    executeQuery: () => Promise.resolve({ answer: 'a', sources: mockSources, usage: { promptTokens: 10, completionTokens: 5 } }),
  },
}));
jest.mock('../../../../src/services/billing/tokenTrackingService', () => {
  class InsufficientTokensError extends Error {}
  return {
    __esModule: true,
    InsufficientTokensError,
    tokenTrackingService: {
      consumeTokensWithMultiplier: () => Promise.resolve({ success: true, tokensConsumed: 10 }),
      debitUsd: () => Promise.resolve({ tokens: 159, alreadyDebited: false }),
      broadcastBalanceUpdate: () => Promise.resolve(),
    },
  };
});
jest.mock('../../../../src/services/programmaticApiKey/costGovernance', () => ({
  __esModule: true,
  tokensToUsd: () => 0,
  recordSpendInRedis: () => Promise.resolve(),
}));
const mockVideoFindAll = jest.fn<(...args: unknown[]) => Promise<unknown[]>>();
jest.mock('../../../../src/db/models/Video', () => ({ __esModule: true, default: { findAll: (...a: unknown[]) => mockVideoFindAll(...a) } }));
const mockRowFindByPk = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/db/models/TranscriptCache', () => ({ __esModule: true, default: { findByPk: (...a: unknown[]) => mockRowFindByPk(...a) } }));
const mockRead = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/services/transcription/transcriptCacheService', () => ({
  __esModule: true,
  transcriptCacheService: { readTranscript: (...a: unknown[]) => mockRead(...a) },
}));

import { v1QueryService } from '../../../../src/services/v1/v1QueryService';
import { resetCitationLocatorCache, segmentStartsFor, LOCATOR_TIMEOUT_MS } from '../../../../src/services/v1/citationLocator';
import type Channel from '../../../../src/db/models/Channel';
import type { ProgrammaticPrincipal } from '../../../../src/types/programmaticApi';

const principal: ProgrammaticPrincipal = {
  keyId: 'key-1', publicKeyId: 'pub', ownerUserId: 'user-1', scopes: ['query'], allChannels: true,
  allowedChannelIds: [], rateLimitPerMinute: 60, tokenBudgetPeriod: null,
};
const channel = { id: 'chan-1', userId: 'user-1' } as unknown as Channel;
const UUID = '12345678-1234-1234-1234-123456789012';
const VIDEO_A = { id: UUID, youtubeId: 'aaaaaaaaaaa', transcriptCacheId: 'cache-a' };
const VIDEO_B = { id: 'b0000000-0000-0000-0000-00000000000b', youtubeId: 'bbbbbbbbbbb', transcriptCacheId: null };
const segments = (n: number) => ({ segments: Array.from({ length: n }, (_, i) => ({ text: 't', start_time: i * 60.5, end_time: i * 60.5 + 60 })) });
const source = (documentId: string, relevanceScore = 0.5, extra: Record<string, unknown> = {}) =>
  ({ documentId, title: `T ${documentId}`, relevanceScore, snippet: 'snip', ...extra });

beforeEach(() => {
  jest.clearAllMocks();
  resetCitationLocatorCache();
  mockSources = [];
  mockVideoFindAll.mockResolvedValue([VIDEO_A, VIDEO_B]);
  mockRowFindByPk.mockImplementation((id: unknown) => Promise.resolve({ id, status: 'completed', gcsPath: 'gs://b/p' }));
  mockRead.mockResolvedValue(segments(20));
});

const run = (billing: 'tokens' | 'flat' = 'tokens') => v1QueryService.query({ principal, channel, question: 'q', billing });

describe('mapCitations', () => {
  it('maps video_<uuid>_NNN and video_<ytid>_NNN to source ids, resolves urls, and leaves unknown ids raw', async () => {
    mockSources = [source(`video_${UUID}_007`, 0.9), source('video_bbbbbbbbbbb_012', 0.8), source('some-doc-id', 0.4)];
    const { citations } = await run();
    expect(citations).toEqual([
      { type: 'video', source_id: UUID, title: `T video_${UUID}_007`, snippet: 'snip', score: 0.9,
        locator: { url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa&t=423', start_seconds: 7 * 60.5 } },
      { type: 'video', source_id: 'bbbbbbbbbbb', title: 'T video_bbbbbbbbbbb_012', snippet: 'snip', score: 0.8,
        locator: { url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb' } },
      { type: 'video', source_id: 'some-doc-id', title: 'T some-doc-id', snippet: 'snip', score: 0.4, locator: {} },
    ]);
    expect(mockVideoFindAll).toHaveBeenCalledTimes(1);
    expect(mockVideoFindAll).toHaveBeenCalledWith({
      where: { channelId: 'chan-1', [Op.or]: [{ id: [UUID] }, { youtubeId: ['bbbbbbbbbbb'] }] },
      attributes: ['id', 'youtubeId', 'title', 'transcriptCacheId'],
    });
  });

  it('a raw document id that merely looks like a youtube id is never looked up as a video', async () => {
    mockSources = [source('abcdefghijk')];
    const { citations } = await run();
    expect(citations[0]).toMatchObject({ source_id: 'abcdefghijk', locator: {} });
    expect(mockVideoFindAll).not.toHaveBeenCalled();
  });

  it('a video of another channel (not returned by the scoped lookup) gets no url', async () => {
    mockVideoFindAll.mockResolvedValue([]);
    mockSources = [source(`video_${UUID}_001`)];
    const { citations } = await run();
    expect(citations[0]).toMatchObject({ source_id: UUID, locator: {} });
    expect(mockRead).not.toHaveBeenCalled();
  });

  it('dedupes by source_id keeping the highest score (and its segment)', async () => {
    mockSources = [source(`video_${UUID}_001`, 0.3), source(`video_${UUID}_005`, 0.95), source(`video_${UUID}_002`, 0.6)];
    const { citations } = await run();
    expect(citations).toHaveLength(1);
    expect(citations[0]).toMatchObject({ source_id: UUID, score: 0.95, locator: { start_seconds: 5 * 60.5 } });
  });

  it('no sources: no lookup at all; ids that are neither uuid nor youtube id skip the lookup', async () => {
    expect((await run()).citations).toEqual([]);
    mockSources = [source('vid-1')];
    expect((await run()).citations).toEqual([{ type: 'video', source_id: 'vid-1', title: 'T vid-1', snippet: 'snip', score: 0.5, locator: {} }]);
    expect(mockVideoFindAll).not.toHaveBeenCalled();
  });

  it('a lookup failure still returns the citations, without locators', async () => {
    mockVideoFindAll.mockRejectedValue(new Error('db down'));
    mockSources = [source(`video_${UUID}_001`)];
    const { citations } = await run();
    expect(citations[0]).toMatchObject({ source_id: UUID, locator: {} });
  });

  it.each(['tokens', 'flat'] as const)('%s billing returns the same non-empty citations', async (billing) => {
    mockSources = [source(`video_${UUID}_003`, 0.9)];
    const { citations } = await run(billing);
    expect(citations).toEqual([expect.objectContaining({ source_id: UUID, locator: { url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa&t=181', start_seconds: 3 * 60.5 } })]);
  });
});

describe('R6 start_seconds (bounded, best-effort)', () => {
  it('a segment index past the end of the object yields no start_seconds', async () => {
    mockRead.mockResolvedValue(segments(2));
    mockSources = [source(`video_${UUID}_009`)];
    expect((await run()).citations[0].locator).toEqual({ url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa' });
  });

  it('a non-completed row or a read failure yields no start_seconds, never an error', async () => {
    mockRowFindByPk.mockResolvedValue({ id: 'cache-a', status: 'processing' });
    mockSources = [source(`video_${UUID}_001`)];
    expect((await run()).citations[0].locator).not.toHaveProperty('start_seconds');
    resetCitationLocatorCache();
    mockRowFindByPk.mockResolvedValue({ id: 'cache-a', status: 'completed' });
    mockRead.mockRejectedValue(new Error('gcs 503'));
    expect((await run()).citations[0].locator).not.toHaveProperty('start_seconds');
  });

  it('the LRU serves repeated queries without re-reading', async () => {
    mockSources = [source(`video_${UUID}_001`)];
    await run();
    await run();
    expect(mockRead).toHaveBeenCalledTimes(1);
  });

  it('at most 10 object reads per query', async () => {
    const ids = Array.from({ length: 14 }, (_, i) => `cache-${i}`);
    const starts = await segmentStartsFor(ids);
    expect(mockRead).toHaveBeenCalledTimes(10);
    expect(starts.size).toBe(10);
  });

  it(`a slow read is abandoned after ${LOCATOR_TIMEOUT_MS} ms: the answer comes back without start_seconds`, async () => {
    jest.useFakeTimers();
    try {
      mockRead.mockImplementation(() => new Promise(() => undefined));  // never settles
      mockSources = [source(`video_${UUID}_001`)];
      const pending = run();
      await jest.advanceTimersByTimeAsync(LOCATOR_TIMEOUT_MS + 1);
      const { citations } = await pending;
      expect(citations[0].locator).toEqual({ url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa' });
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('issue #13: locators from the persisted message (import-content documents)', () => {
  const WATCH = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
  const header = (title: string, url: string, segment: string, type: string | null = 'youtube') =>
    `Content: ${title}\nURL: ${url}\n${type === null ? '' : `Type: ${type}\n`}Segment: ${segment}\n\n`;
  const BODY = 'the cool thing about these guys is that they have really long trunks';
  // A citation as widgetService fills it from the persisted message: documentId = link || sourceName.
  const persisted = (link: string, snippet: string, extra: Record<string, unknown> = {}) =>
    ({ documentId: link, link, title: `${link.split('/')[1] ?? link}.txt`, relevanceScore: 0.81, snippet, ...extra });

  it('link <index>/content_<uuid>_NNN/<file> + header: source_id, title, url with &t=, start/end, snippet without the header, no cache read', async () => {
    mockSources = [persisted(`cc-u-c-default/content_${UUID}_007/abc123`, header('Me at the zoo', WATCH, '12.3 - 18.0') + BODY)];
    const { citations } = await run();
    expect(citations).toEqual([{
      type: 'video', source_id: UUID, title: 'Me at the zoo', snippet: BODY, score: 0.81,
      locator: { url: `${WATCH}&t=12`, start_seconds: 12.3, end_seconds: 18 },
    }]);
    expect(mockRead).not.toHaveBeenCalled();
    expect(mockRowFindByPk).not.toHaveBeenCalled();
  });

  it('the same from sourceName alone (no link), and with a YouTube-id ref', async () => {
    mockSources = [{ documentId: `content_${UUID}_007.txt`, title: `content_${UUID}_007.txt`, relevanceScore: 0.5,
      snippet: header('Me at the zoo', WATCH, '12.3 - 18.0') + BODY }];
    expect((await run()).citations[0]).toEqual({ type: 'video', source_id: UUID, title: 'Me at the zoo', snippet: BODY, score: 0.5,
      locator: { url: `${WATCH}&t=12`, start_seconds: 12.3, end_seconds: 18 } });

    mockSources = [persisted('cc-u-c-default/content_aaaaaaaaaaa_002/f', header('Old import', 'https://www.youtube.com/watch?v=aaaaaaaaaaa', '61.0 - 120.0') + BODY)];
    expect((await run()).citations[0]).toMatchObject({ source_id: 'aaaaaaaaaaa', title: 'Old import',
      locator: { url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa&t=61', start_seconds: 61, end_seconds: 120 } });
  });

  it('structured fields (chat-copilot P2) win over the header', async () => {
    mockSources = [persisted(`cc-u-c-default/content_${UUID}_007/abc`, header('Header title', WATCH, '12.3 - 18.0') + BODY, {
      memoryDocumentId: `content_${UUID}_004`, contentTitle: 'Structured title', contentUrl: 'https://www.youtube.com/watch?v=zzzzzzzzzzz',
      startSeconds: 40.9, endSeconds: 50,
    })];
    expect((await run()).citations[0]).toEqual({ type: 'video', source_id: UUID, title: 'Structured title', snippet: BODY, score: 0.81,
      locator: { url: 'https://www.youtube.com/watch?v=zzzzzzzzzzz&t=40', start_seconds: 40.9, end_seconds: 50 } });
    expect(mockRead).not.toHaveBeenCalled();
  });

  it('no header (a later partition of a long segment): Video row title, cache start_seconds, &t= from it', async () => {
    mockVideoFindAll.mockResolvedValue([{ ...VIDEO_A, title: 'Row title' }]);
    mockSources = [persisted(`cc-u-c-default/content_${UUID}_007/abc`, BODY)];
    expect((await run()).citations[0]).toEqual({ type: 'video', source_id: UUID, title: 'Row title', snippet: BODY, score: 0.81,
      locator: { url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa&t=423', start_seconds: 7 * 60.5 } });
    expect(mockRead).toHaveBeenCalledTimes(1);
  });

  it('an uploaded document (Type upload, content:// URL): content source id and header title only, no url or timestamps (R4, R7)', async () => {
    const CS = 'c5000000-0000-0000-0000-0000000000c5';
    mockSources = [persisted(`cc-u-c-default/content_${CS}_000/f`, header('Q3 report.pdf', `content://upload/${CS}`, '30.0 - 45.0', 'upload') + 'revenue grew')];
    expect((await run()).citations[0]).toEqual({ type: 'video', source_id: CS, title: 'Q3 report.pdf', snippet: 'revenue grew', score: 0.81,
      locator: {} });
  });

  it('a non-video source with an http URL (Type url) keeps the URL without t= and gets no timestamps, not even from the cache (R7)', async () => {
    mockSources = [persisted(`cc-u-c-default/content_${UUID}_007/abc`, header('A web page', 'https://example.com/page', '12.3 - 18.0', 'url') + 'text')];
    expect((await run()).citations[0]).toEqual({ type: 'video', source_id: UUID, title: 'A web page', snippet: 'text', score: 0.81,
      locator: { url: 'https://example.com/page' } });
    expect(mockRead).not.toHaveBeenCalled();
  });

  it.each(['youtube', 'video_transcript', 'YouTube'])('Type %s is a video source: timestamps and t= kept', async (type) => {
    mockSources = [persisted(`cc-u-c-default/content_${UUID}_007/abc`, header('Me at the zoo', WATCH, '12.3 - 18.0', type) + BODY)];
    expect((await run()).citations[0].locator).toEqual({ url: `${WATCH}&t=12`, start_seconds: 12.3, end_seconds: 18 });
  });

  it('a malformed Segment line: header title and url kept, no start from it, the cache fallback runs', async () => {
    mockSources = [persisted(`cc-u-c-default/content_${UUID}_007/abc`, header('Me at the zoo', WATCH, '12,3 - 18,0') + BODY)];
    expect((await run()).citations[0]).toEqual({ type: 'video', source_id: UUID, title: 'Me at the zoo', snippet: BODY, score: 0.81,
      locator: { url: `${WATCH}&t=423`, start_seconds: 7 * 60.5 } });
    expect(mockRead).toHaveBeenCalledTimes(1);
  });

  it('a three-line header (no Type) and a CRLF header parse the same; an existing t= is replaced', async () => {
    mockSources = [persisted(`cc-u-c-default/content_${UUID}_007/abc`,
      header('Me at the zoo', 'https://youtu.be/jNQXAC9IVRw?t=99', '12.3 - 18.0', null).replace(/\n/g, '\r\n') + BODY)];
    expect((await run()).citations[0]).toMatchObject({ title: 'Me at the zoo', snippet: BODY,
      locator: { url: 'https://youtu.be/jNQXAC9IVRw?t=12', start_seconds: 12.3, end_seconds: 18 } });
  });

  it('a header after a UTF-8 BOM (the import writes one) is parsed and stripped; so is one after whitespace', async () => {
    for (const prefix of ['\ufeff', '\ufeff\n', '  \n']) {
      jest.clearAllMocks();
      mockSources = [persisted(`cc-u-c-default/content_${UUID}_007/abc`, prefix + header('Me at the zoo', WATCH, '12.3 - 18.0') + BODY)];
      expect((await run()).citations[0]).toEqual({ type: 'video', source_id: UUID, title: 'Me at the zoo', snippet: BODY, score: 0.81,
        locator: { url: `${WATCH}&t=12`, start_seconds: 12.3, end_seconds: 18 } });
      expect(mockRead).not.toHaveBeenCalled();
    }
  });

  it('a passage without a header loses only a leading BOM', async () => {
    mockSources = [persisted(`cc-u-c-default/content_${UUID}_007/abc`, `\ufeff${BODY}`)];
    expect((await run()).citations[0].snippet).toBe(BODY);
  });

  it('text that only looks like a header is left alone', async () => {
    mockSources = [persisted(`cc-u-c-default/content_${UUID}_007/abc`, 'Content: is king\nand so on')];
    expect((await run()).citations[0]).toMatchObject({ snippet: 'Content: is king\nand so on' });
  });

  it('dedupes content ids by source_id keeping the best-scored passage and its own header', async () => {
    mockSources = [
      { ...persisted(`cc-u-c-default/content_${UUID}_001/a`, header('Me at the zoo', WATCH, '1.0 - 5.0') + 'low'), relevanceScore: 0.2 },
      { ...persisted(`cc-u-c-default/content_${UUID}_003/b`, header('Me at the zoo', WATCH, '9.6 - 15.0') + 'high'), relevanceScore: 0.9 },
    ];
    const { citations } = await run();
    expect(citations).toHaveLength(1);
    expect(citations[0]).toMatchObject({ snippet: 'high', score: 0.9, locator: { url: `${WATCH}&t=9`, start_seconds: 9.6, end_seconds: 15 } });
  });

  it('parseImportHeader keeps the Type value (for the later type-derivation ruling)', async () => {
    const { parseImportHeader } = await import('../../../../src/services/v1/v1QueryService');
    expect(parseImportHeader(header('T', WATCH, '1.5 - 2.5', 'youtube') + 'x')).toEqual(
      { title: 'T', url: WATCH, sourceType: 'youtube', start: 1.5, end: 2.5, body: 'x' });
    expect(parseImportHeader('plain text')).toBeUndefined();
    expect(parseImportHeader(undefined)).toBeUndefined();
  });
});
