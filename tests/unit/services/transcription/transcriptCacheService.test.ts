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

const ROW = { id: 'cache-1', quality: 'standard' };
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

  it('with the P1 fields: copy, then mark completed with them, then stamp the video', async () => {
    const id = await run(video(), completion({ transcript_source: 'captions', language: 'en-US', duration_seconds: 199.6,
                                                title: 'Worker title', channel_title: 'Worker channel' }));
    expect(id).toBe('cache-1');
    expect(order).toEqual(['copy', 'cache.update', 'video.update']);
    expect(mockQuery.mock.calls[0][1]).toMatchObject({ replacements: { youtubeId: 'dQw4w9WgXcQ', quality: 'standard', language: 'en-us' } });
    expect(mockCacheUpdate).toHaveBeenCalledWith(expect.objectContaining({
      status: 'completed', source: 'captions', durationSeconds: 200, title: 'Worker title', channelTitle: 'Worker channel',
      gcsPath: 'gs://rag-widget-transcription-outputs/transcript-cache/dQw4w9WgXcQ/standard-en-us.json',
      error: null, completedAt: expect.any(Date) }), { where: { id: 'cache-1' } });
    expect(mockVideoUpdate).toHaveBeenCalledWith(
      { transcriptCacheId: 'cache-1', transcriptSource: 'captions', language: 'en-us' }, { where: { id: 'vid-1' } });
  });

  it('without the P1 fields (legacy worker): whisper, video language else en, video duration and titles', async () => {
    await run(video());
    expect(mockCacheUpdate).toHaveBeenCalledWith(expect.objectContaining({
      source: 'whisper', durationSeconds: 212, title: 'DB title', channelTitle: 'DB channel' }), expect.anything());
    expect(mockVideoUpdate).toHaveBeenCalledWith(expect.objectContaining({ transcriptSource: 'whisper', language: 'en' }), expect.anything());

    jest.clearAllMocks();
    mockQuery.mockResolvedValue([]);
    mockCacheFindOne.mockResolvedValue(ROW);
    await run(video({ language: 'DE', durationSeconds: null, title: null, sourceYoutubeChannelTitle: null }));
    expect(mockVideoUpdate).toHaveBeenCalledWith(expect.objectContaining({ language: 'de' }), expect.anything());
    expect(mockCacheUpdate).toHaveBeenCalledWith(expect.objectContaining({ durationSeconds: null, title: null, channelTitle: null }), expect.anything());
  });

  it('an unknown transcript_source is recorded as whisper (the CHECK would reject it)', async () => {
    await run(video(), completion({ transcript_source: 'human' as unknown as 'whisper' }));
    expect(mockCacheUpdate).toHaveBeenCalledWith(expect.objectContaining({ source: 'whisper' }), expect.anything());
  });

  describe('quality derivation', () => {
    it('defaults to standard (dashboard video: no cache pointer, no job)', async () => {
      await run(video());
      expect(mockQuery.mock.calls[0][1]).toMatchObject({ replacements: { quality: 'standard' } });
      expect(mockCacheFindByPk).not.toHaveBeenCalled();
      expect(mockJobFindByPk).not.toHaveBeenCalled();
    });

    it("uses the ingest job's quality", async () => {
      mockJobFindByPk.mockResolvedValue({ id: 'job-1', quality: 'whisper' });
      await run(video({ ingestJobId: 'job-1' }));
      expect(mockJobFindByPk).toHaveBeenCalledWith('job-1', expect.anything());
      expect(mockQuery.mock.calls[0][1]).toMatchObject({ replacements: { quality: 'whisper' } });
      expect((mockCacheUpdate.mock.calls[0][0] as { gcsPath: string }).gcsPath).toMatch(/\/whisper-en\.json$/);
    });

    it('the pointed cache row wins over the job', async () => {
      mockCacheFindByPk.mockResolvedValue({ id: 'cache-0', quality: 'whisper' });
      mockJobFindByPk.mockResolvedValue({ id: 'job-1', quality: 'standard' });
      await run(video({ transcriptCacheId: 'cache-0', ingestJobId: 'job-1' }));
      expect(mockQuery.mock.calls[0][1]).toMatchObject({ replacements: { quality: 'whisper' } });
      expect(mockJobFindByPk).not.toHaveBeenCalled();
    });

    it('a dangling pointer falls through to the job, then standard', async () => {
      mockJobFindByPk.mockResolvedValue({ id: 'job-1', quality: 'whisper' });
      await run(video({ transcriptCacheId: 'gone', ingestJobId: 'job-1' }));
      expect(mockQuery.mock.calls[0][1]).toMatchObject({ replacements: { quality: 'whisper' } });
      jest.clearAllMocks();
      mockQuery.mockResolvedValue([{ id: 'cache-1' }]);
      mockCacheFindOne.mockResolvedValue(ROW);
      mockCacheFindByPk.mockResolvedValue(null);
      mockJobFindByPk.mockResolvedValue(null);
      await run(video({ transcriptCacheId: 'gone', ingestJobId: 'job-gone' }));
      expect(mockQuery.mock.calls[0][1]).toMatchObject({ replacements: { quality: 'standard' } });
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
  it('sets status failed with the error', async () => {
    await transcriptCacheService.markFailed('cache-9', 'worker failed');
    expect(mockCacheUpdate).toHaveBeenCalledWith({ status: 'failed', error: 'worker failed' }, { where: { id: 'cache-9' } });
  });
});
