import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * T2-P3 fan-out and creator failure: recordCompletion releases every waiter; a failing
 * creator fails the row and fails + refunds every waiter; a waiter or a cache-import video
 * failing never touches the row.
 */

jest.mock('../../../../src/config/db', () => ({ __esModule: true, default: { query: jest.fn(), transaction: jest.fn() } }));
jest.mock('../../../../src/config/environment', () => ({ __esModule: true, config: { gcp: { projectId: 'p' } } }));
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@google-cloud/storage', () => ({
  Storage: jest.fn().mockImplementation(() => ({
    bucket: () => ({ file: () => ({ copy: () => Promise.resolve() }) }),
  })),
}));
const mockEnqueue = jest.fn<(...args: unknown[]) => Promise<void>>();
jest.mock('../../../../src/services/transcription/cacheImportQueue', () => ({
  __esModule: true,
  cacheImportQueue: { enqueue: (...a: unknown[]) => mockEnqueue(...a) },
}));
const mockVideoFindAll = jest.fn<(...args: unknown[]) => Promise<unknown[]>>();
const mockVideoFindByPk = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockVideoUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/db/models/Video', () => ({
  __esModule: true,
  default: {
    findAll: (...a: unknown[]) => mockVideoFindAll(...a),
    findByPk: (...a: unknown[]) => mockVideoFindByPk(...a),
    update: (...a: unknown[]) => mockVideoUpdate(...a),
  },
}));
const mockRowFindByPk = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockRowUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/db/models/TranscriptCache', () => ({
  __esModule: true,
  default: { findByPk: (...a: unknown[]) => mockRowFindByPk(...a), update: (...a: unknown[]) => mockRowUpdate(...a) },
}));
jest.mock('../../../../src/db/models/IngestJob', () => ({ __esModule: true, default: {} }));
const mockIngestTerminal = jest.fn<(...args: unknown[]) => Promise<void>>();
jest.mock('../../../../src/services/ingest/ingestJobService', () => ({
  __esModule: true,
  ingestJobService: { onVideoTerminal: (...a: unknown[]) => mockIngestTerminal(...a) },
}));

import { transcriptCacheService } from '../../../../src/services/transcription/transcriptCacheService';
import type Video from '../../../../src/db/models/Video';

const ROW = { id: 'cache-1', youtubeId: 'dQw4w9WgXcQ', quality: 'standard', language: 'en', status: 'processing' };
const WAITERS = [{ id: 'w-1' }, { id: 'w-2' }];
const creator = { id: 'creator', youtubeId: 'dQw4w9WgXcQ', transcriptCacheId: 'cache-1', title: 'T', durationSeconds: 60 } as unknown as Video;
const completion = { message_id: 'm', video_id: 'creator', video_url: 'u', status: 'completed' as const, timestamp: 't',
                     transcript_location: 'gs://out/m/results/t.json', transcript_source: 'captions' as const, language: 'en' };
const waiterWhere = { transcriptCacheId: 'cache-1', processingStatus: 'pending', processingStage: 'waiting_cache' };

beforeEach(() => {
  jest.clearAllMocks();
  mockRowFindByPk.mockResolvedValue(ROW);
  mockRowUpdate.mockResolvedValue([1]);
  mockVideoUpdate.mockResolvedValue([1]);
  mockVideoFindAll.mockResolvedValue(WAITERS);
  mockEnqueue.mockResolvedValue(undefined);
  mockIngestTerminal.mockResolvedValue(undefined);
});

describe('fan-out on completion', () => {
  it('recordCompletion enqueues one job per waiter and flips them to processing/cache_import', async () => {
    await transcriptCacheService.recordCompletion({ video: creator, transcriptLocation: completion.transcript_location, completion });
    expect(mockVideoFindAll).toHaveBeenCalledWith(expect.objectContaining({ where: waiterWhere }));
    expect(mockEnqueue.mock.calls.map(c => c[0])).toEqual([{ videoId: 'w-1', cacheId: 'cache-1' }, { videoId: 'w-2', cacheId: 'cache-1' }]);
    const flips = mockVideoUpdate.mock.calls.filter(c => (c[0] as { processingStage?: string }).processingStage === 'cache_import');
    expect(flips.map(c => c[1])).toEqual([
      { where: { id: 'w-1', processingStatus: 'pending' } }, { where: { id: 'w-2', processingStatus: 'pending' } }]);
  });

  it('runs for a late duplicate completion of an already-completed row too', async () => {
    mockRowFindByPk.mockResolvedValue({ ...ROW, status: 'completed' });
    await transcriptCacheService.recordCompletion({ video: creator, transcriptLocation: completion.transcript_location, completion });
    expect(mockEnqueue).toHaveBeenCalledTimes(2);
  });

  it('an enqueue failure leaves that waiter in waiting_cache and the hook still resolves', async () => {
    mockEnqueue.mockRejectedValueOnce(new Error('redis down'));
    await expect(transcriptCacheService.recordCompletion({ video: creator, transcriptLocation: completion.transcript_location, completion }))
      .resolves.toBe('cache-1');
    const flipped = mockVideoUpdate.mock.calls
      .filter(c => (c[0] as { processingStage?: string }).processingStage === 'cache_import')
      .map(c => (c[1] as { where: { id: string } }).where.id);
    expect(flipped).toEqual(['w-2']);
  });

  it('a failing waiter lookup never throws out of the hook', async () => {
    mockVideoFindAll.mockRejectedValue(new Error('db blip'));
    await expect(transcriptCacheService.fanOut('cache-1')).resolves.toBe(0);
  });

  it('releaseIfCompleted fans out only for a completed row', async () => {
    mockRowFindByPk.mockResolvedValue({ id: 'cache-1', status: 'processing' });
    await expect(transcriptCacheService.releaseIfCompleted('cache-1')).resolves.toBe(0);
    expect(mockEnqueue).not.toHaveBeenCalled();
    mockRowFindByPk.mockResolvedValue({ id: 'cache-1', status: 'completed' });
    await expect(transcriptCacheService.releaseIfCompleted('cache-1')).resolves.toBe(2);
  });
});

describe('onVideoTerminal (creator failure)', () => {
  it('a failing creator marks its processing row failed and fails + refunds each waiter', async () => {
    mockVideoFindByPk.mockResolvedValue({ id: 'creator', transcriptCacheId: 'cache-1', processingStage: 'error' });
    await transcriptCacheService.onVideoTerminal('creator', 'failed', 'Replicate down');
    expect(mockRowUpdate).toHaveBeenCalledWith({ status: 'failed', error: 'Replicate down' }, { where: { id: 'cache-1', status: 'processing' } });
    for (const id of ['w-1', 'w-2']) {
      expect(mockVideoUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ processingStatus: 'failed', processingStage: 'waiting_cache', processingError: 'Shared transcription failed: Replicate down' }),
        { where: { id, processingStatus: 'pending' } });
      expect(mockIngestTerminal).toHaveBeenCalledWith(id, 'failed', 'Shared transcription failed: Replicate down');
    }
  });

  it('a waiter that was not pending any more is not refunded', async () => {
    mockVideoFindByPk.mockResolvedValue({ id: 'creator', transcriptCacheId: 'cache-1', processingStage: 'error' });
    mockVideoUpdate.mockResolvedValueOnce([0]).mockResolvedValue([1]);
    await transcriptCacheService.onVideoTerminal('creator', 'failed', 'x');
    expect(mockIngestTerminal.mock.calls.map(c => c[0])).toEqual(['w-2']);
  });

  it.each([
    ['a waiter', { id: 'w-1', transcriptCacheId: 'cache-1', processingStage: 'waiting_cache' }, ROW],
    ['a cache-import video (its row is completed)', { id: 'c-1', transcriptCacheId: 'cache-1', processingStage: 'memory_import' }, { ...ROW, status: 'completed' }],
    ['a video without a cache row', { id: 'v-1', transcriptCacheId: null, processingStage: 'error' }, ROW],
    ['a creator whose row already failed', { id: 'creator', transcriptCacheId: 'cache-1', processingStage: 'error' }, { ...ROW, status: 'failed' }],
  ])('%s failing never touches the row', async (_label, video, row) => {
    mockVideoFindByPk.mockResolvedValue(video);
    mockRowFindByPk.mockResolvedValue(row);
    await transcriptCacheService.onVideoTerminal(video.id, 'failed', 'x');
    expect(mockRowUpdate).not.toHaveBeenCalled();
    expect(mockIngestTerminal).not.toHaveBeenCalled();
  });

  it('R8: a stale creator failure that loses the transition to a completion fails and refunds nobody', async () => {
    mockVideoFindByPk.mockResolvedValue({ id: 'creator', transcriptCacheId: 'cache-1', processingStage: 'error' });
    mockRowFindByPk.mockResolvedValue(ROW);  // the stale read still says processing
    mockRowUpdate.mockResolvedValue([0]);     // the completion committed first
    await transcriptCacheService.onVideoTerminal('creator', 'failed', 'late failure');
    expect(mockVideoFindAll).not.toHaveBeenCalled();
    expect(mockIngestTerminal).not.toHaveBeenCalled();
    expect(mockVideoUpdate).not.toHaveBeenCalled();
  });

  it('R8: a completion that loses to a failure does not fan out the failed waiters', async () => {
    mockRowUpdate.mockResolvedValue([0]);
    await transcriptCacheService.recordCompletion({ video: creator, transcriptLocation: completion.transcript_location, completion });
    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(mockRowUpdate.mock.calls[0][1]).toEqual({ where: { id: 'cache-1', status: ['processing', 'completed'] } });
  });

  it('completed is not a release trigger, and errors never escape', async () => {
    await transcriptCacheService.onVideoTerminal('creator', 'completed');
    expect(mockVideoFindByPk).not.toHaveBeenCalled();
    mockVideoFindByPk.mockRejectedValue(new Error('db down'));
    await expect(transcriptCacheService.onVideoTerminal('creator', 'failed', 'x')).resolves.toBeUndefined();
  });
});
