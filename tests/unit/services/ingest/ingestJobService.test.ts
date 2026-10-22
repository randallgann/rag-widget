import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { UniqueConstraintError } from 'sequelize';

// ---------------------------------------------------------------------------
// Mocks (jest-mocked models, the style of tests/unit/services/programmaticApiKey/*)
// ---------------------------------------------------------------------------

const tx = { commit: jest.fn(), rollback: jest.fn(), LOCK: { UPDATE: 'UPDATE' } };
jest.mock('../../../../src/config/db', () => ({
  __esModule: true,
  default: { transaction: jest.fn(() => Promise.resolve(tx)) },
}));
jest.mock('../../../../src/config/environment', () => ({
  __esModule: true,
  config: { youtube: { apiKey: 'yt-key' } },
}));
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

let mockRedis: { get: jest.Mock; set: jest.Mock } | null = null;
jest.mock('../../../../src/config/redis', () => ({
  __esModule: true,
  getRedisClient: () => mockRedis,
}));

const IngestJobMock = { findOne: jest.fn(), create: jest.fn(), findByPk: jest.fn(), update: jest.fn() };
jest.mock('../../../../src/db/models/IngestJob', () => ({ __esModule: true, default: IngestJobMock }));
const VideoMock = { findAll: jest.fn(), bulkCreate: jest.fn(), update: jest.fn(), findByPk: jest.fn(), count: jest.fn() };
jest.mock('../../../../src/db/models/Video', () => ({ __esModule: true, default: VideoMock }));
jest.mock('../../../../src/db/models/Channel', () => ({ __esModule: true, default: {} }));
const UserMock = { findByPk: jest.fn() };
jest.mock('../../../../src/db/models/User', () => ({ __esModule: true, default: UserMock }));
const TokenTransactionMock = { findAll: jest.fn() };
jest.mock('../../../../src/db/models/TokenTransaction', () => ({ __esModule: true, default: TokenTransactionMock }));
// jobCredits reads the stale sweep's message prefixes; its own dependencies are not exercised here.
jest.mock('../../../../src/db/models/TranscriptCache', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/services/transcription/transcriptCacheService', () => ({ __esModule: true, transcriptCacheService: {}, WAITING_CACHE_STAGE: 'waiting_cache' }));

const mockDebitUsd = jest.fn();
const mockRefundIngest = jest.fn();
const mockBroadcast = jest.fn(() => Promise.resolve());
jest.mock('../../../../src/services/billing/tokenTrackingService', () => {
  class InsufficientBalanceError extends Error {
    public requiredUsdMicros: number;
    public balanceUsdMicros: number;
    public paymentRequired: boolean;
    constructor(d: { requiredUsdMicros: number; balanceUsdMicros: number; paymentRequired: boolean }) {
      super('insufficient');
      this.name = 'InsufficientBalanceError';
      this.requiredUsdMicros = d.requiredUsdMicros;
      this.balanceUsdMicros = d.balanceUsdMicros;
      this.paymentRequired = d.paymentRequired;
    }
  }
  return {
    __esModule: true,
    InsufficientBalanceError,
    tokenTrackingService: {
      debitUsd: (...a: unknown[]) => mockDebitUsd(...a),
      refundIngest: (...a: unknown[]) => mockRefundIngest(...a),
      broadcastBalanceUpdate: (...a: unknown[]) => mockBroadcast(...(a as [])),
    },
  };
});

const mockCheckIngestBudget = jest.fn();
const mockRecordSpend = jest.fn(() => Promise.resolve());
jest.mock('../../../../src/services/programmaticApiKey/costGovernance', () => ({
  __esModule: true,
  checkIngestBudget: (...a: unknown[]) => mockCheckIngestBudget(...a),
  recordSpendInRedis: (...a: unknown[]) => mockRecordSpend(...(a as [])),
  // Issue #34: the real 402 mapping (Insufficient balance / Spend cap exceeded).
  budgetDenialProblem: (r: { reason?: string; detail?: string; requiredUsdMicros?: number | null; balanceUsdMicros?: number }, ext?: Record<string, unknown>) => {
    const { problems } = jest.requireActual('../../../../src/api/middlewares/problemDetails') as typeof import('../../../../src/api/middlewares/problemDetails');
    return r.reason === 'key_budget_exhausted'
      ? problems.spendCapExceeded(r.detail || 'cap', ext)
      : problems.insufficientBalance({ requiredUsdMicros: r.requiredUsdMicros ?? null, balanceUsdMicros: r.balanceUsdMicros ?? 0 }, ext);
  },
}));

const mockQueue = jest.fn();
jest.mock('../../../../src/services/processing/videoProcessor', () => ({
  __esModule: true,
  videoProcessorService: { queueVideosForProcessing: (...a: unknown[]) => mockQueue(...a) },
}));

// The real parser and error class; only the YouTube-calling resolvers are mocked.
const mockResolveVideos = jest.fn();
const mockResolveChannel = jest.fn();
const mockResolvePlaylist = jest.fn();
jest.mock('../../../../src/services/youtube/urlResolver', () => {
  const actual = jest.requireActual('../../../../src/services/youtube/urlResolver') as Record<string, unknown>;
  return {
    __esModule: true,
    ...actual,
    resolveVideos: (...a: unknown[]) => mockResolveVideos(...a),
    resolveChannel: (...a: unknown[]) => mockResolveChannel(...a),
    resolvePlaylist: (...a: unknown[]) => mockResolvePlaylist(...a),
  };
});

import {
  ingestJobService, limits, microsToUsdString, IngestLimits, newQuoteId, refundLineMicros,
} from '../../../../src/services/ingest/ingestJobService';
import { InsufficientBalanceError } from '../../../../src/services/billing/tokenTrackingService';
import { STALE_IMPORT_MESSAGE_PREFIX, STALE_PROCESSING_MESSAGE_PREFIX } from '../../../../src/services/transcription/staleVideoSweep';
import { UrlResolveError, ResolvedVideo } from '../../../../src/services/youtube/urlResolver';
import { ProblemError } from '../../../../src/api/middlewares/problemDetails';
import type Channel from '../../../../src/db/models/Channel';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const principal = {
  keyId: 'key-1', publicKeyId: 'pub', ownerUserId: 'user-1', scopes: ['write' as const], allChannels: true,
  allowedChannelIds: [], rateLimitPerMinute: 60, budgetUsdMicrosPeriod: null,
};
type Row = Record<string, unknown>;
const collection = { id: 'col-1', userId: 'user-1', kind: 'collection' } as unknown as Channel;

const vid = (id: string, durationSeconds = 600): ResolvedVideo => ({
  videoId: id, title: `T ${id}`, durationSeconds, publishedAt: '2026-01-01T00:00:00Z',
  sourceChannelId: 'UCsrc', sourceChannelTitle: 'Src',
});
const CH = 'https://www.youtube.com/@somechannel';
const CH2 = 'https://www.youtube.com/@another';
const CH3 = 'https://www.youtube.com/@third';
const V = (id: string) => `https://youtu.be/${id}`;

const testLimits = (o: Partial<IngestLimits> = {}): IngestLimits => ({ ...limits({}), ...o });

beforeEach(() => {
  jest.clearAllMocks();
  mockRedis = null;
  mockResolveVideos.mockImplementation((ids: unknown) => Promise.resolve({ videos: (ids as string[]).map(id => vid(id)), rejected: [] }));
  mockResolveChannel.mockImplementation(() => Promise.resolve({ channelId: 'UCx', channelTitle: 'X', videos: [], rejected: [] }));
  mockResolvePlaylist.mockImplementation(() => Promise.resolve({ videos: [], rejected: [] }));
  VideoMock.findAll.mockImplementation(() => Promise.resolve([]));
  UserMock.findByPk.mockImplementation(() => Promise.resolve(null));
  TokenTransactionMock.findAll.mockImplementation(() => Promise.resolve([]));
  mockCheckIngestBudget.mockImplementation(() => Promise.resolve({ allowed: true }));
  IngestJobMock.findOne.mockImplementation(() => Promise.resolve(null));
  IngestJobMock.create.mockImplementation((row: unknown) => Promise.resolve({ id: 'job-1', ...(row as Row) }));
  IngestJobMock.findByPk.mockImplementation(() => Promise.resolve({ id: 'job-1', status: 'processing' }));
  IngestJobMock.update.mockImplementation(() => Promise.resolve([1]));
  // Issue #34: the debit is the job's exact price in micros
  mockDebitUsd.mockImplementation((...a: unknown[]) => Promise.resolve({ usdMicros: a[1] as number, alreadyDebited: false }));
  VideoMock.bulkCreate.mockImplementation((rows: unknown) => Promise.resolve((rows as Row[]).map((r, i) => ({ id: `row-${i}`, ...r }))));
  mockQueue.mockImplementation(() => Promise.resolve(1));
});

// ---------------------------------------------------------------------------

describe('limits', () => {
  it('uses the plan defaults and env overrides; invalid values fall back', () => {
    expect(limits({})).toEqual({
      maxVideoSeconds: 14400, defaultVideosPerChannel: 25, maxVideosPerChannel: 200, maxChannelsPerJob: 10,
      maxVideosPerJob: 500, maxMinutesPerJob: 3000, quoteTtlSeconds: 900,
    });
    expect(limits({ INGEST_MAX_VIDEOS_PER_JOB: '50', INGEST_MAX_CHANNELS_PER_JOB: 'abc', INGEST_QUOTE_TTL_SECONDS: '-1' }))
      .toMatchObject({ maxVideosPerJob: 50, maxChannelsPerJob: 10, quoteTtlSeconds: 900 });
  });
});

describe('microsToUsdString', () => {
  it.each([[1_250_000, '1.25'], [100_000, '0.10'], [1, '0.000001'], [0, '0.00'], [3_000_000, '3.00']])('%s -> %s', (m, s) => {
    expect(microsToUsdString(m)).toBe(s);
  });
});

describe('expandSources', () => {
  it('turns invalid URLs into rejected sources instead of throwing', async () => {
    const out = await ingestJobService.expandSources({ urls: ['https://evil.com/x', 'https://www.youtube.com/c/legacy', V('aaaaaaaaaaa')] }, testLimits());
    expect(out.videos.map(v => v.videoId)).toEqual(['aaaaaaaaaaa']);
    expect(out.rejected).toEqual([
      { source: 'https://evil.com/x', reason: 'unsupported_host' },
      { source: 'https://www.youtube.com/c/legacy', reason: 'unsupported_channel_url' },
    ]);
  });

  it('dedupes videos across sources: explicit videos first, then channels in order', async () => {
    mockResolveChannel.mockImplementation(() => Promise.resolve({
      channelId: 'UCx', channelTitle: 'X', videos: [vid('bbbbbbbbbbb'), vid('aaaaaaaaaaa'), vid('ccccccccccc')], rejected: [],
    }));
    const out = await ingestJobService.expandSources({ url: V('aaaaaaaaaaa'), channel_url: CH }, testLimits());
    expect(out.videos.map(v => v.videoId)).toEqual(['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc']);
    expect(mockResolveVideos).toHaveBeenCalledTimes(1);
  });

  it('passes max_videos_per_channel and the duration cap to the resolver, and routes playlists', async () => {
    await ingestJobService.expandSources(
      { channel_urls: [CH, 'https://www.youtube.com/playlist?list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf'], max_videos_per_channel: 7 },
      testLimits()
    );
    // issue #27: expansion also gets the Shorts filter (on by default) and the optional minimum
    expect(mockResolveChannel).toHaveBeenCalledWith(
      { kind: 'handle', handle: 'somechannel' },
      { apiKey: 'yt-key', maxVideos: 7, maxDurationSeconds: 14400, excludeShorts: true, minDurationSeconds: undefined }
    );
    expect(mockResolvePlaylist).toHaveBeenCalledWith(
      { kind: 'playlist', playlistId: 'PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf' },
      { apiKey: 'yt-key', maxVideos: 7, maxDurationSeconds: 14400, excludeShorts: true, minDurationSeconds: undefined }
    );
  });

  it('caps channels per job: sources past the cap are rejected too_many_channels and never expanded', async () => {
    const out = await ingestJobService.expandSources({ channel_urls: [CH, CH2, CH3] }, testLimits({ maxChannelsPerJob: 2 }));
    expect(mockResolveChannel).toHaveBeenCalledTimes(2);
    // issue #25: the two expanded channels listed nothing, so each says so
    expect(out.rejected).toEqual([
      { source: CH3, reason: 'too_many_channels' },
      { source: CH, reason: 'no_videos' },
      { source: CH2, reason: 'no_videos' },
    ]);
  });

  it('caps videos per job, then minutes per job, dropping from the end', async () => {
    mockResolveChannel.mockImplementation(() => Promise.resolve({
      channelId: 'UCx', channelTitle: 'X',
      videos: [vid('v0000000001', 600), vid('v0000000002', 600), vid('v0000000003', 600), vid('v0000000004', 60)],
      rejected: [],
    }));
    const byVideos = await ingestJobService.expandSources({ channel_url: CH }, testLimits({ maxVideosPerJob: 3 }));
    expect(byVideos.videos.map(v => v.videoId)).toEqual(['v0000000001', 'v0000000002', 'v0000000003']);
    expect(byVideos.rejected).toEqual([{ videoId: 'v0000000004', reason: 'job_video_cap' }]);

    const byMinutes = await ingestJobService.expandSources({ channel_url: CH }, testLimits({ maxMinutesPerJob: 20 }));
    expect(byMinutes.videos.map(v => v.videoId)).toEqual(['v0000000001', 'v0000000002']);
    // the third does not fit; everything after it is dropped too, even the short one
    expect(byMinutes.rejected).toEqual([
      { videoId: 'v0000000003', reason: 'job_minute_cap' },
      { videoId: 'v0000000004', reason: 'job_minute_cap' },
    ]);
  });

  it('keeps per-video rejections from the resolver, once each', async () => {
    mockResolveVideos.mockImplementation(() => Promise.resolve({ videos: [], rejected: [{ videoId: 'ppppppppppp', reason: 'private' }] }));
    mockResolveChannel.mockImplementation(() => Promise.resolve({
      channelId: 'UCx', channelTitle: 'X', videos: [], rejected: [{ videoId: 'ppppppppppp', reason: 'private' }, { videoId: 'lllllllllll', reason: 'live' }],
    }));
    const out = await ingestJobService.expandSources({ url: V('ppppppppppp'), channel_url: CH }, testLimits());
    // issue #25: the channel's listed videos were all rejected, so it also says why it gave none
    expect(out.rejected).toEqual([
      { videoId: 'ppppppppppp', reason: 'private' }, { videoId: 'lllllllllll', reason: 'live' },
      { source: CH, reason: 'no_eligible_videos' },
    ]);
  });

  it('rejects a channel that does not exist as a source', async () => {
    mockResolveChannel.mockImplementation(() => Promise.reject(new UrlResolveError('channel_not_found', 'nope')));
    const out = await ingestJobService.expandSources({ channel_url: CH, url: V('aaaaaaaaaaa') }, testLimits());
    expect(out.rejected).toEqual([{ source: CH, reason: 'channel_not_found' }]);
    expect(out.videos).toHaveLength(1);
  });

  it('turns a YouTube outage into a 503 problem (never a partial expansion)', async () => {
    mockResolveChannel.mockImplementation(() => Promise.reject(new UrlResolveError('youtube_unavailable', 'HTTP 503')));
    const err = await ingestJobService.expandSources({ channel_url: CH }, testLimits()).catch(e => e);
    expect(err).toBeInstanceOf(ProblemError);
    expect(err).toMatchObject({ status: 503 });
  });

  it.each([
    [{}, 'no source'],
    [{ url: '   ' }, 'blank source'],
    [{ url: V('aaaaaaaaaaa'), quality: 'premium' }, 'bad quality'],
    [{ channel_url: CH, max_videos_per_channel: 0 }, 'per-channel 0'],
    [{ channel_url: CH, max_videos_per_channel: 201 }, 'per-channel over max'],
  ])('rejects a malformed request with 400 (%#: %s)', async (input: unknown, _label: string) => {
    await expect(ingestJobService.expandSources(input as never, testLimits())).rejects.toMatchObject({ status: 400 });
  });
});

describe('quote', () => {
  beforeEach(() => {
    mockResolveVideos.mockImplementation(() => Promise.resolve({ videos: [vid('aaaaaaaaaaa', 600), vid('bbbbbbbbbbb', 61)], rejected: [] }));
  });

  it('prices new videos, lists ones already in the collection as free, and caches the expansion', async () => {
    mockRedis = { get: jest.fn(), set: jest.fn(() => Promise.resolve('OK')) };
    VideoMock.findAll.mockImplementation(() => Promise.resolve([{ youtubeId: 'bbbbbbbbbbb' }]));

    const q = await ingestJobService.quote(principal, collection, { urls: [V('aaaaaaaaaaa'), V('bbbbbbbbbbb')] });

    expect(q).toMatchObject({
      videos_accepted: 1, videos_already_in_collection: 1, videos_rejected: 0,
      billed_minutes: 10, price_usd_micros: 100_000, price_usd: '0.10',
    });
    expect(q.quote_id).toMatch(/^qt_[A-Za-z0-9]{24}$/);
    expect(q.expires_at).not.toBeNull();
    const [key, json, ex, ttl] = mockRedis.set.mock.calls[0] as [string, string, string, number];
    expect(key).toBe(`v1:quote:key-1:${q.quote_id}`);
    expect([ex, ttl]).toEqual(['EX', 900]);
    expect(JSON.parse(json)).toMatchObject({ keyId: 'key-1', userId: 'user-1', channelId: 'col-1', quality: 'standard' });
    expect(VideoMock.findAll).toHaveBeenCalledWith({ where: { channelId: 'col-1', youtubeId: ['aaaaaaaaaaa', 'bbbbbbbbbbb'] }, attributes: ['youtubeId'] });
  });

  it('still prices with quote_id null when Redis is down or not configured', async () => {
    const noRedis = await ingestJobService.quote(principal, collection, { url: V('aaaaaaaaaaa') });
    expect(noRedis.quote_id).toBeNull();
    expect(noRedis.expires_at).toBeNull();

    mockRedis = { get: jest.fn(), set: jest.fn(() => Promise.reject(new Error('ECONNREFUSED'))) };
    const failing = await ingestJobService.quote(principal, collection, { url: V('aaaaaaaaaaa') });
    expect(failing.quote_id).toBeNull();
    expect(failing.price_usd_micros).toBe(120_000);
  });

  it('prices whisper at the whisper rate', async () => {
    const q = await ingestJobService.quote(principal, collection, { url: V('aaaaaaaaaaa'), quality: 'whisper' });
    expect(q.price_usd_micros).toBe(12 * 30_000);
  });

  it('Issue #16 rate card: a 40-minute talk quotes $0.40 standard, $1.20 whisper (the transcript cache is not a pricing input)', async () => {
    mockResolveVideos.mockImplementation(() => Promise.resolve({ videos: [vid('aaaaaaaaaaa', 2400)], rejected: [] }));
    const standard = await ingestJobService.quote(principal, null, { url: V('aaaaaaaaaaa') });
    expect(standard).toMatchObject({ billed_minutes: 40, price_usd_micros: 400_000, price_usd: '0.40' });
    const whisper = await ingestJobService.quote(principal, null, { url: V('aaaaaaaaaaa'), quality: 'whisper' });
    expect(whisper).toMatchObject({ billed_minutes: 40, price_usd_micros: 1_200_000, price_usd: '1.20' });
  });
});

describe('accept', () => {
  const cached = (o: Record<string, unknown> = {}) => JSON.stringify({
    keyId: 'key-1', userId: 'user-1', channelId: 'col-1', quality: 'standard', language: 'en',
    videos: [vid('aaaaaaaaaaa', 600), vid('bbbbbbbbbbb', 1200)], rejected: [{ videoId: 'ppppppppppp', reason: 'private' }],
    pricing: { standardUsdPerMinMicros: 100_000, whisperUsdPerMinMicros: 250_000, queryUsdMicros: 50_000, publicQueryUsdMicros: 20_000 }, ...o,
  });

  it('happy path from a cached quote: one transaction with job + debit + videos, then queue each', async () => {
    mockRedis = { get: jest.fn(() => Promise.resolve(cached())), set: jest.fn() };

    const job = await ingestJobService.accept(principal, collection, { quote_id: 'qt_abc' }, 'idem-1');

    expect(mockResolveVideos).not.toHaveBeenCalled(); // no YouTube call on a cache hit
    expect(mockRedis.get).toHaveBeenCalledWith('v1:quote:key-1:qt_abc');
    expect(mockCheckIngestBudget).toHaveBeenCalledWith(principal, 3_000_000);
    expect(IngestJobMock.create).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-1', channelId: 'col-1', status: 'queued', quality: 'standard', language: 'en',
      videosRequested: 3, videosAccepted: 2, videosRejected: 1, billedMinutes: 30, priceUsdMicros: 3_000_000,
      apiKeyId: 'key-1', quoteId: 'qt_abc', idempotencyKey: 'idem-1',
    }), { transaction: tx });
    expect(mockDebitUsd).toHaveBeenCalledWith('user-1', 3_000_000, expect.stringContaining('ingest:job-1'), 'key-1', 'job-1', tx);
    const [rows, opts] = VideoMock.bulkCreate.mock.calls[0] as [Row[], Row];
    expect(opts).toMatchObject({ transaction: tx });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      youtubeId: 'aaaaaaaaaaa', channelId: 'col-1', ingestJobId: 'job-1', processingStatus: 'pending',
      selectedForProcessing: true, durationSeconds: 600, duration: 'PT600S', sourceYoutubeChannelId: 'UCsrc', language: 'en',
    });
    expect(tx.commit).toHaveBeenCalled();
    expect(tx.rollback).not.toHaveBeenCalled();
    expect(mockRecordSpend).toHaveBeenCalledWith('key-1', 3_000_000);
    expect(IngestJobMock.update).toHaveBeenCalledWith({ status: 'processing' }, { where: { id: 'job-1', status: 'queued' } });
    expect(mockQueue.mock.calls).toEqual([[['row-0']], [['row-1']]]);
    expect(job).toMatchObject({ id: 'job-1' });
  });

  it('re-checks what is already in the collection at accept time (never re-creates, never charges)', async () => {
    mockRedis = { get: jest.fn(() => Promise.resolve(cached())), set: jest.fn() };
    VideoMock.findAll.mockImplementation(() => Promise.resolve([{ youtubeId: 'bbbbbbbbbbb' }]));

    await ingestJobService.accept(principal, collection, { quote_id: 'qt_abc' });

    expect(mockCheckIngestBudget).toHaveBeenCalledWith(principal, 1_000_000);
    expect((VideoMock.bulkCreate.mock.calls[0][0] as Row[]).map(r => r.youtubeId)).toEqual(['aaaaaaaaaaa']);
  });

  describe('honours the cached quote price, never the live rate (finding 3)', () => {
    const saved = process.env.PRICE_INGEST_STANDARD_USD_PER_MIN;
    afterEach(() => {
      if (saved === undefined) delete process.env.PRICE_INGEST_STANDARD_USD_PER_MIN;
      else process.env.PRICE_INGEST_STANDARD_USD_PER_MIN = saved;
    });

    it('quote at $0.10/min -> price config changes to $0.25 -> accept charges the quoted $0.10', async () => {
      const store = new Map<string, string>();
      mockRedis = {
        get: jest.fn((k: unknown) => Promise.resolve(store.get(k as string) ?? null)),
        set: jest.fn((k: unknown, v: unknown) => { store.set(k as string, v as string); return Promise.resolve('OK'); }),
      };
      mockResolveVideos.mockImplementation(() => Promise.resolve({ videos: [vid('aaaaaaaaaaa', 60), vid('bbbbbbbbbbb', 120)], rejected: [] }));
      process.env.PRICE_INGEST_STANDARD_USD_PER_MIN = '0.10';

      const q = await ingestJobService.quote(principal, collection, { urls: [V('aaaaaaaaaaa'), V('bbbbbbbbbbb')] });
      expect(q.price_usd_micros).toBe(300_000); // 3 min x $0.10

      process.env.PRICE_INGEST_STANDARD_USD_PER_MIN = '0.25';
      // ... and meanwhile one of the two videos was added to the collection
      VideoMock.findAll.mockImplementation(() => Promise.resolve([{ youtubeId: 'bbbbbbbbbbb' }]));

      await ingestJobService.accept(principal, collection, { quote_id: q.quote_id as string });

      expect(mockResolveVideos).toHaveBeenCalledTimes(1); // only the quote expanded
      // 1 remaining minute at the QUOTED $0.10, not the live $0.25
      expect(mockCheckIngestBudget).toHaveBeenCalledWith(principal, 100_000);
      expect(mockDebitUsd).toHaveBeenCalledWith('user-1', 100_000, expect.any(String), 'key-1', 'job-1', tx);
      expect(IngestJobMock.create).toHaveBeenCalledWith(
        expect.objectContaining({ priceUsdMicros: 100_000, billedMinutes: 1 }), { transaction: tx });
    });

    it('a fresh expansion (no usable quote) is priced at the live rate', async () => {
      process.env.PRICE_INGEST_STANDARD_USD_PER_MIN = '0.25';
      mockResolveVideos.mockImplementation(() => Promise.resolve({ videos: [vid('aaaaaaaaaaa', 60)], rejected: [] }));
      await ingestJobService.accept(principal, collection, { url: V('aaaaaaaaaaa') });
      expect(mockDebitUsd).toHaveBeenCalledWith('user-1', 250_000, expect.any(String), 'key-1', 'job-1', tx);
    });

    it('a cached quote without its price list is not honoured blindly: re-expand from sources', async () => {
      mockRedis = { get: jest.fn(() => Promise.resolve(cached({ pricing: undefined }))), set: jest.fn() };
      await ingestJobService.accept(principal, collection, { quote_id: 'qt_abc', url: V('aaaaaaaaaaa') });
      expect(mockResolveVideos).toHaveBeenCalled();
    });
  });

  it('402 with the quote in the body when the budget check denies, and persists nothing', async () => {
    mockRedis = { get: jest.fn(() => Promise.resolve(cached())), set: jest.fn() };
    mockCheckIngestBudget.mockImplementation(() => Promise.resolve({
      allowed: false, reason: 'wallet_exhausted', requiredUsdMicros: 3_000_000, balanceUsdMicros: 2_990_000,
    }));

    const err = await ingestJobService.accept(principal, collection, { quote_id: 'qt_abc' }).catch(e => e);

    expect(err).toBeInstanceOf(ProblemError);
    expect(err).toMatchObject({
      status: 402, title: 'Insufficient balance', detail: 'This costs $3.00; your balance is $2.99.',
      extensions: { quote_id: 'qt_abc', price_usd: '3.00', price_usd_micros: 3_000_000, billed_minutes: 30, balance_usd: '2.99' },
    });
    expect(IngestJobMock.create).not.toHaveBeenCalled();
    expect(mockDebitUsd).not.toHaveBeenCalled();
    expect(VideoMock.bulkCreate).not.toHaveBeenCalled();
    expect(mockQueue).not.toHaveBeenCalled();
  });

  it('402 and a full rollback when the wallet debit itself is short (race after the check)', async () => {
    mockRedis = { get: jest.fn(() => Promise.resolve(cached())), set: jest.fn() };
    mockDebitUsd.mockImplementation(() => Promise.reject(new InsufficientBalanceError({ requiredUsdMicros: 3_000_000, balanceUsdMicros: 10, paymentRequired: false })));

    const err = await ingestJobService.accept(principal, collection, { quote_id: 'qt_abc' }).catch(e => e);

    expect(err).toMatchObject({ status: 402, title: 'Insufficient balance', detail: 'This costs $3.00; your balance is $0.00.' });
    expect(tx.rollback).toHaveBeenCalled();
    expect(tx.commit).not.toHaveBeenCalled();
    expect(VideoMock.bulkCreate).not.toHaveBeenCalled();
    expect(mockQueue).not.toHaveBeenCalled();
    expect(mockRecordSpend).not.toHaveBeenCalled();
  });

  it('returns the existing job for a repeated idempotency key, touching nothing', async () => {
    const prior = { id: 'job-0', status: 'processing' };
    IngestJobMock.findOne.mockImplementation(() => Promise.resolve(prior));

    const job = await ingestJobService.accept(principal, collection, { url: V('aaaaaaaaaaa') }, 'idem-1');

    expect(job).toBe(prior);
    expect(IngestJobMock.findOne).toHaveBeenCalledWith({ where: { userId: 'user-1', idempotencyKey: 'idem-1' } });
    expect(mockResolveVideos).not.toHaveBeenCalled();
    expect(mockDebitUsd).not.toHaveBeenCalled();
  });

  it('returns the winner when it loses an idempotency race on the unique index', async () => {
    const winner = { id: 'job-w' };
    IngestJobMock.findOne
      .mockImplementationOnce(() => Promise.resolve(null))
      .mockImplementationOnce(() => Promise.resolve(winner));
    IngestJobMock.create.mockImplementation(() => Promise.reject(new UniqueConstraintError({ errors: [] } as never)));

    const job = await ingestJobService.accept(principal, collection, { url: V('aaaaaaaaaaa') }, 'idem-1');

    expect(job).toBe(winner);
    expect(tx.rollback).toHaveBeenCalled();
    expect(mockQueue).not.toHaveBeenCalled();
  });

  it('re-expands from the sources when the quote is unknown, expired or for another collection', async () => {
    mockRedis = { get: jest.fn(() => Promise.resolve(cached({ channelId: 'other' }))), set: jest.fn() };

    await ingestJobService.accept(principal, collection, { quote_id: 'qt_abc', url: V('aaaaaaaaaaa') });

    expect(mockResolveVideos).toHaveBeenCalled();
    expect(mockCheckIngestBudget).toHaveBeenCalledWith(principal, 100_000);
  });

  it('400 for an unknown quote_id with no sources to fall back on', async () => {
    mockRedis = { get: jest.fn(() => Promise.resolve(null)), set: jest.fn() };
    await expect(ingestJobService.accept(principal, collection, { quote_id: 'qt_gone' })).rejects.toMatchObject({ status: 400 });
    expect(IngestJobMock.create).not.toHaveBeenCalled();
  });

  it('a video that fails to queue is marked failed and goes through the refund path', async () => {
    mockRedis = { get: jest.fn(() => Promise.resolve(cached())), set: jest.fn() };
    mockQueue
      .mockImplementationOnce(() => Promise.resolve(1))
      .mockImplementationOnce(() => Promise.reject(new Error('pubsub down')));
    const terminal = jest.spyOn(ingestJobService, 'onVideoTerminal').mockImplementation(() => Promise.resolve());

    await ingestJobService.accept(principal, collection, { quote_id: 'qt_abc' });

    expect(VideoMock.update).toHaveBeenCalledWith(
      { processingStatus: 'failed', processingError: expect.stringContaining('pubsub down') },
      { where: { id: 'row-1' } }
    );
    expect(terminal).toHaveBeenCalledWith('row-1', 'failed', expect.stringContaining('pubsub down'));
    expect(terminal).toHaveBeenCalledTimes(1);
    terminal.mockRestore();
  });

  it('a refund failure after commit is logged, never thrown at the caller', async () => {
    mockRedis = { get: jest.fn(() => Promise.resolve(cached())), set: jest.fn() };
    mockQueue.mockImplementation(() => Promise.resolve(0));
    const terminal = jest.spyOn(ingestJobService, 'onVideoTerminal').mockImplementation(() => Promise.reject(new Error('db gone')));

    await expect(ingestJobService.accept(principal, collection, { quote_id: 'qt_abc' })).resolves.toBeDefined();
    terminal.mockRestore();
  });

  it('settles at once with no charge when every video is already in the collection', async () => {
    mockRedis = { get: jest.fn(() => Promise.resolve(cached())), set: jest.fn() };
    VideoMock.findAll.mockImplementation(() => Promise.resolve([{ youtubeId: 'aaaaaaaaaaa' }, { youtubeId: 'bbbbbbbbbbb' }]));

    await ingestJobService.accept(principal, collection, { quote_id: 'qt_abc' });

    expect(IngestJobMock.create).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed', videosAccepted: 0, priceUsdMicros: 0 }), { transaction: tx });
    expect(mockCheckIngestBudget).not.toHaveBeenCalled();
    expect(mockDebitUsd).not.toHaveBeenCalled();
    expect(mockQueue).not.toHaveBeenCalled();
  });

  it('settles as failed with no charge when every video was rejected', async () => {
    mockResolveVideos.mockImplementation(() => Promise.resolve({ videos: [], rejected: [{ videoId: 'ppppppppppp', reason: 'private' }] }));

    await ingestJobService.accept(principal, collection, { url: V('ppppppppppp') });

    expect(IngestJobMock.create).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', videosAccepted: 0 }), { transaction: tx });
    expect(mockDebitUsd).not.toHaveBeenCalled();
  });

  it('403 when the collection belongs to someone else', async () => {
    await expect(ingestJobService.accept(principal, { id: 'col-1', userId: 'intruder' } as unknown as Channel, { url: V('aaaaaaaaaaa') }))
      .rejects.toMatchObject({ status: 403 });
  });
});

describe('quotes before a collection exists (T1-P3 ruling 3)', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    mockRedis = {
      get: jest.fn((k: unknown) => Promise.resolve(store.get(k as string) ?? null)),
      set: jest.fn((k: unknown, v: unknown) => { store.set(k as string, v as string); return Promise.resolve('OK'); }),
    };
    mockResolveVideos.mockImplementation(() => Promise.resolve({ videos: [vid('aaaaaaaaaaa', 600), vid('bbbbbbbbbbb', 1200)], rejected: [] }));
  });

  it('quote(principal, null, input): nothing is "already in the collection" and the cache holds channelId null', async () => {
    const q = await ingestJobService.quote(principal, null, { urls: [V('aaaaaaaaaaa'), V('bbbbbbbbbbb')] });

    expect(VideoMock.findAll).not.toHaveBeenCalled();
    expect(q).toMatchObject({ videos_accepted: 2, videos_already_in_collection: 0, price_usd_micros: 300_000 });
    expect(JSON.parse(store.get(`v1:quote:key-1:${q.quote_id}`) as string)).toMatchObject({ channelId: null, userId: 'user-1' });
  });

  it('accept consumes a collection-less quote into a collection the owner holds, without re-expanding', async () => {
    const q = await ingestJobService.quote(principal, null, { urls: [V('aaaaaaaaaaa'), V('bbbbbbbbbbb')] });

    await ingestJobService.accept(principal, collection, { quote_id: q.quote_id as string });

    expect(mockResolveVideos).toHaveBeenCalledTimes(1); // only the quote expanded
    expect(mockDebitUsd).toHaveBeenCalledWith('user-1', 300_000, expect.any(String), 'key-1', 'job-1', tx);
    expect(IngestJobMock.create).toHaveBeenCalledWith(expect.objectContaining({ channelId: 'col-1', quoteId: q.quote_id }), { transaction: tx });
  });

  it('a quote made FOR one collection is still not accepted into another', async () => {
    const q = await ingestJobService.quote(principal, { id: 'col-other', userId: 'user-1' } as unknown as Channel, { url: V('aaaaaaaaaaa') });
    await expect(ingestJobService.accept(principal, collection, { quote_id: q.quote_id as string }))
      .rejects.toMatchObject({ status: 400 }); // unknown/expired for THIS collection, and no sources to fall back on
    expect(mockDebitUsd).not.toHaveBeenCalled();
  });

  it('lead: consumed into a collection already holding a quoted video, it charges LESS than the quote, never more', async () => {
    const q = await ingestJobService.quote(principal, null, { urls: [V('aaaaaaaaaaa'), V('bbbbbbbbbbb')] });
    VideoMock.findAll.mockImplementation(() => Promise.resolve([{ youtubeId: 'bbbbbbbbbbb' }]));

    await ingestJobService.accept(principal, collection, { quote_id: q.quote_id as string });

    const charged = (mockDebitUsd.mock.calls[0] as unknown[])[1] as number;
    expect(charged).toBe(100_000); // only a's 10 minutes; b is already there
    expect(charged).toBeLessThanOrEqual(q.price_usd_micros);
    expect((VideoMock.bulkCreate.mock.calls[0][0] as Row[]).map(r => r.youtubeId)).toEqual(['aaaaaaaaaaa']);
  });
});

describe('onVideoTerminal', () => {
  // Job: 3 videos accepted, 6 billed minutes for $0.60 -> its own rate is $0.10/min.
  const makeJob = (o: Record<string, unknown> = {}) => {
    const job: Row & { save?: jest.Mock } = {
      id: 'job-1', userId: 'user-1', status: 'processing', quality: 'standard', videosAccepted: 3,
      videosCompleted: 0, videosFailed: 0, billedMinutes: 6, priceUsdMicros: '600000', creditedUsdMicros: '0',
      completedAt: null, error: null, ...o,
    };
    job.save = jest.fn(() => Promise.resolve(job));
    IngestJobMock.findByPk.mockImplementation(() => Promise.resolve(job));
    return job;
  };
  const counts = (completed: number, failed: number) =>
    VideoMock.count.mockImplementation((q: unknown) =>
      Promise.resolve((q as { where: Row }).where.processingStatus === 'completed' ? completed : failed));

  beforeEach(() => {
    VideoMock.findByPk.mockImplementation(() => Promise.resolve({ id: 'vid-1', ingestJobId: 'job-1', durationSeconds: 61 }));
    mockRefundIngest.mockImplementation((...a: unknown[]) => Promise.resolve({ usdMicros: a[1] as number, tokenTransactionId: 'tt' }));
  });

  it('ignores videos that are not part of an ingest job', async () => {
    VideoMock.findByPk.mockImplementation(() => Promise.resolve({ id: 'vid-1', ingestJobId: null }));
    await ingestJobService.onVideoTerminal('vid-1', 'completed');
    expect(IngestJobMock.findByPk).not.toHaveBeenCalled();
  });

  it('locks the job row inside a transaction', async () => {
    makeJob();
    counts(1, 0);
    await ingestJobService.onVideoTerminal('vid-1', 'completed');
    expect(IngestJobMock.findByPk).toHaveBeenCalledWith('job-1', { transaction: tx, lock: 'UPDATE' });
    expect(tx.commit).toHaveBeenCalled();
  });

  it.each([
    [3, 0, 'completed', true],
    [2, 1, 'partial', true],
    [0, 3, 'failed', true],
    [1, 0, 'processing', false],
    [1, 1, 'processing', false],
  ])('completed=%s failed=%s of 3 -> %s', async (completed, failed, status, settled) => {
    const job = makeJob();
    counts(completed, failed);

    await ingestJobService.onVideoTerminal('vid-1', 'completed');

    expect(job.status).toBe(status);
    expect(job.videosCompleted).toBe(completed);
    expect(job.videosFailed).toBe(failed);
    expect(job.completedAt !== null).toBe(settled);
    expect(job.save).toHaveBeenCalledWith({ transaction: tx });
  });

  it("refunds a failed video at the JOB's rate and records the credit", async () => {
    const job = makeJob();
    counts(0, 1);

    await ingestJobService.onVideoTerminal('vid-1', 'failed', 'transcriptor crashed');

    // 61 s -> 2 billable minutes x $0.10 = 200_000 micros
    expect(mockRefundIngest).toHaveBeenCalledWith('user-1', 200_000, 'job-1', 'vid-1', tx);
    expect(job.creditedUsdMicros).toBe(200_000);
    expect(job.error).toBe('transcriptor crashed');
    expect(mockBroadcast).toHaveBeenCalledWith('user-1');
  });

  it('#34 R22: refunds the job the failure was pinned to, never a job claimed since', async () => {
    makeJob({ id: 'job-A' });
    counts(0, 1);
    // The video was claimed by job-B after the failure of job-A's attempt was written.
    VideoMock.findByPk.mockImplementation(() => Promise.resolve({ id: 'vid-1', ingestJobId: 'job-B', durationSeconds: 61 }));

    await ingestJobService.onVideoTerminal('vid-1', 'failed', 'yt-dlp 403', { ingestJobId: 'job-A' });

    expect(IngestJobMock.findByPk).toHaveBeenCalledWith('job-A', { transaction: tx, lock: 'UPDATE' });
    expect(mockRefundIngest).toHaveBeenCalledWith('user-1', 200_000, 'job-A', 'vid-1', tx);
  });

  it('#34 R22: an unattributed failure (refund: false) recounts the job without a refund', async () => {
    const job = makeJob();
    counts(0, 1);
    await ingestJobService.onVideoTerminal('vid-1', 'failed', 'no stamp', { refund: false });
    expect(mockRefundIngest).not.toHaveBeenCalled();
    expect(job.videosFailed).toBe(1);
  });

  it('refunds exactly once when the same failure is reported twice', async () => {
    const job = makeJob();
    counts(0, 1);
    mockRefundIngest
      .mockImplementationOnce((...a: unknown[]) => Promise.resolve({ usdMicros: a[1] as number, tokenTransactionId: 'tt' }))
      .mockImplementationOnce(() => Promise.resolve(null)); // second call: already refunded

    await ingestJobService.onVideoTerminal('vid-1', 'failed');
    await ingestJobService.onVideoTerminal('vid-1', 'failed');

    expect(job.creditedUsdMicros).toBe(200_000);
    expect(job.videosFailed).toBe(1); // recounted, not incremented twice
  });

  it('a repeated completion does not double-count', async () => {
    const job = makeJob();
    counts(1, 0);

    await ingestJobService.onVideoTerminal('vid-1', 'completed');
    await ingestJobService.onVideoTerminal('vid-1', 'completed');

    expect(job.videosCompleted).toBe(1);
    expect(mockRefundIngest).not.toHaveBeenCalled();
  });

  it('rolls back and rethrows on a database error (the sinks catch it)', async () => {
    makeJob();
    VideoMock.count.mockImplementation(() => Promise.reject(new Error('db down')));
    await expect(ingestJobService.onVideoTerminal('vid-1', 'completed')).rejects.toThrow('db down');
    expect(tx.rollback).toHaveBeenCalled();
  });
});

describe('getJob', () => {
  it("returns only the principal's own jobs", async () => {
    IngestJobMock.findByPk.mockImplementation(() => Promise.resolve({ id: 'job-1', userId: 'user-1' }));
    expect(await ingestJobService.getJob(principal, 'job-1')).toMatchObject({ id: 'job-1' });

    IngestJobMock.findByPk.mockImplementation(() => Promise.resolve({ id: 'job-2', userId: 'someone-else' }));
    expect(await ingestJobService.getJob(principal, 'job-2')).toBeNull();
  });
  it('a channel-scoped principal (a collection token, T3) reads only the jobs of its collections', async () => {
    const token = {
      ...principal, authMode: 'x402' as const, keyId: 'ct', publicKeyId: 'ct', scopes: ['read' as const],
      allChannels: false, allowedChannelIds: ['col-1'],
    };
    IngestJobMock.findByPk.mockImplementation(() => Promise.resolve({ id: 'job-1', userId: 'user-1', channelId: 'col-1' }));
    expect(await ingestJobService.getJob(token, 'job-1')).toMatchObject({ id: 'job-1' });

    // the same owner's job in another collection is as invisible as a stranger's
    IngestJobMock.findByPk.mockImplementation(() => Promise.resolve({ id: 'job-3', userId: 'user-1', channelId: 'col-2' }));
    expect(await ingestJobService.getJob(token, 'job-3')).toBeNull();
  });
});

describe('x402 quotes (T3-P2, ruling R10)', () => {
  const x402 = {
    authMode: 'x402' as const, keyId: 'x402', publicKeyId: 'x402', ownerUserId: '', scopes: ['write' as const],
    allChannels: true, allowedChannelIds: [], rateLimitPerMinute: 30, budgetUsdMicrosPeriod: null,
  };
  const payer = { ...x402, ownerUserId: 'payer-1' };
  const payerCollection = { id: 'col-p', userId: 'payer-1', kind: 'collection' } as unknown as Channel;
  const cachedX402 = (o: Record<string, unknown> = {}) => JSON.stringify({
    keyId: 'x402', userId: null, channelId: null, quality: 'standard', language: null,
    videos: [vid('aaaaaaaaaaa', 600)], rejected: [],
    pricing: { standardUsdPerMinMicros: 100_000, whisperUsdPerMinMicros: 250_000, queryUsdMicros: 50_000, publicQueryUsdMicros: 20_000 }, ...o,
  });

  beforeEach(() => {
    mockResolveVideos.mockImplementation(() => Promise.resolve({ videos: [vid('aaaaaaaaaaa', 600)], rejected: [] }));
  });

  it('an unpaid x402 quote is cached under the x402 sentinel with userId null (no payer yet)', async () => {
    mockRedis = { get: jest.fn(), set: jest.fn(() => Promise.resolve('OK')) };
    const q = await ingestJobService.quote(x402, null, { url: V('aaaaaaaaaaa') });
    const [key, json] = mockRedis.set.mock.calls[0] as [string, string];
    expect(key).toBe(`v1:quote:x402:${q.quote_id}`);
    expect(JSON.parse(json)).toMatchObject({ keyId: 'x402', userId: null, channelId: null });
  });

  it('an x402 principal (the payer, P3) can accept an ownerless x402 quote: no re-expansion', async () => {
    mockRedis = { get: jest.fn(() => Promise.resolve(cachedX402())), set: jest.fn() };
    await ingestJobService.accept(payer, payerCollection, { quote_id: 'qt_x' });
    expect(mockRedis.get).toHaveBeenCalledWith('v1:quote:x402:qt_x');
    expect(mockResolveVideos).not.toHaveBeenCalled();
    expect(mockCheckIngestBudget).toHaveBeenCalledWith(payer, 1_000_000);
  });

  it('a keyed principal can never use an ownerless quote, even one placed under its own key id', async () => {
    mockRedis = { get: jest.fn(() => Promise.resolve(cachedX402({ keyId: 'key-1' }))), set: jest.fn() };
    await expect(ingestJobService.accept(principal, collection, { quote_id: 'qt_x' })).rejects.toMatchObject({ status: 400 });
    expect(IngestJobMock.create).not.toHaveBeenCalled();
  });

  it("an x402 principal cannot use a keyed caller's quote (owned, or under another key id)", async () => {
    mockRedis = { get: jest.fn(() => Promise.resolve(cachedX402({ userId: 'user-1' }))), set: jest.fn() };
    await expect(ingestJobService.accept(payer, payerCollection, { quote_id: 'qt_k' })).rejects.toMatchObject({ status: 400 });
    expect(IngestJobMock.create).not.toHaveBeenCalled();
  });

  it('keyed quotes are unchanged: stored with the owner, readable by that owner', async () => {
    mockRedis = { get: jest.fn(), set: jest.fn(() => Promise.resolve('OK')) };
    await ingestJobService.quote(principal, collection, { url: V('aaaaaaaaaaa') });
    expect(JSON.parse((mockRedis.set.mock.calls[0] as [string, string])[1])).toMatchObject({ keyId: 'key-1', userId: 'user-1' });
  });

  describe('consumeQuote / restoreQuote (atomic Redis scripts, T3-P3 R10)', () => {
    /** A tiny Redis: each script's effect on the two keys (value + TTL), applied atomically per call. */
    function scriptRedis() {
      const store = new Map<string, { v: string; ttl: number }>([['v1:quote:x402:qt_x', { v: '{"q":1}', ttl: 600_000 }]]);
      const evalFn = jest.fn(async (lua: string, _n: number, quoteKey: string, usedKey: string, claim: string) => {
        if (lua.includes("redis.call('GET', KEYS[1])")) { // consume
          const q = store.get(quoteKey);
          if (!q) return 0;
          store.delete(quoteKey);
          store.set(usedKey, { v: `${claim}|${q.v}`, ttl: q.ttl });
          return 1;
        }
        const m = store.get(usedKey); // restore
        if (!m || !m.v.startsWith(`${claim}|`)) return 0;
        store.delete(usedKey);
        store.set(quoteKey, { v: m.v.slice(claim.length + 1), ttl: m.ttl });
        return 1;
      });
      return { store, redis: { get: jest.fn(async (k: string) => store.get(k)?.v ?? null), set: jest.fn(), eval: evalFn } };
    }

    it('consume: true exactly once, also concurrently; the marker holds the claim and keeps the TTL', async () => {
      const { store, redis } = scriptRedis();
      mockRedis = redis as unknown as typeof mockRedis;
      const results = await Promise.all(['c1', 'c2', 'c3', 'c4'].map(c => ingestJobService.consumeQuote(payer, 'qt_x', c)));
      expect(results.filter(Boolean)).toHaveLength(1);
      const winner = ['c1', 'c2', 'c3', 'c4'][results.indexOf(true)];
      expect(store.get('v1:quote-used:x402:qt_x')).toEqual({ v: `${winner}|{"q":1}`, ttl: 600_000 });
      expect(store.has('v1:quote:x402:qt_x')).toBe(false);
      const [, n, quoteKey, usedKey] = redis.eval.mock.calls[0] as unknown as [string, number, string, string];
      expect([n, quoteKey, usedKey]).toEqual([2, 'v1:quote:x402:qt_x', 'v1:quote-used:x402:qt_x']);
    });

    it('restore by the claim: the same quote, same TTL, is spendable again; a second restore is a no-op', async () => {
      const { store, redis } = scriptRedis();
      mockRedis = redis as unknown as typeof mockRedis;
      await ingestJobService.consumeQuote(payer, 'qt_x', 'pay-1');
      expect(await ingestJobService.restoreQuote(payer, 'qt_x', 'pay-1')).toBe(true);
      expect(store.get('v1:quote:x402:qt_x')).toEqual({ v: '{"q":1}', ttl: 600_000 });
      expect(store.has('v1:quote-used:x402:qt_x')).toBe(false);
      expect(await ingestJobService.restoreQuote(payer, 'qt_x', 'pay-1')).toBe(false);
      expect(await ingestJobService.consumeQuote(payer, 'qt_x', 'pay-2')).toBe(true);
    });

    it('restore by another claim never reopens a quote someone else holds', async () => {
      const { store, redis } = scriptRedis();
      mockRedis = redis as unknown as typeof mockRedis;
      await ingestJobService.consumeQuote(payer, 'qt_x', 'pay-2');
      expect(await ingestJobService.restoreQuote(payer, 'qt_x', 'pay-1')).toBe(false);
      expect(store.has('v1:quote:x402:qt_x')).toBe(false);
      expect(store.get('v1:quote-used:x402:qt_x')?.v.startsWith('pay-2|')).toBe(true);
    });

    it('a claim must be an id (it is part of the marker)', async () => {
      const { redis } = scriptRedis();
      mockRedis = redis as unknown as typeof mockRedis;
      await expect(ingestJobService.consumeQuote(payer, 'qt_x', 'a|b')).rejects.toThrow(/claim/);
    });

    it('isQuoteConsumed sees the marker (a replay), not an expired quote', async () => {
      const { redis } = scriptRedis();
      mockRedis = redis as unknown as typeof mockRedis;
      const id = 'qt_AbCdEfGhIjKlMnOpQrStUvWx';
      expect(await ingestJobService.isQuoteConsumed(payer, id)).toBe(false);
      redis.get.mockImplementation(async (k: string) => (k === `v1:quote-used:x402:${id}` ? '1' : null));
      expect(await ingestJobService.isQuoteConsumed(payer, id)).toBe(true);
      mockRedis = null;
      expect(await ingestJobService.isQuoteConsumed(payer, id)).toBe(false);
    });

    it('fails closed: throws when the quote store is unavailable or errors', async () => {
      mockRedis = null;
      await expect(ingestJobService.consumeQuote(payer, 'qt_x')).rejects.toThrow('quote store unavailable');
      mockRedis = { get: jest.fn(), set: jest.fn(), eval: jest.fn(() => Promise.reject(new Error('ECONNRESET'))) } as unknown as typeof mockRedis;
      await expect(ingestJobService.consumeQuote(payer, 'qt_x')).rejects.toThrow('ECONNRESET');
    });
  });

  it('accept with a quote SNAPSHOT (the x402 path, after the quote was spent) never re-reads Redis', async () => {
    mockRedis = { get: jest.fn(() => Promise.resolve(null)), set: jest.fn() };
    const snapshot = JSON.parse(cachedX402());
    await ingestJobService.accept(payer, { id: 'col-p', userId: 'payer-1', kind: 'collection' } as unknown as Channel, { quote_id: 'qt_x' }, 'nonce-1', { quote: snapshot });
    expect(mockRedis.get).not.toHaveBeenCalled();
    expect(mockResolveVideos).not.toHaveBeenCalled();
    expect(IngestJobMock.create).toHaveBeenCalledWith(expect.objectContaining({ priceUsdMicros: 1_000_000, quoteId: 'qt_x', apiKeyId: null }), { transaction: tx });
  });

  it('a quote id carries at least 128 bits of entropy (R10): 24 base62 characters from random bytes', () => {
    // Each character is randomBytes[i] % 62: 256 % 62 = 8 values are 5/256 likely, 54 are 4/256.
    const p5 = 5 / 256;
    const p4 = 4 / 256;
    const bitsPerChar = -(8 * p5 * Math.log2(p5) + 54 * p4 * Math.log2(p4));
    expect(bitsPerChar * 24).toBeGreaterThanOrEqual(128);
    const ids = new Set(Array.from({ length: 2000 }, () => newQuoteId()));
    expect(ids.size).toBe(2000);
    for (const id of ids) expect(id).toMatch(/^qt_[A-Za-z0-9]{24}$/);
  });
});

describe('F13: an x402 payer principal never persists the sentinel key id (T3-P3)', () => {
  const payer = {
    authMode: 'x402' as const, keyId: 'x402', publicKeyId: 'x402', ownerUserId: 'payer-1', scopes: ['read' as const, 'write' as const, 'query' as const],
    allChannels: true, allowedChannelIds: [], rateLimitPerMinute: 30, budgetUsdMicrosPeriod: null,
  };
  const payerCollection = { id: 'col-p', userId: 'payer-1', kind: 'collection' } as unknown as Channel;
  const cachedX402 = () => JSON.stringify({
    keyId: 'x402', userId: null, channelId: null, quality: 'standard', language: null,
    videos: [vid('aaaaaaaaaaa', 600)], rejected: [],
    pricing: { standardUsdPerMinMicros: 100_000, whisperUsdPerMinMicros: 250_000, queryUsdMicros: 50_000, publicQueryUsdMicros: 20_000 },
  });

  it('accept: api_key_id NULL on the job and the debit, no key spend counter; idempotency key = the nonce', async () => {
    mockRedis = { get: jest.fn(() => Promise.resolve(cachedX402())), set: jest.fn() };
    const nonce = `0x${'4e'.repeat(32)}`;
    await ingestJobService.accept(payer, payerCollection, { quote_id: 'qt_x' }, nonce);

    expect(IngestJobMock.create).toHaveBeenCalledWith(expect.objectContaining({ apiKeyId: null, userId: 'payer-1', idempotencyKey: nonce }), { transaction: tx });
    expect(mockDebitUsd).toHaveBeenCalledWith('payer-1', 1_000_000, expect.any(String), null, 'job-1', tx);
    expect(mockRecordSpend).not.toHaveBeenCalled();
    // property-style: no write anywhere in accept carries the sentinel in an id field
    const writes = [IngestJobMock.create, VideoMock.bulkCreate, IngestJobMock.update, mockDebitUsd].flatMap(m => (m as jest.Mock).mock.calls);
    const ids: unknown[] = [];
    const walk = (v: unknown, key = '') => {
      if (Array.isArray(v)) { v.forEach(x => walk(x, key)); return; }
      if (v && typeof v === 'object' && !(v instanceof Date)) { for (const [k, x] of Object.entries(v as Row)) walk(x, k); return; }
      if (/id$/i.test(key) || key === '') ids.push(v);
    };
    writes.forEach(args => walk(args));
    expect(ids).not.toContain('x402');
  });

  it('a keyed principal still attributes its key id and bumps its spend counter', async () => {
    mockRedis = { get: jest.fn(() => Promise.resolve(null)), set: jest.fn() };
    mockResolveVideos.mockImplementation(() => Promise.resolve({ videos: [vid('aaaaaaaaaaa', 600)], rejected: [] }));
    await ingestJobService.accept(principal, collection, { url: V('aaaaaaaaaaa') });
    expect(IngestJobMock.create).toHaveBeenCalledWith(expect.objectContaining({ apiKeyId: 'key-1' }), { transaction: tx });
    expect(mockDebitUsd).toHaveBeenCalledWith('user-1', expect.any(Number), expect.any(String), 'key-1', 'job-1', tx);
  });

  describe('peekQuote (the signed path re-prices the quote it names, no YouTube call)', () => {
    const quotePrincipal = { ...payer, ownerUserId: '' };
    it('prices a live, ownerless, collection-less x402 quote from its own price list', async () => {
      mockRedis = { get: jest.fn(() => Promise.resolve(cachedX402())), set: jest.fn() };
      const id = 'qt_AbCdEfGhIjKlMnOpQrStUvWx';
      expect(await ingestJobService.peekQuote(quotePrincipal, id)).toEqual({
        quoteId: id, priceUsdMicros: 1_000_000, billedMinutes: 10, videosAccepted: 1, snapshot: JSON.parse(cachedX402()),
      });
      expect(mockRedis.get).toHaveBeenCalledWith(`v1:quote:x402:${id}`);
      expect(mockResolveVideos).not.toHaveBeenCalled();
    });

    it.each([
      ['an expired / unknown quote', null],
      ['an owned (keyed) entry', JSON.stringify({ ...JSON.parse(cachedX402()), userId: 'user-1' })],
      ['a collection-bound entry', JSON.stringify({ ...JSON.parse(cachedX402()), channelId: 'col-1' })],
      ['an entry without its price list', JSON.stringify({ ...JSON.parse(cachedX402()), pricing: undefined })],
      ['unreadable JSON', '{nope'],
    ])('null for %s', async (_label, raw) => {
      mockRedis = { get: jest.fn(() => Promise.resolve(raw)), set: jest.fn() };
      expect(await ingestJobService.peekQuote(quotePrincipal, 'qt_AbCdEfGhIjKlMnOpQrStUvWx')).toBeNull();
    });

    it('null for a malformed id (no Redis read) and when Redis is down', async () => {
      mockRedis = { get: jest.fn(), set: jest.fn() };
      expect(await ingestJobService.peekQuote(quotePrincipal, 'qt_short')).toBeNull();
      expect(mockRedis.get).not.toHaveBeenCalled();
      mockRedis = null;
      expect(await ingestJobService.peekQuote(quotePrincipal, 'qt_AbCdEfGhIjKlMnOpQrStUvWx')).toBeNull();
    });
  });
});

describe('issue #25: quote and job responses an agent can act on', () => {
  const channelOf = (byHandle: Record<string, { videos: ResolvedVideo[]; rejected?: Array<{ videoId: string; reason: string }> }>) =>
    mockResolveChannel.mockImplementation((parsed: unknown) => {
      const r = byHandle[(parsed as { handle: string }).handle] ?? { videos: [] };
      return Promise.resolve({ channelId: 'UCx', channelTitle: 'X', videos: r.videos, rejected: r.rejected ?? [] });
    });

  describe('D1 source-level rejections', () => {
    it('the live repro: two channels with nothing eligible -> two source entries, 200 quote, 0 accepted, 0 videos rejected', async () => {
      const q = await ingestJobService.quote(principal, null, {
        channel_urls: ['https://www.youtube.com/@SterlingSky', 'https://www.youtube.com/@GoogleSmallBusiness'],
      });
      expect(q).toMatchObject({ videos_accepted: 0, videos_rejected: 0, price_usd_micros: 0, lines: [] });
      expect(q.rejected).toEqual([
        { source: 'https://www.youtube.com/@SterlingSky', reason: 'no_videos' },
        { source: 'https://www.youtube.com/@GoogleSmallBusiness', reason: 'no_videos' },
      ]);
    });

    it('a 404 uploads list reaches here as an empty list (the resolver maps it): no_videos', async () => {
      channelOf({ somechannel: { videos: [] } });
      const out = await ingestJobService.expandSources({ channel_url: CH }, testLimits());
      expect(out.rejected).toEqual([{ source: CH, reason: 'no_videos' }]);
    });

    it('every listed video rejected per video: the per-video entries plus no_eligible_videos', async () => {
      channelOf({ somechannel: { videos: [], rejected: [{ videoId: 'ppppppppppp', reason: 'private' }, { videoId: 'ttttttttttt', reason: 'too_long' }] } });
      const out = await ingestJobService.expandSources({ channel_url: CH }, testLimits());
      expect(out.rejected).toEqual([
        { videoId: 'ppppppppppp', reason: 'private' }, { videoId: 'ttttttttttt', reason: 'too_long' },
        { source: CH, reason: 'no_eligible_videos' },
      ]);
    });

    it('a channel fully covered by an earlier explicit URL: all_duplicates', async () => {
      channelOf({ somechannel: { videos: [vid('aaaaaaaaaaa')] } });
      const out = await ingestJobService.expandSources({ urls: [V('aaaaaaaaaaa'), CH] }, testLimits());
      expect(out.videos.map(v => v.videoId)).toEqual(['aaaaaaaaaaa']);
      expect(out.rejected).toEqual([{ source: CH, reason: 'all_duplicates' }]);
    });

    it('a channel wholly cut by the video cap: its per-video cap entries plus job_cap', async () => {
      channelOf({ somechannel: { videos: [vid('aaaaaaaaaaa')] }, another: { videos: [vid('bbbbbbbbbbb'), vid('ccccccccccc')] } });
      const out = await ingestJobService.expandSources({ channel_urls: [CH, CH2] }, testLimits({ maxVideosPerJob: 1 }));
      expect(out.videos.map(v => v.videoId)).toEqual(['aaaaaaaaaaa']);
      expect(out.rejected).toEqual([
        { videoId: 'bbbbbbbbbbb', reason: 'job_video_cap' }, { videoId: 'ccccccccccc', reason: 'job_video_cap' },
        { source: CH2, reason: 'job_cap' },
      ]);
    });

    it('a channel with at least one accepted video gets no source entry, even when others of it are capped', async () => {
      channelOf({ somechannel: { videos: [vid('aaaaaaaaaaa'), vid('bbbbbbbbbbb')], rejected: [{ videoId: 'ppppppppppp', reason: 'private' }] } });
      const out = await ingestJobService.expandSources({ channel_url: CH }, testLimits({ maxVideosPerJob: 1 }));
      expect(out.rejected).toEqual([{ videoId: 'ppppppppppp', reason: 'private' }, { videoId: 'bbbbbbbbbbb', reason: 'job_video_cap' }]);
    });

    it('explicit video URLs keep their per-video entries only', async () => {
      mockResolveVideos.mockImplementation(() => Promise.resolve({ videos: [], rejected: [{ videoId: 'ppppppppppp', reason: 'private' }] }));
      const out = await ingestJobService.expandSources({ url: V('ppppppppppp') }, testLimits());
      expect(out.rejected).toEqual([{ videoId: 'ppppppppppp', reason: 'private' }]);
    });
  });

  describe('D2 counts are per video', () => {
    it('quote videos_rejected ignores source entries', async () => {
      channelOf({ somechannel: { videos: [], rejected: [{ videoId: 'ppppppppppp', reason: 'private' }] } });
      const q = await ingestJobService.quote(principal, collection, { urls: ['https://evil.com/x', CH] });
      expect(q.rejected).toHaveLength(3); // unsupported_host, the private video, no_eligible_videos
      expect(q.videos_rejected).toBe(1);
    });

    it("the accepted job's videosRequested / videosRejected count per-video entries only", async () => {
      channelOf({ somechannel: { videos: [vid('aaaaaaaaaaa')], rejected: [{ videoId: 'ppppppppppp', reason: 'private' }] } });
      await ingestJobService.accept(principal, collection, { urls: ['https://evil.com/x', CH, CH2] });
      expect(IngestJobMock.create).toHaveBeenCalledWith(expect.objectContaining({
        videosRequested: 2, videosAccepted: 1, videosRejected: 1,
        rejected: [
          { source: 'https://evil.com/x', reason: 'unsupported_host' },
          { videoId: 'ppppppppppp', reason: 'private' },
          { source: CH2, reason: 'no_videos' },
        ],
      }), { transaction: tx });
    });
  });

  describe('D4 lines', () => {
    it('carry title, duration_seconds, source as sent (first source wins) and source_channel_title; the old keys stay', async () => {
      const sent = 'https://www.youtube.com/watch?v=aaaaaaaaaaa';
      channelOf({ somechannel: { videos: [vid('aaaaaaaaaaa', 600), vid('bbbbbbbbbbb', 61)] } });
      const q = await ingestJobService.quote(principal, null, { urls: [sent, CH] });
      expect(q.lines).toEqual([
        { youtubeId: 'aaaaaaaaaaa', minutes: 10, usdMicros: 100_000, free: false,
          title: 'T aaaaaaaaaaa', duration_seconds: 600, source: sent, source_channel_title: 'Src' },
        { youtubeId: 'bbbbbbbbbbb', minutes: 2, usdMicros: 20_000, free: false,
          title: 'T bbbbbbbbbbb', duration_seconds: 61, source: CH, source_channel_title: 'Src' },
      ]);
    });
  });

  describe('D5 wallet (keyed only)', () => {
    beforeEach(() => {
      // The funds boundary below is drawn at a $1.00 quote: 10 minutes at $0.10/min (pinned, not the default).
      process.env.PRICE_INGEST_STANDARD_USD_PER_MIN = '0.10';
      mockResolveVideos.mockImplementation(() => Promise.resolve({ videos: [vid('aaaaaaaaaaa', 600)], rejected: [] }));
    });
    afterEach(() => {
      delete process.env.PRICE_INGEST_STANDARD_USD_PER_MIN;
    });
    // Issue #34: the wallet is exact micros; no token conversion rounds it
    it.each([
      [{ balanceUsdMicros: 1_000_000, subscriptionStatus: 'active' }, '1.00', true],
      [{ balanceUsdMicros: 999_999, subscriptionStatus: 'active' }, '0.999999', false],
      [{ balanceUsdMicros: 31_600_000, subscriptionStatus: 'payment_required' }, '31.60', false],
    ])('%o -> wallet_usd %s, sufficient_funds %s, still 200', async (user, walletUsd, sufficient) => {
      UserMock.findByPk.mockImplementation(() => Promise.resolve(user));
      const q = await ingestJobService.quote(principal, null, { url: V('aaaaaaaaaaa') });
      expect(q.price_usd_micros).toBe(1_000_000);
      expect(q).toMatchObject({ wallet_usd: walletUsd, sufficient_funds: sufficient });
      expect(UserMock.findByPk).toHaveBeenCalledWith('user-1', { attributes: ['id', 'balanceUsdMicros', 'subscriptionStatus'] });
    });

    it('an x402 principal: neither field, and no User read', async () => {
      const x402 = { ...principal, authMode: 'x402' as const, keyId: 'x402', ownerUserId: '' };
      const q = await ingestJobService.quote(x402, null, { url: V('aaaaaaaaaaa') });
      expect(q).not.toHaveProperty('wallet_usd');
      expect(q).not.toHaveProperty('sufficient_funds');
      expect(UserMock.findByPk).not.toHaveBeenCalled();
    });

    it('a failed or empty User read: neither field, the quote still answers', async () => {
      UserMock.findByPk.mockImplementation(() => Promise.reject(new Error('db down')));
      const q = await ingestJobService.quote(principal, null, { url: V('aaaaaaaaaaa') });
      expect(q.price_usd_micros).toBe(1_000_000);
      expect(q).not.toHaveProperty('wallet_usd');
      expect(q).not.toHaveProperty('sufficient_funds');

      UserMock.findByPk.mockImplementation(() => Promise.resolve(null));
      expect(await ingestJobService.quote(principal, null, { url: V('aaaaaaaaaaa') })).not.toHaveProperty('wallet_usd');
    });
  });

  describe('D6 credits', () => {
    // 6 billed minutes for $0.60: the job's rate is $0.10/min.
    const job = (credited: number) => ({ id: 'job-1', priceUsdMicros: '600000', billedMinutes: 6, creditedUsdMicros: String(credited) }) as never;
    const refund = (videoId: string) => ({ description: `ingest-refund:${videoId}`, createdAt: new Date() });

    it('refundLineMicros is the job rate times billable minutes (0 with no billed minutes)', () => {
      expect(refundLineMicros(job(0), 61)).toBe(200_000);
      expect(refundLineMicros({ priceUsdMicros: '0', billedMinutes: 0 } as never, 600)).toBe(0);
    });

    it('credited 0 -> [] and no query', async () => {
      expect(await ingestJobService.jobCredits(job(0))).toEqual([]);
      expect(TokenTransactionMock.findAll).not.toHaveBeenCalled();
      expect(VideoMock.findAll).not.toHaveBeenCalled();
    });

    it('queue failure and stale-sweep timeout -> queue_failed / timed_out, summing to credited_usd_micros', async () => {
      TokenTransactionMock.findAll.mockImplementation(() => Promise.resolve([refund('vid-1'), refund('vid-2')]));
      VideoMock.findAll.mockImplementation(() => Promise.resolve([
        { id: 'vid-2', youtubeId: 'bbbbbbbbbbb', durationSeconds: 600, processingError: 'Timed out after 180 minutes without a status update', processingStage: 'downloading' },
        { id: 'vid-1', youtubeId: 'aaaaaaaaaaa', durationSeconds: 61, processingError: 'Failed to queue for processing: not published', processingStage: null },
      ]));
      const credits = await ingestJobService.jobCredits(job(1_200_000));
      expect(credits).toEqual([
        { source_id: 'vid-1', youtube_id: 'aaaaaaaaaaa', reason: 'queue_failed', detail: 'Failed to queue for processing: not published', usd: '0.20', usd_micros: 200_000 },
        { source_id: 'vid-2', youtube_id: 'bbbbbbbbbbb', reason: 'timed_out', detail: 'Timed out after 180 minutes without a status update', usd: '1.00', usd_micros: 1_000_000 },
      ]);
      expect(credits.reduce((sum, c) => sum + (c.usd_micros ?? 0), 0)).toBe(1_200_000);
      expect(TokenTransactionMock.findAll).toHaveBeenCalledWith({
        where: { ingestJobId: 'job-1', transactionType: 'refund' }, attributes: ['description', 'createdAt'], order: [['createdAt', 'ASC']],
      });
      expect(VideoMock.findAll).toHaveBeenCalledWith(expect.objectContaining({ where: { id: ['vid-1', 'vid-2'] } }));
    });

    it.each([
      ['memory_import', 'chat-copilot 500', 'import_failed'],
      ['generating_embeddings', null, 'import_failed'],
      ['transcription_completed', 'transcription failed', 'transcription_failed'],
    ])('stage %s, error %p -> %s; detail is cut to 200 characters', async (stage, error, reason) => {
      TokenTransactionMock.findAll.mockImplementation(() => Promise.resolve([refund('vid-1')]));
      const long = error ? error + 'x'.repeat(300) : null;
      VideoMock.findAll.mockImplementation(() => Promise.resolve([
        { id: 'vid-1', youtubeId: 'aaaaaaaaaaa', durationSeconds: 61, processingError: long, processingStage: stage },
      ]));
      const [credit] = await ingestJobService.jobCredits(job(200_000));
      expect(credit.reason).toBe(reason);
      expect(credit.detail).toBe(long ? long.slice(0, 200) : null);
    });

    it('refunded, then imported late (status completed): completed_after_refund, detail null, the amount kept', async () => {
      TokenTransactionMock.findAll.mockImplementation(() => Promise.resolve([refund('vid-1')]));
      VideoMock.findAll.mockImplementation(() => Promise.resolve([
        { id: 'vid-1', youtubeId: 'aaaaaaaaaaa', durationSeconds: 61, processingStatus: 'completed', processingStage: 'completed',
          processingError: 'Timed out after 180 minutes without a status update' },
      ]));
      expect(await ingestJobService.jobCredits(job(200_000))).toEqual([
        { source_id: 'vid-1', youtube_id: 'aaaaaaaaaaa', reason: 'completed_after_refund', detail: null, usd: '0.20', usd_micros: 200_000 },
      ]);
      expect(VideoMock.findAll).toHaveBeenCalledWith(expect.objectContaining({ attributes: expect.arrayContaining(['processingStatus']) }));
    });

    it.each([
      [`${STALE_IMPORT_MESSAGE_PREFIX} 30 minutes`, 'captions'],
      [`${STALE_IMPORT_MESSAGE_PREFIX} 30 minutes`, 'transcription_completed'],
      [`${STALE_IMPORT_MESSAGE_PREFIX} 30 minutes`, 'memory_import'],
      [`${STALE_PROCESSING_MESSAGE_PREFIX} 180 minutes without a status update`, 'downloading'],
      [`${STALE_PROCESSING_MESSAGE_PREFIX} 180 minutes without a status update`, 'generating_embeddings'],
    ])('the stale sweep message %p at stage %s -> timed_out (before the stage rule)', async (error, stage) => {
      TokenTransactionMock.findAll.mockImplementation(() => Promise.resolve([refund('vid-1')]));
      VideoMock.findAll.mockImplementation(() => Promise.resolve([
        { id: 'vid-1', youtubeId: 'aaaaaaaaaaa', durationSeconds: 61, processingStatus: 'failed', processingStage: stage, processingError: error },
      ]));
      expect(await ingestJobService.jobCredits(job(200_000))).toEqual([
        { source_id: 'vid-1', youtube_id: 'aaaaaaaaaaa', reason: 'timed_out', detail: error, usd: '0.20', usd_micros: 200_000 },
      ]);
    });

    it('the sweep prefixes are the texts #8 writes', () => {
      expect(STALE_IMPORT_MESSAGE_PREFIX).toBe('Transcribed but not imported within');
      expect(STALE_PROCESSING_MESSAGE_PREFIX).toBe('Timed out after');
    });

    it('a refund whose video row is gone (x402 retention) -> an unknown item; the sum then cannot match', async () => {
      TokenTransactionMock.findAll.mockImplementation(() => Promise.resolve([refund('vid-gone')]));
      VideoMock.findAll.mockImplementation(() => Promise.resolve([]));
      expect(await ingestJobService.jobCredits(job(200_000))).toEqual([
        { source_id: 'vid-gone', youtube_id: null, reason: 'unknown', detail: null, usd: null, usd_micros: null },
      ]);
    });

    it('onVideoTerminal refunds through the same helper', async () => {
      const row: Row & { save?: jest.Mock } = {
        id: 'job-1', userId: 'user-1', status: 'processing', videosAccepted: 3, billedMinutes: 6,
        priceUsdMicros: '600000', creditedUsdMicros: '0', completedAt: null, error: null,
      };
      row.save = jest.fn(() => Promise.resolve(row));
      IngestJobMock.findByPk.mockImplementation(() => Promise.resolve(row));
      VideoMock.findByPk.mockImplementation(() => Promise.resolve({ id: 'vid-1', ingestJobId: 'job-1', durationSeconds: 61 }));
      VideoMock.count.mockImplementation(() => Promise.resolve(0));
      mockRefundIngest.mockImplementation((...a: unknown[]) => Promise.resolve({ usdMicros: a[1] as number, tokenTransactionId: 'tt' }));
      await ingestJobService.onVideoTerminal('vid-1', 'failed', 'x');
      expect(mockRefundIngest).toHaveBeenCalledWith('user-1', refundLineMicros(row as never, 61), 'job-1', 'vid-1', tx);
    });
  });
});

describe('issue #27: Shorts filter options', () => {
  it('exclude_shorts false and min_duration_seconds reach the channel and playlist expansion', async () => {
    await ingestJobService.expandSources({ channel_url: CH, exclude_shorts: false, min_duration_seconds: 600 }, testLimits());
    expect(mockResolveChannel).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ excludeShorts: false, minDurationSeconds: 600 }));
  });

  it('explicit videos (a /shorts/ URL too) are resolved without any Shorts or minimum option', async () => {
    mockResolveVideos.mockImplementation(() => Promise.resolve({ videos: [vid('aaaaaaaaaaa', 30)], rejected: [] }));
    const out = await ingestJobService.expandSources({ url: 'https://www.youtube.com/shorts/aaaaaaaaaaa', min_duration_seconds: 600 }, testLimits());
    expect(out.videos.map(v => v.videoId)).toEqual(['aaaaaaaaaaa']);
    expect(mockResolveVideos).toHaveBeenCalledWith(['aaaaaaaaaaa'], { apiKey: 'yt-key', maxDurationSeconds: 14400 });
  });

  it('a channel whose scanned videos were all Shorts: per-video short entries, no_eligible_videos, counted per video', async () => {
    const shorts = Array.from({ length: 50 }, (_, i) => `s${String(i).padStart(10, '0')}`);
    mockResolveChannel.mockImplementation(() => Promise.resolve({
      channelId: 'UCx', channelTitle: 'X', videos: [], rejected: shorts.map(videoId => ({ videoId, reason: 'short' })),
    }));
    const q = await ingestJobService.quote(principal, null, { channel_url: CH, max_videos_per_channel: 3 });
    expect(q.videos_accepted).toBe(0);
    expect(q.videos_rejected).toBe(50);
    expect(q.rejected[q.rejected.length - 1]).toEqual({ source: CH, reason: 'no_eligible_videos' });
  });

  it.each([
    [{ exclude_shorts: 'yes' }, 'exclude_shorts'],
    [{ exclude_shorts: 1 }, 'exclude_shorts'],
    [{ min_duration_seconds: -1 }, 'min_duration_seconds'],
    [{ min_duration_seconds: 1.5 }, 'min_duration_seconds'],
    [{ min_duration_seconds: 14401 }, 'min_duration_seconds'],
    [{ min_duration_seconds: '600' }, 'min_duration_seconds'],
  ])('%o -> 400 on %s', async (extra, field) => {
    const err = await ingestJobService.expandSources({ channel_url: CH, ...(extra as object) }, testLimits()).catch(e => e);
    expect(err).toMatchObject({ status: 400 });
    expect(JSON.stringify(err)).toContain(field);
    expect(mockResolveChannel).not.toHaveBeenCalled();
  });

  it('the bounds are accepted: min_duration_seconds 0 and the duration cap, exclude_shorts true/false', async () => {
    for (const extra of [{ min_duration_seconds: 0 }, { min_duration_seconds: 14400 }, { exclude_shorts: true }, { exclude_shorts: false }]) {
      await expect(ingestJobService.expandSources({ channel_url: CH, ...extra }, testLimits())).resolves.toBeDefined();
    }
  });
});
