import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { Op } from 'sequelize';

/** T2-P3 cache-import worker: handler and final-failure handling (BullMQ itself is not run). */

jest.mock('bullmq', () => ({ Worker: jest.fn() }));
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
const mockVideoFindByPk = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockVideoUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/db/models/Video', () => ({
  __esModule: true,
  default: { findByPk: (...a: unknown[]) => mockVideoFindByPk(...a), update: (...a: unknown[]) => mockVideoUpdate(...a) },
}));
const mockRowFindByPk = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/db/models/TranscriptCache', () => ({
  __esModule: true,
  default: { findByPk: (...a: unknown[]) => mockRowFindByPk(...a) },
}));
const mockRead = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockCacheTerminal = jest.fn<(...args: unknown[]) => Promise<void>>();
jest.mock('../../../../src/services/transcription/transcriptCacheService', () => ({
  __esModule: true,
  transcriptCacheService: {
    readTranscript: (...a: unknown[]) => mockRead(...a),
    onVideoTerminal: (...a: unknown[]) => mockCacheTerminal(...a),
  },
}));
const mockImport = jest.fn<(...args: unknown[]) => Promise<void>>();
const mockEmit = jest.fn();
jest.mock('../../../../src/services/transcription/transcriptMemoryService', () => ({
  __esModule: true,
  transcriptMemoryService: { importTranscriptForVideo: (...a: unknown[]) => mockImport(...a), emit: (...a: unknown[]) => mockEmit(...a) },
}));
const mockIngestTerminal = jest.fn<(...args: unknown[]) => Promise<void>>();
jest.mock('../../../../src/services/ingest/ingestJobService', () => ({
  __esModule: true,
  ingestJobService: { onVideoTerminal: (...a: unknown[]) => mockIngestTerminal(...a) },
}));

const mockResolveOwner = jest.fn<(...args: unknown[]) => Promise<string | null>>();
jest.mock('../../../../src/services/processing/videoProcStatusSubscriber', () => ({
  __esModule: true,
  resolveVideoOwnerUserId: (...a: unknown[]) => mockResolveOwner(...a),
}));

import { handleCacheImport, handleCacheImportFailure } from '../../../../src/services/transcription/cacheImportWorker';

const VIDEO = { id: 'vid-1', youtubeId: 'dQw4w9WgXcQ', processingStatus: 'processing', transcriptCacheId: 'cache-1' };
const ROW = { id: 'cache-1', status: 'completed', gcsPath: 'gs://b/transcript-cache/dQw4w9WgXcQ/standard-en.json' };
const DATA = { video_id: '', video_title: 'T', video_url: '', segments: [{ text: 'hi', start_time: 0, end_time: 60 }] };
const job = { id: 'cache-import-vid-1', data: { videoId: 'vid-1', cacheId: 'cache-1' } };

beforeEach(() => {
  jest.clearAllMocks();
  mockVideoFindByPk.mockResolvedValue(VIDEO);
  mockRowFindByPk.mockResolvedValue(ROW);
  mockRead.mockResolvedValue(DATA);
  mockImport.mockResolvedValue(undefined);
  mockVideoUpdate.mockResolvedValue([1]);
  mockIngestTerminal.mockResolvedValue(undefined);
  mockCacheTerminal.mockResolvedValue(undefined);
  mockResolveOwner.mockResolvedValue('user-A');
});

describe('handleCacheImport', () => {
  it('reads the cached object then imports it with fromCache', async () => {
    await expect(handleCacheImport(job)).resolves.toEqual({ imported: true });
    expect(mockRead).toHaveBeenCalledWith(ROW);
    expect(mockImport).toHaveBeenCalledWith(VIDEO, DATA, { fromCache: true, videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' });
    expect(mockRead.mock.invocationCallOrder[0]).toBeLessThan(mockImport.mock.invocationCallOrder[0]);
  });

  it('stamps the video with the row source and track language after the import completes it', async () => {
    mockRowFindByPk.mockResolvedValue({ ...ROW, source: 'captions', language: 'en', trackLanguage: 'en-us' });
    await handleCacheImport(job);
    expect(mockVideoUpdate).toHaveBeenCalledWith({ transcriptSource: 'captions', language: 'en-us' }, { where: { id: 'vid-1' } });
    expect(mockImport.mock.invocationCallOrder[0]).toBeLessThan(mockVideoUpdate.mock.invocationCallOrder[0]);
  });

  it('without a track language the row key language is stamped', async () => {
    mockRowFindByPk.mockResolvedValue({ ...ROW, source: 'whisper', language: 'es', trackLanguage: null });
    await handleCacheImport(job);
    expect(mockVideoUpdate).toHaveBeenCalledWith({ transcriptSource: 'whisper', language: 'es' }, { where: { id: 'vid-1' } });
  });

  it('a failed import stamps nothing; a failed stamp does not fail the completed import', async () => {
    mockImport.mockRejectedValueOnce(new Error('kernel down'));
    await expect(handleCacheImport(job)).rejects.toThrow('kernel down');
    expect(mockVideoUpdate).not.toHaveBeenCalled();
    mockVideoUpdate.mockRejectedValueOnce(new Error('db blip'));
    await expect(handleCacheImport(job)).resolves.toEqual({ imported: true });
  });

  it('skips an already completed video (a duplicate job) without importing', async () => {
    mockVideoFindByPk.mockResolvedValue({ ...VIDEO, processingStatus: 'completed' });
    await expect(handleCacheImport(job)).resolves.toEqual({ skipped: 'already completed' });
    expect(mockImport).not.toHaveBeenCalled();
  });

  it('skips a missing video', async () => {
    mockVideoFindByPk.mockResolvedValue(null);
    await expect(handleCacheImport(job)).resolves.toEqual({ skipped: 'video not found' });
  });

  it('skips a video that no longer points at the row (taken over by a fallback publish)', async () => {
    mockVideoFindByPk.mockResolvedValue({ ...VIDEO, transcriptCacheId: null });
    await expect(handleCacheImport(job)).resolves.toMatchObject({ skipped: expect.stringContaining('no longer points') });
    expect(mockImport).not.toHaveBeenCalled();
  });

  it('throws (retry) when the row is not completed or gone', async () => {
    mockRowFindByPk.mockResolvedValue({ ...ROW, status: 'processing' });
    await expect(handleCacheImport(job)).rejects.toThrow(/not completed \(processing\)/);
    mockRowFindByPk.mockResolvedValue(null);
    await expect(handleCacheImport(job)).rejects.toThrow(/missing/);
    expect(mockImport).not.toHaveBeenCalled();
  });

  it('a GCS read failure throws so BullMQ retries', async () => {
    mockRead.mockRejectedValue(new Error('gcs 503'));
    await expect(handleCacheImport(job)).rejects.toThrow('gcs 503');
  });
});

describe('handleCacheImportFailure (after the last attempt)', () => {
  it('fails the video only while it is in flight (#34 R22), refunds it, and broadcasts', async () => {
    await handleCacheImportFailure(job.data, new Error('gcs 503'));
    expect(mockVideoUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ processingStatus: 'failed', processingError: 'Cache import failed: gcs 503' }),
      { where: { id: 'vid-1', processingStatus: { [Op.in]: ['pending', 'processing'] } } });
    expect(mockIngestTerminal).toHaveBeenCalledWith('vid-1', 'failed', 'Cache import failed: gcs 503');
    expect(mockCacheTerminal).toHaveBeenCalledWith('vid-1', 'failed', 'Cache import failed: gcs 503');
    expect(mockEmit).toHaveBeenCalledWith('statusUpdate', expect.objectContaining({ databaseId: 'vid-1', processingStatus: 'failed' }));
  });

  it('#34 R22: an ingest video\'s failure is pinned to the job read, and that job is the one refunded', async () => {
    mockVideoFindByPk.mockResolvedValue({ ...VIDEO, ingestJobId: 'job-A' });
    await handleCacheImportFailure(job.data, new Error('gcs 503'));
    expect(mockVideoUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ processingStatus: 'failed' }),
      { where: { id: 'vid-1', processingStatus: { [Op.in]: ['pending', 'processing'] }, ingestJobId: 'job-A' } });
    expect(mockIngestTerminal).toHaveBeenCalledWith('vid-1', 'failed', 'Cache import failed: gcs 503', { ingestJobId: 'job-A' });
  });

  it('the failure event carries the owner resolved from the video channel (issue #6)', async () => {
    mockVideoFindByPk.mockResolvedValue({ ...VIDEO, channelId: 'ch-1' });
    await handleCacheImportFailure(job.data, new Error('gcs 503'));
    expect(mockVideoFindByPk).toHaveBeenCalledWith('vid-1', { attributes: ['id', 'youtubeId', 'channelId'] });
    expect(mockResolveOwner).toHaveBeenCalledWith(expect.objectContaining({ id: 'vid-1', channelId: 'ch-1' }));
    expect(mockEmit).toHaveBeenCalledWith('statusUpdate', expect.objectContaining({ databaseId: 'vid-1', ownerUserId: 'user-A' }));
  });

  it('the failure event carries a null owner when the channel or the video is missing (fail closed)', async () => {
    mockResolveOwner.mockResolvedValue(null);
    await handleCacheImportFailure(job.data, new Error('gcs 503'));
    expect(mockEmit).toHaveBeenCalledWith('statusUpdate', expect.objectContaining({ ownerUserId: null }));

    mockEmit.mockClear();
    mockResolveOwner.mockClear();
    mockVideoFindByPk.mockResolvedValue(null);
    await handleCacheImportFailure(job.data, new Error('gcs 503'));
    expect(mockResolveOwner).not.toHaveBeenCalled();
    expect(mockEmit).toHaveBeenCalledWith('statusUpdate', expect.objectContaining({ ownerUserId: null }));
  });

  it('a video that completed meanwhile is left alone and not refunded', async () => {
    mockVideoUpdate.mockResolvedValue([0]);
    await handleCacheImportFailure(job.data, new Error('late'));
    expect(mockIngestTerminal).not.toHaveBeenCalled();
    expect(mockEmit).not.toHaveBeenCalled();
  });

  it('never throws', async () => {
    mockVideoUpdate.mockRejectedValue(new Error('db down'));
    await expect(handleCacheImportFailure(job.data, new Error('x'))).resolves.toBeUndefined();
  });
});
