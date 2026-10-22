import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { Op } from 'sequelize';

/**
 * R8 integrated: the real cache-import handler running the REAL memory-import code
 * (transcriptMemoryService.importTranscriptForVideo -> updateVideoStatus -> T1 accounting),
 * with only the models, the kernel HTTP call and the cache service mocked. A failed
 * attempt rejects for BullMQ to retry and refunds nothing; a later success completes with
 * no refund; exhausting the attempts fails the video with exactly one refund.
 * Mocks mirror docs/review/t2-p3/reviewRetry.test.ts.txt.
 */

jest.mock('../../../../src/db/models/KnowledgeContext', () => ({
  __esModule: true,
  default: {
    findByPk: jest.fn(),
    findOne: jest.fn(),
    bulkCreate: jest.fn(),
  },
}));

jest.mock('@google-cloud/pubsub', () => ({
  PubSub: jest.fn().mockImplementation(() => ({
    subscription: jest.fn().mockReturnValue({
      exists: jest.fn().mockImplementation(() => Promise.resolve([true])),
      on: jest.fn(),
      close: jest.fn(),
    }),
  })),
}));

jest.mock('@google-cloud/storage', () => ({
  Storage: jest.fn().mockImplementation(() => ({})),
}));

jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

jest.mock('../../../../src/config/environment', () => ({
  __esModule: true,
  config: {
    gcp: {
      projectId: 'test-project',
      pubsub: {
        videoProcessingResultsTopic: 'test-results-topic',
        videoProcessingResultsSubscription: 'test-results-sub',
      },
    },
    kernelApi: {
      baseUrl: 'http://test-chat-copilot:3080',
    },
  },
}));

jest.mock('../../../../src/db/models/Video', () => ({
  __esModule: true,
  default: {
    findAll: jest.fn(),
    findOne: jest.fn(),
    findByPk: jest.fn(),
    update: jest.fn(),
  },
}));

jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: {
    findByPk: jest.fn(),
    findOne: jest.fn(),
    findAll: jest.fn(),
  },
}));

jest.mock('../../../../src/db/models/Upload', () => ({
  __esModule: true,
  default: {
    findByPk: jest.fn(),
    update: jest.fn(),
  },
}));

jest.mock('../../../../src/db/models/Folder', () => ({
  __esModule: true,
  default: {
    findByPk: jest.fn(),
  },
}));

jest.mock('../../../../src/db/models/Widget', () => ({
  __esModule: true,
  default: {
    findByPk: jest.fn(),
    findOne: jest.fn(),
    update: jest.fn(),
  },
}));

jest.mock('../../../../src/db/models/ContentSource', () => ({
  __esModule: true,
  default: {
    findAll: jest.fn(),
    findByPk: jest.fn(),
    findOne: jest.fn(),
    update: jest.fn(),
  },
}));

// Mock the shared sequelize instance (db.ts destructures config.database at import,
// which is undefined in this test env). The GAP-01 content_source fallback imports it
// for sequelize.where()/sequelize.json() JSONB queries.
jest.mock('../../../../src/config/db', () => ({
  __esModule: true,
  default: {
    where: jest.fn((left: unknown, right: unknown) => ({ __seqWhere: true, left, right })),
    json: jest.fn((path: string) => ({ __seqJson: path })),
  },
}));

// Now import after mocks
// Transcription API job accounting (T1): loaded lazily by updateVideoStatus.
const mockOnVideoTerminal = jest.fn().mockImplementation(() => Promise.resolve());
jest.mock('../../../../src/services/ingest/ingestJobService', () => ({
  __esModule: true,
  ingestJobService: {
    onVideoTerminal: (...args: unknown[]) => mockOnVideoTerminal(...args),
    videoFailureAttempt: () => Promise.resolve({ attempt: 'current', ingestJobId: null }), // #34 R22
  },
}));

const mockCacheTerminal = jest.fn<(...args: unknown[]) => Promise<void>>().mockImplementation(() => Promise.resolve());
jest.mock('../../../../src/services/transcription/transcriptCacheService', () => ({
  __esModule: true,
  transcriptCacheService: {
    recordCompletion: jest.fn(),
    readTranscript: () => Promise.resolve({ video_id: '', video_title: 'T', video_url: '', segments: [{ text: 'hi', start_time: 0, end_time: 5 }] }),
    onVideoTerminal: (...a: unknown[]) => mockCacheTerminal(...a),
  },
}));
jest.mock('../../../../src/db/models/TranscriptCache', () => ({
  __esModule: true,
  default: { findByPk: () => Promise.resolve({ id: 'cache-1', status: 'completed', gcsPath: 'gs://b/transcript-cache/x/standard-en.json' }) },
}));
const workerHandlers: Record<string, (...args: unknown[]) => unknown> = {};
jest.mock('bullmq', () => ({
  Worker: jest.fn().mockImplementation(() => ({
    on: (event: string, handler: (...args: unknown[]) => unknown) => { workerHandlers[event] = handler; },
    close: () => Promise.resolve(),
  })),
}));

import Video from '../../../../src/db/models/Video';
import Channel from '../../../../src/db/models/Channel';
import Widget from '../../../../src/db/models/Widget';
import { handleCacheImport, handleCacheImportFailure, startCacheImportWorker, stopCacheImportWorker } from '../../../../src/services/transcription/cacheImportWorker';

type MockFn = jest.Mock<(...args: unknown[]) => Promise<unknown>>;
const DB_UUID = '12345678-1234-1234-1234-123456789012';
const VIDEO = {
  id: DB_UUID, channelId: 'chan-1', youtubeId: 'dQw4w9WgXcQ', title: 'T', processingStatus: 'processing',
  transcriptCacheId: 'cache-1', publishedAt: new Date('2026-01-01T00:00:00Z'), createdAt: new Date('2026-01-02T00:00:00Z'),
};
const job = { id: 'cache-import-x', data: { videoId: DB_UUID, cacheId: 'cache-1' } };

function kernel(ok: boolean) {
  (global as unknown as { fetch: unknown }).fetch = jest.fn().mockImplementation(() => Promise.resolve(ok
    ? { ok: true, json: () => Promise.resolve({ importId: 'i', status: 'success', collectionName: 'cc-user-1-chan-1-default', segmentsImported: 1 }) }
    : { ok: true, json: () => Promise.resolve({ importId: 'i', status: 'error', error: 'kernel unavailable' }) }));
}
const statusWrites = () => (Video.update as MockFn).mock.calls.map(c => (c[0] as { processingStatus: string }).processingStatus);
const refunds = () => mockOnVideoTerminal.mock.calls.filter(c => c[1] === 'failed').length;

beforeEach(() => {
  jest.clearAllMocks();
  (Video.findByPk as MockFn).mockResolvedValue(VIDEO);
  (Video.update as MockFn).mockResolvedValue([1]);
  (Channel.findByPk as MockFn).mockResolvedValue({ id: 'chan-1', userId: 'user-1', folderId: null, name: 'Chan' });
  (Widget.findOne as MockFn).mockResolvedValue(null);
});

describe('cache-import retries (R8)', () => {
  it('a failed attempt rejects for retry and writes no failure and no refund; the retry completes, no refund', async () => {
    kernel(false);
    await expect(handleCacheImport(job)).rejects.toThrow('kernel unavailable');
    expect(statusWrites()).not.toContain('failed');
    expect(refunds()).toBe(0);
    expect(mockCacheTerminal).not.toHaveBeenCalled();

    kernel(true);
    await expect(handleCacheImport(job)).resolves.toEqual({ imported: true });
    expect(statusWrites()).toContain('completed');
    expect(statusWrites()).not.toContain('failed');
    expect(refunds()).toBe(0);
  });

  it('a missing channel also rejects for retry instead of failing the video', async () => {
    (Channel.findByPk as MockFn).mockResolvedValue(null);
    kernel(true);
    await expect(handleCacheImport(job)).rejects.toThrow('Channel not found');
    expect(statusWrites()).not.toContain('failed');
  });

  it('only the final failed attempt fails the video, with exactly one refund', async () => {
    kernel(false);
    startCacheImportWorker();
    try {
      const failed = workerHandlers.failed;
      for (let attempt = 1; attempt <= 3; attempt++) {
        const error = await handleCacheImport(job).then(() => null, (e: Error) => e);
        expect(error).toBeInstanceOf(Error);
        failed({ ...job, opts: { attempts: 3 }, attemptsMade: attempt }, error);
        await new Promise(resolve => setImmediate(resolve));
        if (attempt < 3) expect(refunds()).toBe(0);
      }
      expect(refunds()).toBe(1);
      expect(Video.update).toHaveBeenCalledWith(
        expect.objectContaining({ processingStatus: 'failed', processingError: 'Cache import failed: kernel unavailable' }),
        { where: { id: DB_UUID, processingStatus: { [Op.in]: ['pending', 'processing'] } } }); // #34 R22: only an in-flight row fails
    } finally {
      await stopCacheImportWorker();
    }
  });

  it('the worker-completion path is unchanged: an import failure still fails the video once', async () => {
    kernel(false);
    const { transcriptMemoryService } = await import('../../../../src/services/transcription/transcriptMemoryService');
    await transcriptMemoryService.importTranscriptForVideo(VIDEO as unknown as Video, { video_id: '', video_title: 'T', video_url: '', segments: [] });
    expect(statusWrites()).toContain('failed');
    expect(refunds()).toBe(1);
  });

  it('the final-failure handler refunds nothing when the video completed meanwhile', async () => {
    (Video.update as MockFn).mockResolvedValue([0]);
    await handleCacheImportFailure(job.data, new Error('late'));
    expect(refunds()).toBe(0);
  });
});
