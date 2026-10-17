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
        locator: { url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', start_seconds: 7 * 60.5 } },
      { type: 'video', source_id: 'bbbbbbbbbbb', title: 'T video_bbbbbbbbbbb_012', snippet: 'snip', score: 0.8,
        locator: { url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb' } },
      { type: 'video', source_id: 'some-doc-id', title: 'T some-doc-id', snippet: 'snip', score: 0.4, locator: {} },
    ]);
    expect(mockVideoFindAll).toHaveBeenCalledTimes(1);
    expect(mockVideoFindAll).toHaveBeenCalledWith({
      where: { channelId: 'chan-1', [Op.or]: [{ id: [UUID] }, { youtubeId: ['bbbbbbbbbbb'] }] },
      attributes: ['id', 'youtubeId', 'transcriptCacheId'],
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
    expect(citations).toEqual([expect.objectContaining({ source_id: UUID, locator: { url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', start_seconds: 3 * 60.5 } })]);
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
