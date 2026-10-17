import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * T2-P2: the ingest job's quality/language reach the worker request (R4 contract);
 * dashboard videos (no job) send neither, so the worker keeps its defaults.
 */

const mockPublish = jest.fn<(...args: unknown[]) => Promise<string>>();
jest.mock('../../../../src/services/messaging/pubSubService', () => ({
  __esModule: true,
  pubSubService: { publishVideoProcessingMessage: (...a: unknown[]) => mockPublish(...a) },
}));
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../../../src/config/environment', () => ({
  __esModule: true,
  config: { gcp: { processing: { defaultModelType: 'openai' } } },
}));
const mockFindAll = jest.fn<(...args: unknown[]) => Promise<unknown[]>>();
jest.mock('../../../../src/db/models/Video', () => ({
  __esModule: true,
  default: { findAll: (...a: unknown[]) => mockFindAll(...a) },
}));
jest.mock('../../../../src/db/models/Channel', () => ({ __esModule: true, default: { name: 'Channel' } }));
jest.mock('../../../../src/db/models/IngestJob', () => ({ __esModule: true, default: { name: 'IngestJob' } }));
// T2-P3: the transcript cache decides first; 'create' is the path that publishes.
jest.mock('../../../../src/services/transcription/transcriptCacheService', () => ({
  __esModule: true,
  CACHE_IMPORT_STAGE: 'cache_import',
  WAITING_CACHE_STAGE: 'waiting_cache',
  transcriptCacheService: { claim: () => Promise.resolve({ kind: 'create', row: { id: 'cache-1' } }) },
}));
jest.mock('../../../../src/services/transcription/cacheImportQueue', () => ({ __esModule: true, cacheImportQueue: { enqueue: jest.fn() } }));

import { videoProcessorService } from '../../../../src/services/processing/videoProcessor';
import IngestJob from '../../../../src/db/models/IngestJob';

const row = (over: Record<string, unknown>) => ({
  id: 'vid-1', youtubeId: 'dQw4w9WgXcQ', title: 'T', duration: 'PT3M', language: null,
  channel: { id: 'chan-1', userId: 'user-1', name: 'Chan' },
  update: jest.fn<(...args: unknown[]) => Promise<unknown>>().mockResolvedValue(undefined),
  ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockPublish.mockResolvedValue('msg-1');
});

describe('queueVideosForProcessing quality/language', () => {
  it('includes the ingest job (optional) in the lookup', async () => {
    mockFindAll.mockResolvedValue([]);
    await videoProcessorService.queueVideosForProcessing(['vid-1']);
    const opts = mockFindAll.mock.calls[0][0] as { include: Array<Record<string, unknown>> };
    expect(opts.include).toContainEqual({ model: IngestJob, as: 'ingestJob', attributes: ['quality', 'language'], required: false });
  });

  it('an ingest video publishes its job quality and language, model_type unchanged', async () => {
    mockFindAll.mockResolvedValue([row({ ingestJob: { quality: 'whisper', language: 'es' } })]);
    await expect(videoProcessorService.queueVideosForProcessing(['vid-1'])).resolves.toBe(1);
    expect(mockPublish).toHaveBeenCalledWith(expect.objectContaining({ quality: 'whisper', language: 'es', model_type: 'openai' }));
  });

  it("a job without a language falls back to the video's", async () => {
    mockFindAll.mockResolvedValue([row({ language: 'de', ingestJob: { quality: 'standard', language: null } })]);
    await videoProcessorService.queueVideosForProcessing(['vid-1']);
    expect(mockPublish).toHaveBeenCalledWith(expect.objectContaining({ quality: 'standard', language: 'de' }));
  });

  it('a dashboard video (no job) publishes neither key', async () => {
    mockFindAll.mockResolvedValue([row({ ingestJob: null, language: 'fr' })]);
    await videoProcessorService.queueVideosForProcessing(['vid-1']);
    const payload = mockPublish.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.quality).toBeUndefined();
    expect(payload.language).toBeUndefined();
    expect(payload.model_type).toBe('openai');
  });
});
