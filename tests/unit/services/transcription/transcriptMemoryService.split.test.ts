import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * T2-P2: processTranscript split into resolveVideoForCompletion (the lookup ladder) and the
 * public importTranscriptForVideo (P3's cache-import entry point), plus the transcript-cache
 * hook after a successful import. Mocks mirror transcriptMemoryService.test.ts.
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
  ingestJobService: { onVideoTerminal: (...args: unknown[]) => mockOnVideoTerminal(...args) },
}));

const mockRecordCompletion = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/services/transcription/transcriptCacheService', () => ({
  __esModule: true,
  transcriptCacheService: { recordCompletion: (...args: unknown[]) => mockRecordCompletion(...args) },
}));

import { TranscriptMemoryService } from '../../../../src/services/transcription/transcriptMemoryService';
import type { TranscriptData, VideoCompletionMessage } from '../../../../src/services/transcription/transcriptMemoryService';
import Video from '../../../../src/db/models/Video';
import Widget from '../../../../src/db/models/Widget';
import Channel from '../../../../src/db/models/Channel';

type MockFn = jest.Mock<(...args: unknown[]) => Promise<unknown>>;
type Steps = Array<[string, number, string | undefined]>;

const DB_UUID = '12345678-1234-1234-1234-123456789012';
const mockVideo = {
  id: DB_UUID, channelId: 'chan-1', youtubeId: 'dQw4w9WgXcQ', title: 'Test Video',
  publishedAt: new Date('2026-01-01T00:00:00Z'), createdAt: new Date('2026-01-02T00:00:00Z'),
};
const transcript: TranscriptData = {
  video_id: DB_UUID, video_title: 'Test Video', video_url: 'https://youtube.com/watch?v=dQw4w9WgXcQ',
  segments: [{ text: 'Hello', start_time: 0, end_time: 5 }],
};
const completion = (over: Partial<VideoCompletionMessage> = {}): VideoCompletionMessage => ({
  message_id: 'msg-1', video_id: DB_UUID, video_url: 'https://youtube.com/watch?v=dQw4w9WgXcQ',
  status: 'completed', transcript_location: 'gs://out/msg-1/results/transcript_dQw4w9WgXcQ.json',
  timestamp: new Date().toISOString(), transcript_source: 'captions', language: 'en', ...over,
});

let service: TranscriptMemoryService;
/** Test-only view of the private members exercised here. */
type Internals = {
  resolveVideoForCompletion(c: VideoCompletionMessage): Promise<unknown>;
  processTranscript(c: VideoCompletionMessage): Promise<void>;
};
const internals = () => service as unknown as Internals;
const asVideo = (v: typeof mockVideo) => v as unknown as Video;
const fetchMock = () => (global as unknown as { fetch: MockFn }).fetch;
let steps: Steps;
let events: Array<[string, unknown]>;

function importOk(ok = true) {
  (global as unknown as { fetch: unknown }).fetch = jest.fn().mockImplementation(() => Promise.resolve(ok
    ? { ok: true, json: () => Promise.resolve({ importId: 'imp-1', status: 'success', collectionName: 'cc-user-1-chan-1-default', segmentsImported: 1 }) }
    : { ok: true, json: () => Promise.resolve({ importId: 'imp-1', status: 'error', error: 'kernel said no' }) }));
}

beforeEach(() => {
  jest.clearAllMocks();
  service = new TranscriptMemoryService();
  steps = [];
  events = [];
  jest.spyOn(service as unknown as { updateVideoStatus(): Promise<void> }, 'updateVideoStatus').mockImplementation((...args: unknown[]) => {
    steps.push([args[1] as string, args[2] as number, args[3] as string | undefined]);
    return Promise.resolve();
  });
  service.on('transcriptImported', e => events.push(['transcriptImported', e]));
  service.on('transcriptImportError', e => events.push(['transcriptImportError', e]));
  (Channel.findByPk as MockFn).mockResolvedValue({ id: 'chan-1', userId: 'user-1', folderId: null, name: 'Chan' });
  (Widget.findOne as MockFn).mockResolvedValue(null);
  mockRecordCompletion.mockResolvedValue('cache-1');
  importOk();
});

const resolve = (c: VideoCompletionMessage) => internals().resolveVideoForCompletion(c);

describe('resolveVideoForCompletion (the unchanged lookup ladder)', () => {
  it('correlation video_id wins', async () => {
    (Video.findByPk as MockFn).mockResolvedValue(mockVideo);
    await expect(resolve(completion({ video_id: 'yt-ignored', correlation: { video_id: DB_UUID } }))).resolves.toBe(mockVideo);
    expect(Video.findByPk).toHaveBeenCalledWith(DB_UUID);
    expect(Video.findAll).not.toHaveBeenCalled();
  });

  it('a content_source correlation goes to the widget-content path', async () => {
    (Video.findByPk as MockFn).mockResolvedValue(null);
    const spy = jest.spyOn(service as unknown as { tryImportAsWidgetContent(): Promise<void> }, 'tryImportAsWidgetContent').mockResolvedValue(undefined);
    await expect(resolve(completion({ correlation: { content_source_id: 'cs-1' } }))).resolves.toBe('widget-content');
    expect(spy).toHaveBeenCalledWith(expect.anything(), 'cs-1');
  });

  it('then the UUID video_id, never the YouTube-ID lookup', async () => {
    (Video.findByPk as MockFn).mockResolvedValue(mockVideo);
    await expect(resolve(completion())).resolves.toBe(mockVideo);
    expect(Video.findAll).not.toHaveBeenCalled();
    expect(Video.findOne).not.toHaveBeenCalled();
  });

  it('then an unambiguous YouTube id', async () => {
    (Video.findAll as MockFn).mockResolvedValue([mockVideo]);
    await expect(resolve(completion({ video_id: 'dQw4w9WgXcQ' }))).resolves.toBe(mockVideo);
  });

  it('an ambiguous or unknown YouTube id falls back to widget content', async () => {
    (Video.findAll as MockFn).mockResolvedValue([mockVideo, { ...mockVideo, id: 'other' }]);
    const spy = jest.spyOn(service as unknown as { tryImportAsWidgetContent(): Promise<void> }, 'tryImportAsWidgetContent').mockResolvedValue(undefined);
    await expect(resolve(completion({ video_id: 'dQw4w9WgXcQ' }))).resolves.toBe('widget-content');
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('importTranscriptForVideo', () => {
  it('success: 90 -> 95 -> 100 in order, then records the cache entry once', async () => {
    const c = completion();
    await service.importTranscriptForVideo(asVideo(mockVideo), transcript, { completion: c, messageId: 'msg-1' });
    expect(steps).toEqual([['processing', 90, 'memory_import'], ['processing', 95, 'generating_embeddings'], ['completed', 100, 'completed']]);
    expect(mockRecordCompletion).toHaveBeenCalledTimes(1);
    expect(mockRecordCompletion).toHaveBeenCalledWith({ video: mockVideo, transcriptLocation: c.transcript_location, completion: c });
    expect(events).toEqual([['transcriptImported', expect.objectContaining({ videoId: DB_UUID, databaseId: DB_UUID, messageId: 'msg-1' })]]);
  });

  it('fromCache skips the cache hook', async () => {
    await service.importTranscriptForVideo(asVideo(mockVideo), transcript, { completion: completion(), fromCache: true });
    expect(steps.map(s => s[1])).toEqual([90, 95, 100]);
    expect(mockRecordCompletion).not.toHaveBeenCalled();
  });

  it('no completion (a cache-served import) records nothing and uses the DB id as content id', async () => {
    await service.importTranscriptForVideo(asVideo(mockVideo), transcript);
    expect(mockRecordCompletion).not.toHaveBeenCalled();
    const init = fetchMock().mock.calls[0][1] as { body: string };
    const body = JSON.parse(init.body);
    expect(body.contentId).toBe(DB_UUID);
  });

  it('a cache throw leaves the video completed and the events unchanged', async () => {
    mockRecordCompletion.mockRejectedValue(new Error('gcs 403'));
    await service.importTranscriptForVideo(asVideo(mockVideo), transcript, { completion: completion() });
    expect(steps[steps.length - 1]).toEqual(['completed', 100, 'completed']);
    expect(steps.some(s => s[0] === 'failed')).toBe(false);
    expect(events.map(e => e[0])).toEqual(['transcriptImported']);
  });

  it('an import failure sets failed, emits the error event and never calls the hook', async () => {
    importOk(false);
    await service.importTranscriptForVideo(asVideo(mockVideo), transcript, { completion: completion() });
    expect(steps[steps.length - 1]).toEqual(['failed', 90, 'memory_import']);
    expect(mockRecordCompletion).not.toHaveBeenCalled();
    expect(events).toEqual([['transcriptImportError', expect.objectContaining({ videoId: DB_UUID, messageId: 'msg-1', error: 'kernel said no' })]]);
  });

  it('a missing channel fails the video without the hook', async () => {
    (Channel.findByPk as MockFn).mockResolvedValue(null);
    await service.importTranscriptForVideo(asVideo(mockVideo), transcript, { completion: completion() });
    expect(steps).toEqual([['processing', 90, 'memory_import'], ['failed', 90, 'memory_import']]);
    expect(mockRecordCompletion).not.toHaveBeenCalled();
  });
});

describe('processTranscript composes resolve -> download -> import', () => {
  it('passes the completion through so the hook sees the P1 fields', async () => {
    (Video.findByPk as MockFn).mockResolvedValue(mockVideo);
    jest.spyOn(service as unknown as { downloadTranscriptFromGCS(): Promise<TranscriptData | null> }, 'downloadTranscriptFromGCS').mockResolvedValue(transcript);
    const c = completion({ duration_seconds: 212, title: 'T', channel_title: 'C' });
    await internals().processTranscript(c);
    expect(mockRecordCompletion).toHaveBeenCalledWith(expect.objectContaining({ completion: c }));
    expect(steps.map(s => s[1])).toEqual([90, 95, 100]);
  });

  it('a failed download fails the video and never imports or records', async () => {
    (Video.findByPk as MockFn).mockResolvedValue(mockVideo);
    jest.spyOn(service as unknown as { downloadTranscriptFromGCS(): Promise<TranscriptData | null> }, 'downloadTranscriptFromGCS').mockResolvedValue(null);
    await internals().processTranscript(completion());
    expect(steps).toEqual([['failed', 90, 'memory_import']]);
    expect(fetchMock()).not.toHaveBeenCalled();
    expect(mockRecordCompletion).not.toHaveBeenCalled();
  });
});
