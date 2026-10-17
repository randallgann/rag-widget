import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';

/**
 * Transcript cache write path (T2-P2): key normalisation, the atomic findOrCreate, the
 * server-side copy, and recordCompletion's derivation rules and fixed order
 * (copy -> mark completed -> stamp video).
 */

const order: string[] = [];
const mockQuery = jest.fn<(...args: unknown[]) => Promise<unknown[]>>();
jest.mock('../../../../src/config/db', () => ({
  __esModule: true,
  default: { query: (...a: unknown[]) => mockQuery(...a) },
}));
jest.mock('../../../../src/config/environment', () => ({
  __esModule: true,
  config: { gcp: { projectId: 'test-project' } },
}));
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const mockCacheFindOne = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockCacheFindByPk = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockCacheUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/db/models/TranscriptCache', () => ({
  __esModule: true,
  default: {
    findOne: (...a: unknown[]) => mockCacheFindOne(...a),
    findByPk: (...a: unknown[]) => mockCacheFindByPk(...a),
    update: (...a: unknown[]) => { order.push('cache.update'); return mockCacheUpdate(...a); },
  },
}));
const mockVideoUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/db/models/Video', () => ({
  __esModule: true,
  default: { update: (...a: unknown[]) => { order.push('video.update'); return mockVideoUpdate(...a); } },
}));
const mockJobFindByPk = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/db/models/IngestJob', () => ({
  __esModule: true,
  default: { findByPk: (...a: unknown[]) => mockJobFindByPk(...a) },
}));

const mockCopy = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const files: Array<{ bucket: string; path: string }> = [];
jest.mock('@google-cloud/storage', () => ({
  Storage: jest.fn().mockImplementation(() => ({
    bucket: (bucket: string) => ({
      file: (path: string) => {
        const f = { bucket, path, copy: (dest: unknown) => { order.push('copy'); return mockCopy(f, dest); } };
        files.push(f);
        return f;
      },
    }),
  })),
}));

import { normalizeLanguage, transcriptCacheService } from '../../../../src/services/transcription/transcriptCacheService';
import type Video from '../../../../src/db/models/Video';

const ROW = { id: 'cache-1', youtubeId: 'dQw4w9WgXcQ', quality: 'standard', language: 'en' };
const video = (over: Record<string, unknown> = {}) =>
  ({ id: 'vid-1', youtubeId: 'dQw4w9WgXcQ', title: 'DB title', language: null, durationSeconds: 212,
     sourceYoutubeChannelTitle: 'DB channel', transcriptCacheId: null, ingestJobId: null, ...over }) as unknown as Video;
const completion = (over: Record<string, unknown> = {}) => ({
  message_id: 'm-1', video_id: 'vid-1', video_url: 'https://youtube.com/watch?v=dQw4w9WgXcQ',
  status: 'completed' as const, timestamp: 't', transcript_location: 'gs://worker-out/m-1/results/transcript_dQw4w9WgXcQ.json',
  ...over,
});

beforeEach(() => {
  order.length = 0;
  files.length = 0;
  jest.clearAllMocks();
  delete process.env.TRANSCRIPT_CACHE_BUCKET;
  mockQuery.mockResolvedValue([{ id: 'cache-1' }]);
  mockCacheFindOne.mockResolvedValue(ROW);
  mockCacheFindByPk.mockResolvedValue(null);
  mockCacheUpdate.mockResolvedValue([1]);
  mockVideoUpdate.mockResolvedValue([1]);
  mockCopy.mockResolvedValue(undefined);
  mockJobFindByPk.mockResolvedValue(null);
});
afterEach(() => { delete process.env.TRANSCRIPT_CACHE_BUCKET; });

describe('normalizeLanguage (the only key normaliser)', () => {
  it.each([
    ['en', 'en'], ['EN', 'en'], ['en-US', 'en-us'], ['pt-BR', 'pt-br'], ['yue', 'yue'], ['zh-Hant', 'zh-hant'],
    [' es ', 'es'], [undefined, 'en'], [null, 'en'], ['', 'en'], ['english', 'en'], ['e', 'en'],
    ['en_US', 'en'], ['en-orig-x', 'en'], ['en-toolongtag1', 'en'], ['../x', 'en'],
  ])('%p -> %p', (input, expected) => {
    expect(normalizeLanguage(input as string | null | undefined)).toBe(expected);
  });
});

describe('paths', () => {
  it('canonical path and URI are keyed by quality and normalised language', () => {
    expect(transcriptCacheService.canonicalPath('abc', 'standard', 'en')).toBe('transcript-cache/abc/standard-en.json');
    expect(transcriptCacheService.canonicalPath('abc', 'whisper', 'EN-us')).toBe('transcript-cache/abc/whisper-en-us.json');
    expect(transcriptCacheService.canonicalGcsUri('abc', 'whisper', 'en'))
      .toBe('gs://rag-widget-transcription-outputs/transcript-cache/abc/whisper-en.json');
  });

  it('honours TRANSCRIPT_CACHE_BUCKET', () => {
    process.env.TRANSCRIPT_CACHE_BUCKET = 'other-bucket';
    expect(transcriptCacheService.cacheBucket()).toBe('other-bucket');
    expect(transcriptCacheService.canonicalGcsUri('abc', 'standard', 'en'))
      .toBe('gs://other-bucket/transcript-cache/abc/standard-en.json');
  });
});

describe('findOrCreate', () => {
  it('one INSERT ... ON CONFLICT DO NOTHING, then reads the row: created when the insert returned an id', async () => {
    const result = await transcriptCacheService.findOrCreate('abc', 'standard', 'EN-US');
    expect(result).toEqual({ row: ROW, created: true });
    const [sql, opts] = mockQuery.mock.calls[0] as [string, { replacements: Record<string, string> }];
    expect(sql).toMatch(/INSERT INTO transcript_cache .*ON CONFLICT \(youtube_id, quality, language\) DO NOTHING\s+RETURNING id/s);
    expect(opts.replacements).toEqual({ youtubeId: 'abc', quality: 'standard', language: 'en-us' });
    expect(mockCacheFindOne).toHaveBeenCalledWith(expect.objectContaining({
      where: { youtubeId: 'abc', quality: 'standard', language: 'en-us' } }));
  });

  it('created=false when the row already existed (no id returned)', async () => {
    mockQuery.mockResolvedValue([]);
    await expect(transcriptCacheService.findOrCreate('abc', 'whisper', 'en')).resolves.toEqual({ row: ROW, created: false });
  });

  it('throws if the row cannot be read back', async () => {
    mockCacheFindOne.mockResolvedValue(null);
    await expect(transcriptCacheService.findOrCreate('abc', 'standard', 'en')).rejects.toThrow(/row missing/);
  });
});

describe('copyToCache', () => {
  it('server-side copies the worker object onto the canonical destination and returns its URI', async () => {
    const uri = await transcriptCacheService.copyToCache('gs://worker-out/m-1/results/t.json', 'abc', 'standard', 'en');
    expect(uri).toBe('gs://rag-widget-transcription-outputs/transcript-cache/abc/standard-en.json');
    const [source, dest] = mockCopy.mock.calls[0] as [{ bucket: string; path: string }, { bucket: string; path: string }];
    expect(source).toMatchObject({ bucket: 'worker-out', path: 'm-1/results/t.json' });
    expect(dest).toMatchObject({ bucket: 'rag-widget-transcription-outputs', path: 'transcript-cache/abc/standard-en.json' });
  });

  it('rejects a malformed source URI', async () => {
    await expect(transcriptCacheService.copyToCache('https://x/y', 'abc', 'standard', 'en')).rejects.toThrow(/Invalid GCS path/);
    expect(mockCopy).not.toHaveBeenCalled();
  });
});

describe('recordCompletion', () => {
  const run = (v: Video, c = completion()) =>
    transcriptCacheService.recordCompletion({ video: v, transcriptLocation: c.transcript_location, completion: c });
  const POINTED = { id: 'cache-req', youtubeId: 'dQw4w9WgXcQ', quality: 'standard', language: 'en', status: 'processing' };

  it('with the P1 fields: copy, then mark completed with them, then stamp the video', async () => {
    const id = await run(video(), completion({ transcript_source: 'captions', language: 'en', duration_seconds: 199.6,
                                                title: 'Worker title', channel_title: 'Worker channel' }));
    expect(id).toBe('cache-1');
    expect(order).toEqual(['copy', 'cache.update', 'video.update']);
    expect(mockCacheUpdate).toHaveBeenCalledWith(expect.objectContaining({
      status: 'completed', source: 'captions', trackLanguage: 'en', durationSeconds: 200, title: 'Worker title',
      channelTitle: 'Worker channel', error: null, completedAt: expect.any(Date) }), { where: { id: 'cache-1', status: ['processing', 'completed'] } });
    expect(mockVideoUpdate).toHaveBeenCalledWith(
      { transcriptCacheId: 'cache-1', transcriptSource: 'captions', language: 'en' }, { where: { id: 'vid-1' } });
  });

  it('without the P1 fields (legacy worker): whisper, no track language, video duration and titles', async () => {
    await run(video());
    expect(mockCacheUpdate).toHaveBeenCalledWith(expect.objectContaining({
      source: 'whisper', trackLanguage: null, durationSeconds: 212, title: 'DB title', channelTitle: 'DB channel' }), expect.anything());
    expect(mockVideoUpdate).toHaveBeenCalledWith({ transcriptCacheId: 'cache-1', transcriptSource: 'whisper' }, expect.anything());
  });

  it('an unknown transcript_source is recorded as whisper (the CHECK would reject it)', async () => {
    await run(video(), completion({ transcript_source: 'human' as unknown as 'whisper' }));
    expect(mockCacheUpdate).toHaveBeenCalledWith(expect.objectContaining({ source: 'whisper' }), expect.anything());
  });

  it('an invalid reported language is not recorded as a track language (never a guess)', async () => {
    await run(video(), completion({ language: 'english please' }));
    expect(mockCacheUpdate).toHaveBeenCalledWith(expect.objectContaining({ trackLanguage: null }), expect.anything());
    expect(mockVideoUpdate).toHaveBeenCalledWith({ transcriptCacheId: 'cache-1', transcriptSource: 'whisper' }, expect.anything());
  });

  describe('R7: the requested key is the row that completes; the track language is an attribute', () => {
    it('pointed standard/en row + reported en-US: completes THAT row at its own path, no new row, pointer kept', async () => {
      mockCacheFindByPk.mockResolvedValue(POINTED);
      await run(video({ transcriptCacheId: 'cache-req' }), completion({ transcript_source: 'captions', language: 'en-US' }));
      expect(mockQuery).not.toHaveBeenCalled();
      expect(mockCacheFindByPk).toHaveBeenCalledWith('cache-req');
      const [, dest] = mockCopy.mock.calls[0] as [unknown, { path: string }];
      expect(dest.path).toBe('transcript-cache/dQw4w9WgXcQ/standard-en.json');
      expect(mockCacheUpdate).toHaveBeenCalledWith(expect.objectContaining({
        status: 'completed', source: 'captions', trackLanguage: 'en-us',
        gcsPath: 'gs://rag-widget-transcription-outputs/transcript-cache/dQw4w9WgXcQ/standard-en.json' }),
        { where: { id: 'cache-req', status: ['processing', 'completed'] } });
      expect(mockVideoUpdate).toHaveBeenCalledWith(
        { transcriptCacheId: 'cache-req', transcriptSource: 'captions', language: 'en-us' }, { where: { id: 'vid-1' } });
    });

    it('a pointed whisper row keeps its tier even when the job says standard', async () => {
      mockCacheFindByPk.mockResolvedValue({ ...POINTED, id: 'cache-w', quality: 'whisper' });
      mockJobFindByPk.mockResolvedValue({ id: 'job-1', quality: 'standard', language: 'en' });
      await run(video({ transcriptCacheId: 'cache-w', ingestJobId: 'job-1' }));
      expect(mockJobFindByPk).not.toHaveBeenCalled();
      expect((mockCopy.mock.calls[0] as [unknown, { path: string }])[1].path).toBe('transcript-cache/dQw4w9WgXcQ/whisper-en.json');
      expect(mockCacheUpdate).toHaveBeenCalledWith(expect.anything(), { where: { id: 'cache-w', status: ['processing', 'completed'] } });
    });

    it('no pointer, job requesting en, reported en-US: findOrCreate on the REQUESTED (job) key', async () => {
      mockJobFindByPk.mockResolvedValue({ id: 'job-1', quality: 'whisper', language: 'en' });
      await run(video({ ingestJobId: 'job-1', language: 'fr' }), completion({ transcript_source: 'whisper', language: 'en-US' }));
      expect(mockQuery.mock.calls[0][1]).toMatchObject({ replacements: { youtubeId: 'dQw4w9WgXcQ', quality: 'whisper', language: 'en' } });
      expect(mockCacheUpdate).toHaveBeenCalledWith(expect.objectContaining({ trackLanguage: 'en-us' }), expect.anything());
      expect(mockVideoUpdate).toHaveBeenCalledWith(expect.objectContaining({ language: 'en-us' }), expect.anything());
    });

    it("no pointer, job without a language: the video's language is the requested one", async () => {
      mockJobFindByPk.mockResolvedValue({ id: 'job-1', quality: 'standard', language: null });
      await run(video({ ingestJobId: 'job-1', language: 'DE' }), completion({ language: 'de-AT' }));
      expect(mockQuery.mock.calls[0][1]).toMatchObject({ replacements: { quality: 'standard', language: 'de' } });
    });

    it("no pointer, no job (dashboard): standard and the video's language, else en", async () => {
      await run(video({ language: null }), completion({ language: 'en-GB' }));
      expect(mockQuery.mock.calls[0][1]).toMatchObject({ replacements: { quality: 'standard', language: 'en' } });
      expect(mockCacheFindByPk).not.toHaveBeenCalled();
      expect(mockJobFindByPk).not.toHaveBeenCalled();
      expect(mockCacheUpdate).toHaveBeenCalledWith(expect.objectContaining({ trackLanguage: 'en-gb' }), expect.anything());

      jest.clearAllMocks();
      mockQuery.mockResolvedValue([]);
      mockCacheFindOne.mockResolvedValue(ROW);
      await run(video({ language: 'pt-BR' }));
      expect(mockQuery.mock.calls[0][1]).toMatchObject({ replacements: { quality: 'standard', language: 'pt-br' } });
    });

    it('a dangling pointer falls back to the requested key', async () => {
      mockCacheFindByPk.mockResolvedValue(null);
      mockJobFindByPk.mockResolvedValue({ id: 'job-1', quality: 'whisper', language: 'es' });
      await run(video({ transcriptCacheId: 'gone', ingestJobId: 'job-1' }));
      expect(mockQuery.mock.calls[0][1]).toMatchObject({ replacements: { quality: 'whisper', language: 'es' } });
    });

    it('a missing job falls back to standard', async () => {
      mockJobFindByPk.mockResolvedValue(null);
      await run(video({ ingestJobId: 'job-gone' }));
      expect(mockQuery.mock.calls[0][1]).toMatchObject({ replacements: { quality: 'standard', language: 'en' } });
    });
  });

  it('a storage failure rethrows and never marks the row completed or stamps the video', async () => {
    mockCopy.mockRejectedValue(new Error('403 forbidden'));
    await expect(run(video())).rejects.toThrow('403 forbidden');
    expect(mockCacheUpdate).not.toHaveBeenCalled();
    expect(mockVideoUpdate).not.toHaveBeenCalled();
  });

  it('a row update failure rethrows and never stamps the video', async () => {
    mockCacheUpdate.mockRejectedValue(new Error('db down'));
    await expect(run(video())).rejects.toThrow('db down');
    expect(order).toEqual(['copy', 'cache.update']);
  });
});

describe('markFailed', () => {
  it('is an atomic processing -> failed transition and reports whether it won (R8)', async () => {
    await expect(transcriptCacheService.markFailed('cache-9', 'worker failed')).resolves.toBe(true);
    expect(mockCacheUpdate).toHaveBeenCalledWith({ status: 'failed', error: 'worker failed' }, { where: { id: 'cache-9', status: 'processing' } });
    mockCacheUpdate.mockResolvedValue([0]);
    await expect(transcriptCacheService.markFailed('cache-9', 'late')).resolves.toBe(false);
  });
});

describe('R8: a completion never overrides a failure that won', () => {
  it('a row already failed is not completed and its (refunded) waiters are not fanned out', async () => {
    mockCacheUpdate.mockResolvedValue([0]);
    await expect(transcriptCacheService.recordCompletion({ video: video(), transcriptLocation: completion().transcript_location, completion: completion() }))
      .resolves.toBe('cache-1');
    expect(order).toEqual(['copy', 'cache.update', 'video.update']);
  });
});
