import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * T2-P3 dispatch in queueVideosForProcessing — the plan's "a cache hit skips Pub/Sub".
 * hit -> cache-import job, no publish; wait -> nothing published or enqueued; create ->
 * publish with quality/language; Redis-down fallback; publish failure fails the claim.
 */

const mockPublish = jest.fn<(...args: unknown[]) => Promise<string>>();
jest.mock('../../../../src/services/messaging/pubSubService', () => ({
  __esModule: true,
  pubSubService: { publishVideoProcessingMessage: (...a: unknown[]) => mockPublish(...a) },
}));
const mockWarn = jest.fn();
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: (...a: unknown[]) => mockWarn(...a), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../../../src/config/environment', () => ({
  __esModule: true,
  config: { gcp: { processing: { defaultModelType: 'openai' } } },
}));
const mockFindAll = jest.fn<(...args: unknown[]) => Promise<unknown[]>>();
jest.mock('../../../../src/db/models/Video', () => ({ __esModule: true, default: { findAll: (...a: unknown[]) => mockFindAll(...a) } }));
jest.mock('../../../../src/db/models/Channel', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/db/models/IngestJob', () => ({ __esModule: true, default: {} }));
const mockClaim = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockFailRow = jest.fn<(...args: unknown[]) => Promise<number>>();
const mockRelease = jest.fn<(...args: unknown[]) => Promise<number>>();
jest.mock('../../../../src/services/transcription/transcriptCacheService', () => ({
  __esModule: true,
  CACHE_IMPORT_STAGE: 'cache_import',
  WAITING_CACHE_STAGE: 'waiting_cache',
  transcriptCacheService: {
    claim: (...a: unknown[]) => mockClaim(...a),
    failRowAndWaiters: (...a: unknown[]) => mockFailRow(...a),
    releaseIfCompleted: (...a: unknown[]) => mockRelease(...a),
  },
}));
const mockEnqueue = jest.fn<(...args: unknown[]) => Promise<void>>();
jest.mock('../../../../src/services/transcription/cacheImportQueue', () => ({
  __esModule: true,
  cacheImportQueue: { enqueue: (...a: unknown[]) => mockEnqueue(...a) },
}));

import { videoProcessorService } from '../../../../src/services/processing/videoProcessor';

type Updates = Array<Record<string, unknown>>;
let updates: Updates;
const row = (over: Record<string, unknown> = {}) => ({
  id: 'vid-1', youtubeId: 'dQw4w9WgXcQ', title: 'T', duration: 'PT3M', language: null, processingStatus: 'pending',
  transcriptCacheId: null, ingestJob: { quality: 'whisper', language: 'es' },
  channel: { id: 'chan-1', userId: 'user-1', name: 'Chan' },
  update: (values: Record<string, unknown>) => { updates.push(values); return Promise.resolve(); },
  ...over,
});
const queue = () => videoProcessorService.queueVideosForProcessing(['vid-1']);

beforeEach(() => {
  jest.clearAllMocks();
  updates = [];
  mockPublish.mockResolvedValue('msg-1');
  mockEnqueue.mockResolvedValue(undefined);
  mockFailRow.mockResolvedValue(0);
  mockRelease.mockResolvedValue(0);
});

describe('queueVideosForProcessing cache dispatch', () => {
  it('claims on the REQUESTED tier and language (job language, normalised in claim)', async () => {
    mockFindAll.mockResolvedValue([row()]);
    mockClaim.mockResolvedValue({ kind: 'create', row: { id: 'cache-1' } });
    await queue();
    expect(mockClaim).toHaveBeenCalledWith(expect.objectContaining({ id: 'vid-1' }), 'whisper', 'es');
  });

  it("dashboard video (no job): standard and the video's language, else en", async () => {
    mockFindAll.mockResolvedValue([row({ ingestJob: null, language: 'de' }), row({ id: 'vid-2', ingestJob: null })]);
    mockClaim.mockResolvedValue({ kind: 'create', row: { id: 'cache-1' } });
    await videoProcessorService.queueVideosForProcessing(['vid-1', 'vid-2']);
    expect(mockClaim.mock.calls.map(c => [c[1], c[2]])).toEqual([['standard', 'de'], ['standard', 'en']]);
  });

  it('a cache hit skips Pub/Sub: one cache-import job, processing/cache_import, counted', async () => {
    mockFindAll.mockResolvedValue([row()]);
    mockClaim.mockResolvedValue({ kind: 'hit', row: { id: 'cache-9' } });
    await expect(queue()).resolves.toBe(1);
    expect(mockPublish).not.toHaveBeenCalled();
    expect(mockEnqueue).toHaveBeenCalledTimes(1);
    expect(mockEnqueue).toHaveBeenCalledWith({ videoId: 'vid-1', cacheId: 'cache-9' });
    expect(updates).toEqual([expect.objectContaining({
      transcriptCacheId: 'cache-9', processingStatus: 'processing', processingProgress: 0, processingStage: 'cache_import' })]);
  });

  it('wait: nothing published or enqueued, pending/waiting_cache, completion race re-checked, counted', async () => {
    mockFindAll.mockResolvedValue([row()]);
    mockClaim.mockResolvedValue({ kind: 'wait', row: { id: 'cache-5' } });
    await expect(queue()).resolves.toBe(1);
    expect(mockPublish).not.toHaveBeenCalled();
    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(updates).toEqual([expect.objectContaining({
      transcriptCacheId: 'cache-5', processingStatus: 'pending', processingStage: 'waiting_cache' })]);
    expect(mockRelease).toHaveBeenCalledWith('cache-5');
  });

  it('create: stamps the row, publishes with quality/language, then processing', async () => {
    mockFindAll.mockResolvedValue([row()]);
    mockClaim.mockResolvedValue({ kind: 'create', row: { id: 'cache-1' } });
    await expect(queue()).resolves.toBe(1);
    expect(mockPublish).toHaveBeenCalledWith(expect.objectContaining({ quality: 'whisper', language: 'es', model_type: 'openai' }));
    expect(updates).toEqual([{ transcriptCacheId: 'cache-1' }, { processingStatus: 'processing', processingProgress: 0 }]);
  });

  it('hit with the enqueue failing (Redis down) falls back to publishing, unpointed', async () => {
    mockFindAll.mockResolvedValue([row()]);
    mockClaim.mockResolvedValue({ kind: 'hit', row: { id: 'cache-9' } });
    mockEnqueue.mockRejectedValue(new Error('cache-import enqueue timed out after 5000ms'));
    await expect(queue()).resolves.toBe(1);
    expect(mockPublish).toHaveBeenCalledTimes(1);
    expect(mockWarn).toHaveBeenCalledWith(expect.stringContaining('publishing for transcription instead'));
    expect(updates[1]).toEqual({ transcriptCacheId: null, processingStage: null });
    expect(mockFailRow).not.toHaveBeenCalled();
  });

  it('create with the publish failing fails the claimed row and its waiters, and the video is not queued', async () => {
    mockFindAll.mockResolvedValue([row()]);
    mockClaim.mockResolvedValue({ kind: 'create', row: { id: 'cache-1' } });
    mockPublish.mockRejectedValue(new Error('pubsub down'));
    await expect(queue()).resolves.toBe(0);
    expect(mockFailRow).toHaveBeenCalledWith('cache-1', 'Failed to queue for processing: pubsub down');
    expect(updates).toEqual([{ transcriptCacheId: 'cache-1' }]);
  });

  it('a completed video being re-processed skips the claim, drops its pointer, and publishes', async () => {
    mockFindAll.mockResolvedValue([row({ processingStatus: 'completed', transcriptCacheId: 'cache-old' })]);
    await expect(queue()).resolves.toBe(1);
    expect(mockClaim).not.toHaveBeenCalled();
    expect(updates[0]).toEqual({ transcriptCacheId: null });
    expect(mockPublish).toHaveBeenCalledTimes(1);
  });

  it('a claim error leaves the video unqueued (the caller fails and refunds it)', async () => {
    mockFindAll.mockResolvedValue([row()]);
    mockClaim.mockRejectedValue(new Error('db down'));
    await expect(queue()).resolves.toBe(0);
    expect(mockPublish).not.toHaveBeenCalled();
  });
});
