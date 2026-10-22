import request from 'supertest';
import express from 'express';
import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * Integration tests for the /v1 write surface (M2): POST /channels,
 * POST /channels/{id}/sources, the Redis-backed idempotency store, and the
 * B5 spend pre-gate on writes. The DB/model layer, YouTube metadata fetch,
 * and the Pub/Sub pipeline entry point are mocked; the real middleware
 * chain, authorization, ingestion service, and problem+json handling are
 * exercised end-to-end against a fake Redis.
 */

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const OWNER = 'user-1';
const OTHER_OWNER = 'user-2';
const BROKE_OWNER = 'user-3';

const KNOWN_YT_ID = 'dQw4w9WgXcQ';
const UNKNOWN_YT_ID = 'notfound000';
const PRIVATE_YT_ID = 'private0000';

const channels: Record<string, { id: string; userId: string; name: string; channelType: string;
  kernelStatus: string; qdrantCollectionStatus: string; createdAt: Date; lastVideoRefresh: Date | null }> = {
  'chan-a': {
    id: 'chan-a', userId: OWNER, name: 'Channel A', channelType: 'public',
    kernelStatus: 'created', qdrantCollectionStatus: 'created',
    createdAt: new Date('2026-06-01T00:00:00Z'), lastVideoRefresh: null
  },
  'chan-foreign': {
    id: 'chan-foreign', userId: OTHER_OWNER, name: 'Foreign channel', channelType: 'public',
    kernelStatus: 'created', qdrantCollectionStatus: 'created',
    createdAt: new Date('2026-06-02T00:00:00Z'), lastVideoRefresh: null
  }
};

interface StoredVideo {
  id: string;
  youtubeId: string;
  channelId: string;
  title: string;
  processingStatus: string;
  processingProgress: number;
  processingError: string | null;
  processingLastUpdated: Date | null;
  durationSeconds?: number;
  ingestJobId?: string;
  createdAt: Date;
  destroy: () => Promise<void>;
}

// Mutable video store: seeded rows + rows added via POST .../sources
let videoStore: StoredVideo[] = [];
let videoIdCounter = 0;

const principals: Record<string, object> = {
  'write-key': {
    keyId: 'key-write', publicKeyId: 'aaaaaaaaaaaaaaaa', ownerUserId: OWNER,
    scopes: ['query', 'read', 'write'], allChannels: false, allowedChannelIds: ['chan-a'],
    rateLimitPerMinute: 1000, budgetUsdMicrosPeriod: null
  },
  'all-channels-write-key': {
    keyId: 'key-all', publicKeyId: 'bbbbbbbbbbbbbbbb', ownerUserId: OWNER,
    scopes: ['query', 'read', 'write'], allChannels: true, allowedChannelIds: [],
    rateLimitPerMinute: 1000, budgetUsdMicrosPeriod: null
  },
  'read-only-key': {
    keyId: 'key-read', publicKeyId: 'cccccccccccccccc', ownerUserId: OWNER,
    scopes: ['read'], allChannels: false, allowedChannelIds: ['chan-a'],
    rateLimitPerMinute: 1000, budgetUsdMicrosPeriod: null
  },
  'over-budget-write-key': {
    keyId: 'key-budget', publicKeyId: 'dddddddddddddddd', ownerUserId: OWNER,
    scopes: ['query', 'read', 'write'], allChannels: false, allowedChannelIds: ['chan-a'],
    rateLimitPerMinute: 1000, budgetUsdMicrosPeriod: 5000
  },
  'broke-write-key': {
    keyId: 'key-broke', publicKeyId: 'eeeeeeeeeeeeeeee', ownerUserId: BROKE_OWNER,
    scopes: ['query', 'read', 'write'], allChannels: true, allowedChannelIds: [],
    rateLimitPerMinute: 1000, budgetUsdMicrosPeriod: null
  },
  'throttled-write-key': {
    keyId: 'key-throttled', publicKeyId: 'ffffffffffffffff', ownerUserId: OWNER,
    scopes: ['query', 'read', 'write'], allChannels: false, allowedChannelIds: ['chan-a'],
    rateLimitPerMinute: 1, budgetUsdMicrosPeriod: null
  }
};

// Native tokens already spent this period, per key (Postgres source of truth)
const consumptionByKey: Record<string, number> = {
  'key-write': 0,
  'key-all': 0,
  'key-read': 0,
  'key-budget': 6000, // over its 5000 budget
  'key-broke': 0,
  'key-throttled': 0
};

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

// KC-16: the resolver now imports the KnowledgeContext model, so it must be mocked here
// alongside the other models — otherwise the real model loads src/config/db and this suite
// (which stubs config/environment) blows up at import time.
jest.mock('../../../../src/db/models/KnowledgeContext', () => ({
  __esModule: true,
  default: {
    findByPk: jest.fn().mockImplementation(() => Promise.resolve(null)),
    findOne: jest.fn().mockImplementation(() =>
      Promise.resolve({ id: 'kc-new-1', userId: 'user-owner', contextId: 'chan-new-1', origin: 'channel' })
    ),
    bulkCreate: jest.fn().mockImplementation(() => Promise.resolve([])),
  },
}));

// KC-17: POST /v1/channels now commits the channel row, its knowledge_contexts row, the FK and
// the key's allowlist entry in ONE transaction. Run the callback inline. (No /v1 contract change:
// the response body is still the mapped Channel.)
//
// The default export stays a REAL Sequelize instance (it never connects — `new Sequelize()` only
// builds config): models this suite does not mock still run `Model.init` against it.
jest.mock('../../../../src/config/db', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Sequelize } = require('sequelize');
  const instance = new Sequelize('postgres://u:p@localhost:5432/testdb', { logging: false });
  instance.transaction = (cb: any) => cb({ id: 'mock-tx' });
  return { __esModule: true, default: instance };
});

jest.mock('../../../../src/services/programmaticApiKey/programmaticApiKeyService', () => ({
  __esModule: true,
  programmaticApiKeyService: {
    verifyKey: jest.fn().mockImplementation((...args: unknown[]) => {
      const presented = args[0] as string;
      const principal = principals[presented];
      return Promise.resolve(principal ? { principal } : { principal: null, failure: 'not_found' });
    }),
    recordUsage: jest.fn().mockImplementation(() => Promise.resolve()),
    getPeriodWindow: jest.fn().mockImplementation(() => (
      { start: new Date('2026-07-01T00:00:00Z'), end: new Date('2026-08-01T00:00:00Z') }
    )),
    getPeriodConsumption: jest.fn().mockImplementation((...args: unknown[]) =>
      Promise.resolve(consumptionByKey[args[0] as string] ?? 0))
  }
}));

jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: {
    findOne: jest.fn().mockImplementation((...args: unknown[]) => {
      const options = args[0] as { where: { id: string } };
      return Promise.resolve(channels[options.where.id] || null);
    }),
    create: jest.fn().mockImplementation((...args: unknown[]) => {
      const attrs = args[0] as Record<string, unknown>;
      return Promise.resolve({
        ...attrs,
        id: 'chan-new-1',
        folderId: null,
        kernelStatus: 'pending',
        qdrantCollectionStatus: 'pending',
        createdAt: new Date('2026-07-02T00:00:00Z'),
        lastVideoRefresh: null,
        // KC-17: creation materializes the identity columns + the FK on the returned instance.
        update: jest.fn().mockImplementation(() => Promise.resolve(undefined))
      });
    })
  }
}));

jest.mock('../../../../src/db/models/ApiKeyChannel', () => ({
  __esModule: true,
  default: { create: jest.fn().mockImplementation(() => Promise.resolve({})) }
}));

jest.mock('../../../../src/db/models/Video', () => ({
  __esModule: true,
  default: {
    findOne: jest.fn().mockImplementation((...args: unknown[]) => {
      const options = args[0] as { where: { channelId?: string; ingestJobId?: string; youtubeId: string } };
      const { where } = options;
      return Promise.resolve(videoStore.find(
        v => v.youtubeId === where.youtubeId
          && (where.ingestJobId ? v.ingestJobId === where.ingestJobId : v.channelId === where.channelId)
      ) || null);
    }),
    findByPk: jest.fn().mockImplementation((...args: unknown[]) =>
      Promise.resolve(videoStore.find(v => v.id === args[0]) || null)),
    create: jest.fn().mockImplementation((...args: unknown[]) => {
      const attrs = args[0] as Record<string, unknown>;
      videoIdCounter += 1;
      const video: StoredVideo = {
        ...(attrs as unknown as StoredVideo),
        id: `vid-new-${videoIdCounter}`,
        processingLastUpdated: null,
        createdAt: new Date('2026-07-02T00:00:00Z'),
        destroy: async () => {
          videoStore = videoStore.filter(v => v.id !== video.id);
        }
      };
      videoStore.push(video);
      return Promise.resolve(video);
    })
  }
}));

jest.mock('../../../../src/db/models/User', () => ({
  __esModule: true,
  default: {
    findByPk: jest.fn().mockImplementation((...args: unknown[]) => {
      const id = args[0] as string;
      if (id === OWNER) {
        return Promise.resolve({ id, balanceUsdMicros: 31_600_000, subscriptionStatus: 'active' });
      }
      if (id === BROKE_OWNER) {
        return Promise.resolve({ id, balanceUsdMicros: 0, subscriptionStatus: 'payment_required' });
      }
      return Promise.resolve(null);
    })
  }
}));

jest.mock('../../../../src/services/youtube/videoFetcher', () => {
  const actual = jest.requireActual('../../../../src/services/youtube/videoFetcher') as object;
  return {
    __esModule: true,
    ...actual,
    fetchVideoDetails: jest.fn().mockImplementation((...args: unknown[]) => {
      const ids = args[0] as string[];
      const items = ids
        .filter(id => id === KNOWN_YT_ID || id === PRIVATE_YT_ID)
        .map(id => ({
          id,
          snippet: {
            title: 'Never Gonna Give You Up',
            description: 'Official video',
            publishedAt: '2009-10-25T06:57:33Z',
            thumbnails: { default: { url: 'https://i.ytimg.com/vi/x/default.jpg' } }
          },
          contentDetails: { duration: 'PT3M33S' },
          statistics: { viewCount: '1000000', likeCount: '50000' },
          status: { privacyStatus: id === PRIVATE_YT_ID ? 'private' : 'public' }
        }));
      return Promise.resolve({ kind: 'youtube#videoListResponse', etag: '', items,
        pageInfo: { totalResults: items.length, resultsPerPage: items.length } });
    })
  };
});

// Issue #34 P3-R5: add_source is a charged ingest through ingestJobService.accept() (its pricing,
// debit and refunds are unit-tested in ingestJobService.test.ts). Here accept() is a stand-in for
// one video that keeps this suite about the HTTP contract: it creates the Source row, hands it to
// the real pipeline entry point, and rejects what YouTube rejects, as the real one does.
let jobCounter = 0;
jest.mock('../../../../src/services/ingest/ingestJobService', () => ({
  __esModule: true,
  ingestJobService: {
    accept: jest.fn().mockImplementation(async (...args: unknown[]) => {
      const [, channel, input] = args as [unknown, { id: string }, { url: string }];
      const youtubeId = new URL(input.url).searchParams.get('v') as string;
      jobCounter += 1;
      const jobId = `job-${jobCounter}`;
      if (youtubeId === UNKNOWN_YT_ID || youtubeId === PRIVATE_YT_ID) {
        return { id: jobId, videosAccepted: 0, rejected: [{ videoId: youtubeId, reason: youtubeId === PRIVATE_YT_ID ? 'private' : 'not_found' }] };
      }
      const { default: VideoModel } = jest.requireMock('../../../../src/db/models/Video') as { default: { create: (a: object) => Promise<{ id: string }> } };
      const video = await VideoModel.create({
        youtubeId, channelId: channel.id, title: 'Never Gonna Give You Up', processingStatus: 'pending',
        processingProgress: 0, processingError: null, durationSeconds: 213, ingestJobId: jobId,
      });
      const { videoProcessorService: processor } = jest.requireMock('../../../../src/services/processing/videoProcessor') as { videoProcessorService: { queueVideosForProcessing: (ids: string[]) => Promise<number> } };
      await processor.queueVideosForProcessing([video.id]);
      return { id: jobId, videosAccepted: 1, rejected: [] };
    }),
  },
}));

jest.mock('../../../../src/services/processing/videoProcessor', () => ({
  __esModule: true,
  videoProcessorService: {
    queueVideosForProcessing: jest.fn().mockImplementation(() => Promise.resolve(1))
  }
}));

import v1Routes from '../../../../src/api/routes/v1Routes';
import { setRedisClientForTests } from '../../../../src/config/redis';
import { FakeRedis } from '../../../helpers/fakeRedis';
import Channel from '../../../../src/db/models/Channel';
import ApiKeyChannel from '../../../../src/db/models/ApiKeyChannel';
import Video from '../../../../src/db/models/Video';
import { videoProcessorService } from '../../../../src/services/processing/videoProcessor';
import { programmaticApiKeyService } from '../../../../src/services/programmaticApiKey/programmaticApiKeyService';

const app = express();
app.use(express.json());
app.use('/v1', v1Routes);

const asKey = (key: string) => ({ 'X-API-Key': key });

describe('/v1 write surface (M2)', () => {
  let fakeRedis: FakeRedis;

  beforeEach(() => {
    jest.clearAllMocks();
    videoStore = [];
    videoIdCounter = 0;
    fakeRedis = new FakeRedis();
    setRedisClientForTests(fakeRedis as never);
  });

  // -------------------------------------------------------------------------
  // POST /v1/channels
  // -------------------------------------------------------------------------

  describe('POST /v1/channels', () => {
    it('201s with the contract Channel shape, owned by the key owner', async () => {
      const res = await request(app).post('/v1/channels').set(asKey('write-key'))
        .send({ title: 'Off-grid Living' });

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        id: 'chan-new-1',
        title: 'Off-grid Living',
        status: 'pending',
        source_count: 0,
        source_counts: { video: 0, document: 0, website: 0 }
      });
      // KC-17: the insert joins the creation transaction (channel + registry row + FK + allowlist
      // entry commit together). The /v1 request/response contract is unchanged.
      expect(Channel.create).toHaveBeenCalledWith(expect.objectContaining({
        name: 'Off-grid Living',
        userId: OWNER
      }), { transaction: { id: 'mock-tx' } });
    });

    it('adds the new channel to an allowlist-scoped key (so the key can use it)', async () => {
      await request(app).post('/v1/channels').set(asKey('write-key')).send({ title: 'New' });
      expect(ApiKeyChannel.create).toHaveBeenCalledWith(
        { apiKeyId: 'key-write', channelId: 'chan-new-1' },
        { transaction: { id: 'mock-tx' } }
      );
    });

    it('skips the allowlist for an all-channels key', async () => {
      await request(app).post('/v1/channels').set(asKey('all-channels-write-key')).send({ title: 'New' });
      expect(ApiKeyChannel.create).not.toHaveBeenCalled();
    });

    it('400s without a title, with field-level errors', async () => {
      const res = await request(app).post('/v1/channels').set(asKey('write-key')).send({});
      expect(res.status).toBe(400);
      expect(res.body.errors).toEqual([expect.objectContaining({ field: 'title' })]);
      expect(Channel.create).not.toHaveBeenCalled();
    });

    it('403s a key without the write scope', async () => {
      const res = await request(app).post('/v1/channels').set(asKey('read-only-key')).send({ title: 'New' });
      expect(res.status).toBe(403);
      expect(res.body.detail).toContain("'write' scope");
      expect(Channel.create).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // POST /v1/channels/{channelId}/sources
  // -------------------------------------------------------------------------

  describe('POST /v1/channels/{channelId}/sources', () => {
    const videoBody = { type: 'video', youtube_video_id: KNOWN_YT_ID };

    it('202s with the queued Source and hands the video to the existing pipeline', async () => {
      const res = await request(app).post('/v1/channels/chan-a/sources')
        .set(asKey('write-key')).send(videoBody);

      expect(res.status).toBe(202);
      expect(res.body).toMatchObject({
        id: 'vid-new-1',
        channel_id: 'chan-a',
        type: 'video',
        title: 'Never Gonna Give You Up',
        status: 'queued',
        progress_percent: 0,
        youtube_video_id: KNOWN_YT_ID,
        url: `https://www.youtube.com/watch?v=${KNOWN_YT_ID}`,
        duration_seconds: 213
      });
      // Reuses the existing Pub/Sub pipeline entry point — no reimplementation
      expect(videoProcessorService.queueVideosForProcessing).toHaveBeenCalledTimes(1);
      expect(videoProcessorService.queueVideosForProcessing).toHaveBeenCalledWith(['vid-new-1']);
    });

    it('surfaces pipeline progress through GET /v1/sources/{id} (queued -> ingesting -> ready)', async () => {
      const created = await request(app).post('/v1/channels/chan-a/sources')
        .set(asKey('write-key')).send(videoBody);
      const sourceId = created.body.id;

      // Simulate what videoProcStatusSubscriber does as the transcriptor reports
      const stored = videoStore.find(v => v.id === sourceId)!;
      stored.processingStatus = 'processing';
      stored.processingProgress = 40;
      let res = await request(app).get(`/v1/sources/${sourceId}`).set(asKey('write-key'));
      expect(res.body).toMatchObject({ status: 'ingesting', progress_percent: 40 });

      stored.processingStatus = 'completed';
      stored.processingProgress = 100;
      stored.processingLastUpdated = new Date('2026-07-02T01:00:00Z');
      res = await request(app).get(`/v1/sources/${sourceId}`).set(asKey('write-key'));
      expect(res.body).toMatchObject({
        status: 'ready',
        progress_percent: 100,
        processed_at: '2026-07-02T01:00:00.000Z'
      });
    });

    it('replays an identical Idempotency-Key without a second publish or row', async () => {
      const headers = { ...asKey('write-key'), 'Idempotency-Key': 'add-src-1' };
      const first = await request(app).post('/v1/channels/chan-a/sources').set(headers).send(videoBody);
      const second = await request(app).post('/v1/channels/chan-a/sources').set(headers).send(videoBody);

      expect(first.status).toBe(202);
      expect(second.status).toBe(202);
      expect(second.headers['x-idempotency-replayed']).toBe('true');
      expect(second.body).toEqual(first.body);
      expect(videoProcessorService.queueVideosForProcessing).toHaveBeenCalledTimes(1);
      expect(Video.create).toHaveBeenCalledTimes(1);
    });

    it('409s when the video already exists in the channel', async () => {
      await request(app).post('/v1/channels/chan-a/sources').set(asKey('write-key')).send(videoBody);
      const res = await request(app).post('/v1/channels/chan-a/sources').set(asKey('write-key')).send(videoBody);

      expect(res.status).toBe(409);
      expect(res.headers['content-type']).toContain('application/problem+json');
      expect(videoProcessorService.queueVideosForProcessing).toHaveBeenCalledTimes(1);
    });

    it('501s the reserved document and website source types', async () => {
      for (const body of [
        { type: 'document', file_id: 'file-1', mime_type: 'application/pdf' },
        { type: 'website', url: 'https://example.com' }
      ]) {
        const res = await request(app).post('/v1/channels/chan-a/sources')
          .set(asKey('write-key')).send(body);
        expect(res.status).toBe(501);
        expect(res.body.detail).toContain('reserved');
      }
      expect(Video.create).not.toHaveBeenCalled();
    });

    it('400s an unknown source type', async () => {
      const res = await request(app).post('/v1/channels/chan-a/sources')
        .set(asKey('write-key')).send({ type: 'podcast' });
      expect(res.status).toBe(400);
    });

    it('T1: accepts a single-video YouTube url instead of youtube_video_id', async () => {
      const res = await request(app).post('/v1/channels/chan-a/sources')
        .set(asKey('write-key')).send({ type: 'video', url: `https://youtu.be/${KNOWN_YT_ID}?t=30` });
      expect(res.status).toBe(202);
      expect(res.body).toMatchObject({ youtube_video_id: KNOWN_YT_ID, channel_id: 'chan-a' });
      expect(videoProcessorService.queueVideosForProcessing).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['https://www.youtube.com/@somechannel', 'POST /v1/collections/{id}/sources'],
      ['https://www.youtube.com/playlist?list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf', 'POST /v1/collections/{id}/sources'],
      ['https://evil.com/watch?v=dQw4w9WgXcQ', 'unsupported_host'],
    ])('T1: 400s a url that is not a single video (%s)', async (url, hint) => {
      const res = await request(app).post('/v1/channels/chan-a/sources')
        .set(asKey('write-key')).send({ type: 'video', url });
      expect(res.status).toBe(400);
      expect(res.body.detail).toContain(hint);
      expect(res.body.errors[0].field).toBe('url');
      expect(videoProcessorService.queueVideosForProcessing).not.toHaveBeenCalled();
    });

    it('400s a malformed youtube_video_id', async () => {
      const res = await request(app).post('/v1/channels/chan-a/sources')
        .set(asKey('write-key')).send({ type: 'video', youtube_video_id: 'nope' });
      expect(res.status).toBe(400);
      expect(res.body.errors[0].field).toBe('youtube_video_id');
    });

    it('400s a video that does not exist on YouTube', async () => {
      const res = await request(app).post('/v1/channels/chan-a/sources')
        .set(asKey('write-key')).send({ type: 'video', youtube_video_id: UNKNOWN_YT_ID });
      expect(res.status).toBe(400);
      expect(Video.create).not.toHaveBeenCalled();
    });

    it('400s a private video', async () => {
      const res = await request(app).post('/v1/channels/chan-a/sources')
        .set(asKey('write-key')).send({ type: 'video', youtube_video_id: PRIVATE_YT_ID });
      expect(res.status).toBe(400);
      expect(res.body.detail).toContain('private');
      expect(Video.create).not.toHaveBeenCalled();
    });

    it('403s a key without the write scope', async () => {
      const res = await request(app).post('/v1/channels/chan-a/sources')
        .set(asKey('read-only-key')).send(videoBody);
      expect(res.status).toBe(403);
      expect(videoProcessorService.queueVideosForProcessing).not.toHaveBeenCalled();
    });

    it("404s another user's channel (no existence leak)", async () => {
      const res = await request(app).post('/v1/channels/chan-foreign/sources')
        .set(asKey('write-key')).send(videoBody);
      expect(res.status).toBe(404);
      expect(videoProcessorService.queueVideosForProcessing).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // B5 spend pre-gate on writes
  // -------------------------------------------------------------------------

  describe('spend pre-gate on writes', () => {
    it('402s an over-budget key BEFORE any pipeline work', async () => {
      const res = await request(app).post('/v1/channels/chan-a/sources')
        .set(asKey('over-budget-write-key')).send({ type: 'video', youtube_video_id: KNOWN_YT_ID });

      expect(res.status).toBe(402);
      expect(res.body.title).toBe('Spend cap exceeded');
      expect(Video.create).not.toHaveBeenCalled();
      expect(videoProcessorService.queueVideosForProcessing).not.toHaveBeenCalled();
    });

    it('402s a payment_required tenant on channel creation', async () => {
      const res = await request(app).post('/v1/channels')
        .set(asKey('broke-write-key')).send({ title: 'New' });
      expect(res.status).toBe(402);
      expect(Channel.create).not.toHaveBeenCalled();
    });

    it('serves the period-consumption check from the Redis counter after the cold seed', async () => {
      await request(app).post('/v1/channels/chan-a/sources')
        .set(asKey('over-budget-write-key')).send({ type: 'video', youtube_video_id: KNOWN_YT_ID });
      await request(app).post('/v1/channels/chan-a/sources')
        .set(asKey('over-budget-write-key')).send({ type: 'video', youtube_video_id: KNOWN_YT_ID });

      // First request seeds v1:spend:key-budget:202607 from Postgres; the
      // second is answered from Redis without another DB sum
      expect(await fakeRedis.get('v1:spendusd:key-budget:202607')).toBe('6000'); // micros, new namespace (Issue #34)
      expect(programmaticApiKeyService.getPeriodConsumption).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------------------------------------------------------------
  // Redis-down degradation (documented B5 policy)
  // -------------------------------------------------------------------------

  describe('Redis-down degradation', () => {
    beforeEach(() => {
      fakeRedis.failEverything = true;
    });

    it('rate limiting fails OPEN: requests keep flowing past the limit', async () => {
      // throttled-write-key allows 1/min; with Redis down neither request is blocked
      const first = await request(app).post('/v1/channels').set(asKey('throttled-write-key')).send({ title: 'One' });
      const second = await request(app).post('/v1/channels').set(asKey('throttled-write-key')).send({ title: 'Two' });
      expect(first.status).toBe(201);
      expect(second.status).toBe(201);
    });

    it('spend enforcement does NOT fail open: falls back to Postgres and still 402s', async () => {
      const res = await request(app).post('/v1/channels/chan-a/sources')
        .set(asKey('over-budget-write-key')).send({ type: 'video', youtube_video_id: KNOWN_YT_ID });

      expect(res.status).toBe(402);
      expect(programmaticApiKeyService.getPeriodConsumption).toHaveBeenCalled();
      expect(videoProcessorService.queueVideosForProcessing).not.toHaveBeenCalled();
    });

    it('idempotency fails OPEN: writes proceed without replay protection', async () => {
      const headers = { ...asKey('write-key'), 'Idempotency-Key': 'add-src-1' };
      const first = await request(app).post('/v1/channels/chan-a/sources').set(headers)
        .send({ type: 'video', youtube_video_id: KNOWN_YT_ID });
      const second = await request(app).post('/v1/channels/chan-a/sources').set(headers)
        .send({ type: 'video', youtube_video_id: KNOWN_YT_ID });

      expect(first.status).toBe(202);
      // No replay cache: the retry re-executes and trips the duplicate guard
      expect(second.status).toBe(409);
      expect(second.headers['x-idempotency-replayed']).toBeUndefined();
    });
  });
});
