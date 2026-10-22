import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { Request, Response, NextFunction } from 'express';

/** T2-P4 GET /v1/videos/{youtubeId}/transcript. */

jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
const mockAuthorize = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/services/programmaticApiKey/authorization', () => ({
  __esModule: true,
  authorizeCollectionAccess: (...a: unknown[]) => mockAuthorize(...a),
}));
const mockVideoFindOne = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/db/models/Video', () => ({ __esModule: true, default: { findOne: (...a: unknown[]) => mockVideoFindOne(...a) } }));
const mockJobFindByPk = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/db/models/IngestJob', () => ({ __esModule: true, default: { findByPk: (...a: unknown[]) => mockJobFindByPk(...a) } }));
const mockRowFindByPk = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockRowFindOne = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/db/models/TranscriptCache', () => ({
  __esModule: true,
  default: { findByPk: (...a: unknown[]) => mockRowFindByPk(...a), findOne: (...a: unknown[]) => mockRowFindOne(...a) },
}));
const mockRead = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/services/transcription/transcriptCacheService', () => ({
  __esModule: true,
  normalizeLanguage: (l?: string | null) => (l && /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/i.test(l.trim()) ? l.trim().toLowerCase() : 'en'),
  transcriptCacheService: { readTranscript: (...a: unknown[]) => mockRead(...a) },
}));

import { getVideoTranscript, formatTimestamp } from '../../../../src/api/controllers/v1/v1TranscriptController';
import { ProblemError, problems } from '../../../../src/api/middlewares/problemDetails';

const YT = 'dQw4w9WgXcQ';
const COLLECTION = { id: 'coll-1', kind: 'collection' };
const VIDEO = { id: 'vid-1', youtubeId: YT, title: 'Video title', language: 'en-us', transcriptCacheId: 'cache-1', ingestJobId: 'job-1' };
const ROW = { id: 'cache-1', status: 'completed', source: 'captions', language: 'en', trackLanguage: 'en-us',
              durationSeconds: 3725, title: 'Cached title', gcsPath: 'gs://b/transcript-cache/x/standard-en.json' };
const DATA = { video_id: '', video_title: '', video_url: '', segments: [
  { text: 'Spoken Words: hello there', start_time: 0, end_time: 61.5 },
  { text: 'no prefix here', start_time: 3661.9, end_time: 3725 },
] };

type Result = { status: number; body?: unknown; text?: string; type?: string; headers: Record<string, string>; error?: unknown };
async function call(params: Record<string, string>, query: Record<string, unknown>): Promise<Result> {
  const result: Result = { status: 200, headers: {} };
  const res = {
    setHeader: (k: string, v: string) => { result.headers[k] = v; },
    type: (t: string) => { result.type = t; return res; },
    send: (t: string) => { result.text = t; return res; },
    json: (b: unknown) => { result.body = b; return res; },
  } as unknown as Response;
  const req = { principal: { keyId: 'key-1', ownerUserId: 'u-1', scopes: ['read'] }, params, query } as unknown as Request;
  const next: NextFunction = (error?: unknown) => {
    result.error = error;
    result.status = error instanceof ProblemError ? error.status : 500;
  };
  await getVideoTranscript(req, res, next);
  return result;
}
const ok = (query: Record<string, unknown> = {}) => call({ youtubeId: YT }, { collection_id: 'coll-1', ...query });

beforeEach(() => {
  jest.clearAllMocks();
  mockAuthorize.mockResolvedValue(COLLECTION);
  mockVideoFindOne.mockResolvedValue(VIDEO);
  mockRowFindByPk.mockResolvedValue(ROW);
  mockRowFindOne.mockResolvedValue(null);
  mockJobFindByPk.mockResolvedValue({ id: 'job-1', language: 'en' });
  mockRead.mockResolvedValue(DATA);
});

describe('validation (400)', () => {
  it.each([['short'], ['dQw4w9WgXc!'], ['dQw4w9WgXcQQ']])('bad youtubeId %p', async (id) => {
    const r = await call({ youtubeId: id }, { collection_id: 'coll-1' });
    expect(r.status).toBe(400);
    expect((r.error as ProblemError).errors).toEqual([expect.objectContaining({ field: 'youtubeId' })]);
  });
  it('missing collection_id', async () => {
    const r = await call({ youtubeId: YT }, {});
    expect(r.status).toBe(400);
    expect((r.error as ProblemError).errors?.[0].field).toBe('collection_id');
  });
  it.each([['xml'], [['json', 'text']]])('bad format %p', async (format) => {
    const r = await ok({ format });
    expect(r.status).toBe(400);
    expect((r.error as ProblemError).errors?.[0].field).toBe('format');
  });
});

describe('404s', () => {
  it('collection not owned / not a collection: the authorization 404 propagates', async () => {
    mockAuthorize.mockRejectedValue(problems.notFound("Collection 'coll-1' does not exist."));
    const r = await ok();
    expect(r.status).toBe(404);
    expect(mockAuthorize).toHaveBeenCalledWith(expect.objectContaining({ keyId: 'key-1' }), 'coll-1', 'read');
  });
  it('no completed video in the collection', async () => {
    mockVideoFindOne.mockResolvedValue(null);
    const r = await ok();
    expect(r.status).toBe(404);
    expect(mockVideoFindOne).toHaveBeenCalledWith({ where: { channelId: 'coll-1', youtubeId: YT, processingStatus: 'completed' } });
    expect((r.error as ProblemError).detail).toBe(`No completed transcript for video '${YT}' in collection 'coll-1'.`);
  });
  it('no cache row (pointer and fallback both miss): the detail says it predates the cache', async () => {
    mockRowFindByPk.mockResolvedValue(null);
    const r = await ok();
    expect(r.status).toBe(404);
    expect((r.error as ProblemError).detail).toMatch(/predates the transcript cache/);
    expect(mockRead).not.toHaveBeenCalled();
  });
});

describe('cache row lookup', () => {
  it('a non-completed pointed row falls back by the REQUESTED language (job), whisper first', async () => {
    mockRowFindByPk.mockResolvedValue({ ...ROW, status: 'processing' });
    mockRowFindOne.mockResolvedValue(ROW);
    await ok();
    expect(mockRowFindOne).toHaveBeenCalledWith({
      where: { youtubeId: YT, status: 'completed', language: 'en' },
      order: [['quality', 'DESC'], ['updatedAt', 'DESC']],
    });
  });
  it("no job: the video's language; neither: en", async () => {
    mockVideoFindOne.mockResolvedValue({ ...VIDEO, transcriptCacheId: null, ingestJobId: null, language: 'DE' });
    mockRowFindOne.mockResolvedValue(ROW);
    await ok();
    expect((mockRowFindOne.mock.calls[0][0] as { where: { language: string } }).where.language).toBe('de');
    mockVideoFindOne.mockResolvedValue({ ...VIDEO, transcriptCacheId: null, ingestJobId: null, language: null });
    await ok();
    expect((mockRowFindOne.mock.calls[1][0] as { where: { language: string } }).where.language).toBe('en');
  });
});

describe('200', () => {
  it('json: exact field set, prefix stripped, Cache-Control', async () => {
    const r = await ok();
    expect(r.status).toBe(200);
    expect(r.headers['Cache-Control']).toBe('private, max-age=3600');
    expect(r.body).toEqual({
      youtube_id: YT, source_id: 'vid-1', collection_id: 'coll-1', transcript_source: 'captions',
      language: 'en', track_language: 'en-us', duration_seconds: 3725, title: 'Cached title',
      segments: [
        { start_seconds: 0, end_seconds: 61.5, text: 'hello there' },
        { start_seconds: 3661.9, end_seconds: 3725, text: 'no prefix here' },
      ],
    });
    expect(mockRead).toHaveBeenCalledWith(ROW);
  });
  it('json: nullable track language and the video title when the row has none', async () => {
    mockRowFindByPk.mockResolvedValue({ ...ROW, trackLanguage: null, title: null, source: null, durationSeconds: null });
    const body = (await ok()).body as Record<string, unknown>;
    expect(body).toMatchObject({ track_language: null, title: 'Video title', transcript_source: null, duration_seconds: null });
  });
  it('text: one [H:MM:SS] line per segment, text/plain utf-8', async () => {
    const r = await ok({ format: 'text' });
    expect(r.type).toBe('text/plain; charset=utf-8');
    expect(r.text).toBe('[0:00:00] hello there\n[1:01:01] no prefix here');
    expect(r.headers['Cache-Control']).toBe('private, max-age=3600');
  });
});

it('a GCS read failure becomes a 500 (v1 error handler)', async () => {
  mockRead.mockRejectedValue(new Error('gcs 503'));
  const r = await ok();
  expect(r.status).toBe(500);
  expect(r.error).toBeInstanceOf(Error);
});

it('formatTimestamp', () => {
  expect([0, 59.9, 60, 3599, 3600, 36000].map(formatTimestamp)).toEqual(['0:00:00', '0:00:59', '0:01:00', '0:59:59', '1:00:00', '10:00:00']);
});

describe('by collection token (T3)', () => {
  const tokenPrincipal = {
    authMode: 'x402', keyId: 'ct', publicKeyId: 'ct', ownerUserId: 'u-1', scopes: ['read'],
    allChannels: false, allowedChannelIds: ['coll-1'], rateLimitPerMinute: 60, budgetUsdMicrosPeriod: null,
  };
  async function callAs(principal: unknown, query: Record<string, unknown>): Promise<Result> {
    const result: Result = { status: 200, headers: {} };
    const res = {
      setHeader: (k: string, v: string) => { result.headers[k] = v; },
      json: (b: unknown) => { result.body = b; return res; },
    } as unknown as Response;
    const req = { principal, params: { youtubeId: YT }, query } as unknown as Request;
    await getVideoTranscript(req, res, (error?: unknown) => {
      result.error = error;
      result.status = error instanceof ProblemError ? error.status : 500;
    });
    return result;
  }

  it("200 without collection_id: the token's own collection is authorized and read", async () => {
    const r = await callAs(tokenPrincipal, {});
    expect(r.status).toBe(200);
    expect(mockAuthorize).toHaveBeenCalledWith(tokenPrincipal, 'coll-1', 'read');
    expect(mockVideoFindOne).toHaveBeenCalledWith({ where: { channelId: 'coll-1', youtubeId: YT, processingStatus: 'completed' } });
    expect(r.body).toMatchObject({ collection_id: 'coll-1', youtube_id: YT });
  });

  it("404 for a video that is not in the token's collection", async () => {
    mockVideoFindOne.mockResolvedValue(null);
    const r = await callAs(tokenPrincipal, {});
    expect(r.status).toBe(404);
  });

  it('an explicit collection_id still goes through the authorization gate (which scopes the token)', async () => {
    mockAuthorize.mockRejectedValue(problems.forbidden("This key is not scoped to channel 'coll-2'."));
    const r = await callAs(tokenPrincipal, { collection_id: 'coll-2' });
    expect(mockAuthorize).toHaveBeenCalledWith(tokenPrincipal, 'coll-2', 'read');
    expect(r.status).toBe(403);
  });

  it('a key principal without collection_id is still a 400 (no default)', async () => {
    const r = await callAs({ keyId: 'key-1', ownerUserId: 'u-1', scopes: ['read'], allChannels: true, allowedChannelIds: [] }, {});
    expect(r.status).toBe(400);
  });
});
