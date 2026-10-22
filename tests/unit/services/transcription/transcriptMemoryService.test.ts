import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { Op } from 'sequelize';

// Mock all dependencies BEFORE importing the service

// KC-16: the resolver now imports the KnowledgeContext model, so it must be mocked here
// alongside the other models — otherwise the real model loads src/config/db and this suite
// (which stubs config/environment) blows up at import time.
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
    update: jest.fn(),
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
    where: jest.fn((left: any, right: any) => ({ __seqWhere: true, left, right })),
    json: jest.fn((path: string) => ({ __seqJson: path })),
  },
}));

// Now import after mocks
// Transcription API job accounting (T1): loaded lazily by updateVideoStatus.
const mockOnVideoTerminal = jest.fn().mockImplementation(() => Promise.resolve());
// Issue #34 R22: which attempt a final failure belongs to (ingestJobService decides; 'current' by default).
const mockVideoFailureAttempt = jest.fn().mockImplementation(() => Promise.resolve({ attempt: 'current', ingestJobId: 'job-1' }));
jest.mock('../../../../src/services/ingest/ingestJobService', () => ({
  __esModule: true,
  ingestJobService: {
    onVideoTerminal: (...args: unknown[]) => mockOnVideoTerminal(...args),
    videoFailureAttempt: (...args: unknown[]) => mockVideoFailureAttempt(...args),
  },
}));

import { TranscriptMemoryService } from '../../../../src/services/transcription/transcriptMemoryService';
import Video from '../../../../src/db/models/Video';
import Widget from '../../../../src/db/models/Widget';
import Channel from '../../../../src/db/models/Channel';
import Folder from '../../../../src/db/models/Folder';
import ContentSource from '../../../../src/db/models/ContentSource';
import { logger } from '../../../../src/config/logger';

type MockFn = jest.Mock<any>;
const mockResolvedValue = (value: any) => jest.fn().mockImplementation(() => Promise.resolve(value));
const mockRejectedValue = (value: any) => jest.fn().mockImplementation(() => Promise.reject(value));

describe('TranscriptMemoryService - updateWidgetQdrantStatus', () => {
  let service: TranscriptMemoryService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new TranscriptMemoryService();
    // Mock global.fetch for importToChatCopilot
    (global as any).fetch = jest.fn();
  });

  describe('updateWidgetQdrantStatus helper', () => {
    it('sets status to created on first import (qdrantCollectionCreatedAt is null)', async () => {
      const mockWidget = {
        id: 'widget-1',
        qdrantCollectionStatus: 'pending',
        qdrantCollectionCreatedAt: null,
        update: mockResolvedValue(undefined),
      };
      (Widget.findByPk as MockFn).mockResolvedValue(mockWidget);

      // Call the private method via bracket notation
      await (service as any).updateWidgetQdrantStatus('widget-1', 'test-collection');

      expect(Widget.findByPk).toHaveBeenCalledWith('widget-1');
      expect(mockWidget.update).toHaveBeenCalledWith(
        expect.objectContaining({
          qdrantCollectionStatus: 'created',
          qdrantCollectionName: 'test-collection',
          qdrantCollectionError: null,
          qdrantCollectionLastUpdated: expect.any(Date),
          qdrantCollectionCreatedAt: expect.any(Date),
        })
      );
    });

    it('preserves existing qdrantCollectionCreatedAt when already set', async () => {
      const existingDate = new Date('2025-01-01');
      const mockWidget = {
        id: 'widget-1',
        qdrantCollectionStatus: 'pending',
        qdrantCollectionCreatedAt: existingDate,
        update: mockResolvedValue(undefined),
      };
      (Widget.findByPk as MockFn).mockResolvedValue(mockWidget);

      await (service as any).updateWidgetQdrantStatus('widget-1', 'test-collection');

      expect(mockWidget.update).toHaveBeenCalledWith(
        expect.not.objectContaining({
          qdrantCollectionCreatedAt: expect.any(Date),
        })
      );
      // Verify it was called but qdrantCollectionCreatedAt is NOT in the update
      const updateCall = mockWidget.update.mock.calls[0][0] as Record<string, any>;
      expect(updateCall.qdrantCollectionCreatedAt).toBeUndefined();
    });

    it('handles widget not found gracefully', async () => {
      (Widget.findByPk as MockFn).mockResolvedValue(null);

      // Should not throw
      await (service as any).updateWidgetQdrantStatus('nonexistent', 'test-collection');

      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('nonexistent')
      );
    });

    it('handles DB error gracefully', async () => {
      const mockWidget = {
        id: 'widget-1',
        qdrantCollectionStatus: 'pending',
        qdrantCollectionCreatedAt: null,
        update: mockRejectedValue(new Error('DB connection lost')),
      };
      (Widget.findByPk as MockFn).mockResolvedValue(mockWidget);

      // Should not throw
      await (service as any).updateWidgetQdrantStatus('widget-1', 'test-collection');

      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('widget-1'),
        expect.any(Error)
      );
    });
  });

  describe('processWidgetContent - calls updateWidgetQdrantStatus on success', () => {
    it('updates widget qdrant status after successful import', async () => {
      const mockWidget = {
        id: 'widget-1',
        channelId: null,
        slug: 'test-slug',
        // AMENDMENT 1 (KC1_USERID_DECISION.md): the standalone ingest branch resolves its
        // context from widget.userId, not the Pub/Sub message's user_id — so the widget row
        // must carry one. validateWidgetAccess guarantees widget.userId === the caller (which
        // becomes the message user_id), so 'user-1' here mirrors the only shape reachable in
        // production. The expected collection name is unchanged: cc-user-1-test-slug-default.
        userId: 'user-1',
        update: mockResolvedValue(undefined),
      };
      (Widget.findByPk as MockFn).mockResolvedValue(mockWidget);
      (ContentSource.findByPk as MockFn).mockResolvedValue({ widgetId: 'widget-1' });
      (ContentSource.update as MockFn).mockResolvedValue([1]);

      // Mock successful import
      (global as any).fetch = mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          importId: 'imp-1',
          status: 'success',
          collectionName: 'cc-user-1-test-slug-default',
          segmentsImported: 5,
        }),
      });

      const completionData = {
        message_id: 'msg-1',
        type: 'widget_content' as const,
        content_source_id: 'cs-1',
        widget_id: 'widget-1',
        user_id: 'user-1',
        source_type: 'upload' as const,
        status: 'completed' as const,
        segments: [{ text: 'Hello world', start_time: 0, end_time: 10 }],
        metadata: {
          title: 'Test Doc',
          chunkCount: 1,
          totalCharacters: 11,
        },
        timestamp: new Date().toISOString(),
      };

      await (service as any).processWidgetContent(completionData);

      // Widget.findByPk should be called at least twice:
      // once for processWidgetContent setup, once for updateWidgetQdrantStatus
      expect(Widget.findByPk).toHaveBeenCalledWith('widget-1');

      // The widget's update should have been called with qdrant status
      expect(mockWidget.update).toHaveBeenCalledWith(
        expect.objectContaining({
          qdrantCollectionStatus: 'created',
          qdrantCollectionName: 'cc-user-1-test-slug-default',
        })
      );
    });
  });

  describe('processTranscript - calls updateWidgetQdrantStatus on success', () => {
    it('finds widget via channel and updates status after video import', async () => {
      const mockChannel = {
        id: 'channel-1',
        userId: 'user-1',
        folderId: null,
      };
      const mockVideo = {
        id: 'db-video-1',
        channelId: 'channel-1',
        youtubeId: 'yt-123',
        title: 'Test Video',
        // META-02: the import reads `(publishedAt ?? createdAt).toISOString()`. A real row always
        // carries createdAt (Sequelize timestamps), so a fixture without it throws inside the
        // try/catch and silently strands every assertion below.
        publishedAt: new Date('2026-01-01T00:00:00Z'),
        createdAt: new Date('2026-01-02T00:00:00Z'),
      };
      const mockWidget = {
        id: 'widget-1',
        qdrantCollectionStatus: 'pending',
        qdrantCollectionCreatedAt: null,
        update: mockResolvedValue(undefined),
      };

      // findVideoByYouTubeId
      const Video = (await import('../../../../src/db/models/Video')).default;
      (Video.findAll as MockFn).mockResolvedValue([mockVideo]);
      (Video.findByPk as MockFn).mockResolvedValue(mockVideo);
      (Video.update as MockFn).mockResolvedValue([1]);

      (Channel.findByPk as MockFn).mockResolvedValue(mockChannel);
      (Widget.findOne as MockFn).mockResolvedValue(mockWidget);
      (Widget.findByPk as MockFn).mockResolvedValue(mockWidget);

      // Mock GCS download
      const transcriptJson = JSON.stringify({
        video_id: 'yt-123',
        video_title: 'Test Video',
        video_url: 'https://youtube.com/watch?v=yt-123',
        segments: [{ text: 'Hello', start_time: 0, end_time: 5 }],
      });
      const mockStorage = {
        bucket: jest.fn().mockReturnValue({
          file: jest.fn().mockReturnValue({
            exists: mockResolvedValue([true]),
            download: mockResolvedValue([Buffer.from(transcriptJson)]),
          }),
        }),
      };
      (service as any).storageClient = mockStorage;

      // Mock successful chat-copilot import
      (global as any).fetch = mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          importId: 'imp-1',
          status: 'success',
          collectionName: 'cc-user-1-channel-1-default',
          segmentsImported: 1,
        }),
      });

      const completionData = {
        message_id: 'msg-1',
        video_id: 'yt-123',
        video_url: 'https://youtube.com/watch?v=yt-123',
        status: 'completed' as const,
        transcript_location: 'gs://test-bucket/transcripts/yt-123.json',
        timestamp: new Date().toISOString(),
      };

      await (service as any).processTranscript(completionData);

      // Should find widget via channel
      expect(Widget.findOne).toHaveBeenCalledWith({ where: { channelId: 'channel-1' } });

      // Should update widget qdrant status
      expect(mockWidget.update).toHaveBeenCalledWith(
        expect.objectContaining({
          qdrantCollectionStatus: 'created',
          qdrantCollectionName: 'cc-user-1-channel-1-default',
        })
      );
    });
  });

  describe('processDocument - calls updateWidgetQdrantStatus on success', () => {
    it('finds widget via folder→channel and updates status after document import', async () => {
      const mockUpload = {
        id: 'upload-1',
        title: 'Test Doc',
        // META-02 (D-09): documents have no publishedAt, so the import reads
        // `upload.createdAt.toISOString()` directly — the fixture must carry it.
        createdAt: new Date('2026-01-02T00:00:00Z'),
      };
      const mockFolder = {
        id: 'folder-1',
        slug: 'my-folder',
      };
      const mockChannel = {
        id: 'channel-1',
        folderId: 'folder-1',
      };
      const mockWidget = {
        id: 'widget-1',
        qdrantCollectionStatus: 'pending',
        qdrantCollectionCreatedAt: null,
        update: mockResolvedValue(undefined),
      };

      const Upload = (await import('../../../../src/db/models/Upload')).default;
      (Upload.findByPk as MockFn).mockResolvedValue(mockUpload);
      (Upload.update as MockFn).mockResolvedValue([1]);

      (Folder.findByPk as MockFn).mockResolvedValue(mockFolder);
      (Channel.findAll as MockFn).mockResolvedValue([mockChannel]);
      (Widget.findOne as MockFn).mockResolvedValue(mockWidget);
      (Widget.findByPk as MockFn).mockResolvedValue(mockWidget);

      // Mock successful chat-copilot import
      (global as any).fetch = mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          importId: 'imp-1',
          status: 'success',
          collectionName: 'cc-user-1-my-folder-default',
          segmentsImported: 3,
        }),
      });

      const completionData = {
        message_id: 'msg-1',
        type: 'document' as const,
        upload_id: 'upload-1',
        video_id: 'upload-1',
        user_id: 'user-1',
        channel_id: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890', // valid UUID (folderId)
        status: 'completed' as const,
        segments: [
          { text: 'Paragraph 1', start_time: 0, end_time: 10 },
          { text: 'Paragraph 2', start_time: 10, end_time: 20 },
          { text: 'Paragraph 3', start_time: 20, end_time: 30 },
        ],
        metadata: {
          documentType: 'pdf' as const,
          filename: 'test.pdf',
          title: 'Test Doc',
          chunkCount: 3,
          totalCharacters: 300,
          estimatedTokens: 75,
        },
        timestamp: new Date().toISOString(),
      };

      await (service as any).processDocument(completionData);

      // Should find channels by folderId
      expect(Channel.findAll).toHaveBeenCalledWith({
        where: { folderId: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890' },
      });

      // Should find widget via channel
      expect(Widget.findOne).toHaveBeenCalledWith({ where: { channelId: 'channel-1' } });

      // Should update widget qdrant status
      expect(mockWidget.update).toHaveBeenCalledWith(
        expect.objectContaining({
          qdrantCollectionStatus: 'created',
          qdrantCollectionName: 'cc-user-1-my-folder-default',
        })
      );
    });
  });

  describe('processTranscript - UUID-first routing (MULTI-04)', () => {
    it('routes via Video.findByPk when video_id is a UUID and does NOT call findVideoByYouTubeId (findOne)', async () => {
      const dbUUID = '12345678-1234-1234-1234-123456789012';
      const mockVideo = {
        id: dbUUID,
        channelId: 'chan-1',
        youtubeId: 'dQw4w9WgXcQ',
        title: 'Test Video',
        // Without these the import throws, and processTranscript's CATCH block calls
        // findVideoByYouTubeId — which is exactly the `Video.findOne` this test asserts is
        // never called. The MULTI-04 assertion below only means anything on the success path.
        publishedAt: new Date('2026-01-01T00:00:00Z'),
        createdAt: new Date('2026-01-02T00:00:00Z'),
      };
      const mockChannel = {
        id: 'chan-1',
        userId: 'user-1',
        folderId: null,
      };
      const mockWidget = {
        id: 'widget-1',
        qdrantCollectionStatus: 'pending',
        qdrantCollectionCreatedAt: null,
        update: jest.fn().mockImplementation(() => Promise.resolve(undefined)),
      };

      // UUID path: findByPk resolves, findOne should NOT be called
      (Video.findByPk as MockFn).mockResolvedValue(mockVideo);
      (Video.findAll as MockFn).mockResolvedValue([]);
      (Video.update as MockFn).mockResolvedValue([1]);

      (Channel.findByPk as MockFn).mockResolvedValue(mockChannel);
      (Widget.findOne as MockFn).mockResolvedValue(mockWidget);
      (Widget.findByPk as MockFn).mockResolvedValue(mockWidget);

      // Mock GCS download
      const transcriptJson = JSON.stringify({
        video_id: dbUUID,
        video_title: 'Test Video',
        video_url: 'https://youtube.com/watch?v=dQw4w9WgXcQ',
        segments: [{ text: 'Hello', start_time: 0, end_time: 5 }],
      });
      const mockStorage = {
        bucket: jest.fn().mockReturnValue({
          file: jest.fn().mockReturnValue({
            exists: jest.fn().mockImplementation(() => Promise.resolve([true])),
            download: jest.fn().mockImplementation(() => Promise.resolve([Buffer.from(transcriptJson)])),
          }),
        }),
      };
      (service as any).storageClient = mockStorage;

      // Mock successful chat-copilot import
      (global as any).fetch = jest.fn().mockImplementation(() => Promise.resolve({
        ok: true,
        json: () => Promise.resolve({
          importId: 'imp-1',
          status: 'success',
          collectionName: 'cc-user-1-chan-1-default',
          segmentsImported: 1,
        }),
      }));

      await (service as any).processTranscript({
        message_id: 'msg-1',
        video_id: dbUUID,
        video_url: 'https://youtube.com/watch?v=dQw4w9WgXcQ',
        status: 'completed' as const,
        transcript_location: 'gs://test-bucket/transcripts/uuid.json',
        timestamp: new Date().toISOString(),
      });

      // MULTI-04: findByPk MUST be called with the UUID
      expect(Video.findByPk).toHaveBeenCalledWith(dbUUID);
      // MULTI-04: findOne (used by findVideoByYouTubeId) must NOT be called
      expect(Video.findOne).not.toHaveBeenCalled();
    });

    it('fires tryImportAsWidgetContent when no videos row is found (MULTI-05 demo fallback)', async () => {
      const nonUUID = 'dQw4w9WgXcQ'; // YouTube ID, not a UUID

      // Both lookup paths return null → demo fallback branch
      (Video.findByPk as MockFn).mockResolvedValue(null);
      (Video.findAll as MockFn).mockResolvedValue([]);

      // Spy on tryImportAsWidgetContent
      const tryImportSpy = jest.spyOn(service as any, 'tryImportAsWidgetContent').mockResolvedValue(undefined);

      await (service as any).processTranscript({
        message_id: 'msg-2',
        video_id: nonUUID,
        video_url: 'https://youtube.com/watch?v=dQw4w9WgXcQ',
        status: 'completed' as const,
        transcript_location: 'gs://test-bucket/transcripts/yt.json',
        timestamp: new Date().toISOString(),
      });

      // MULTI-05: demo/content_source fallback must be invoked
      expect(tryImportSpy).toHaveBeenCalledTimes(1);
      expect(tryImportSpy).toHaveBeenCalledWith(
        expect.objectContaining({ video_id: nonUUID })
      );
    });
  });
});

describe('TranscriptMemoryService - ingest job accounting hook (T1)', () => {
  let service: TranscriptMemoryService;
  type StatusArgs = [string, 'processing' | 'completed' | 'failed', number, string?, string?, string?];
  const updateVideoStatus = (...args: StatusArgs) =>
    (service as unknown as { updateVideoStatus(...a: StatusArgs): Promise<void> }).updateVideoStatus(...args);

  beforeEach(() => {
    jest.clearAllMocks();
    service = new TranscriptMemoryService();
    (Video.update as MockFn).mockImplementation(() => Promise.resolve([1]));
    (Video.findByPk as MockFn).mockImplementation(() => Promise.resolve({ id: 'vid-1', youtubeId: 'yt-1' }));
  });

  it('reports completed to the ingest job service', async () => {
    await updateVideoStatus('vid-1', 'completed', 100, 'done');
    expect(mockOnVideoTerminal).toHaveBeenCalledWith('vid-1', 'completed', undefined);
  });

  it('reports failed to the ingest job service, refunding the current attempt (#34 R22)', async () => {
    await updateVideoStatus('vid-1', 'failed', 100, 'done', 'boom', '2026-10-22T15:00:00Z');
    expect(mockVideoFailureAttempt).toHaveBeenCalledWith('vid-1', '2026-10-22T15:00:00Z');
    expect(mockOnVideoTerminal).toHaveBeenCalledWith('vid-1', 'failed', 'boom', { refund: true, ingestJobId: 'job-1' });
  });

  it('#34 R22: a stale failure (an earlier attempt) writes nothing and reports nothing', async () => {
    mockVideoFailureAttempt.mockImplementationOnce(() => Promise.resolve({ attempt: 'stale', ingestJobId: 'job-1' }));
    await updateVideoStatus('vid-1', 'failed', 100, 'done', 'old', '2026-10-22T15:00:00Z');
    expect(Video.update).not.toHaveBeenCalled();
    expect(mockOnVideoTerminal).not.toHaveBeenCalled();
  });

  it('#34 R22: an unattributed failure (no timestamp) fails the video without a refund and warns', async () => {
    mockVideoFailureAttempt.mockImplementationOnce(() => Promise.resolve({ attempt: 'unattributed', ingestJobId: 'job-1' }));
    await updateVideoStatus('vid-1', 'failed', 100, 'done', 'boom');
    expect(mockOnVideoTerminal).toHaveBeenCalledWith('vid-1', 'failed', 'boom', { refund: false, ingestJobId: 'job-1' });
    expect(logger.warn).toHaveBeenCalledWith('refund_unattributed', expect.objectContaining({ kind: 'video', resourceId: 'vid-1' }));
  });

  it('does not report processing updates', async () => {
    await updateVideoStatus('vid-1', 'processing', 90, 'memory_import');
    expect(mockOnVideoTerminal).not.toHaveBeenCalled();
  });

  it('a failing ingest hook never blocks the WebSocket broadcast', async () => {
    mockOnVideoTerminal.mockImplementationOnce(() => Promise.reject(new Error('db down')));
    const emitted: unknown[] = [];
    service.on('statusUpdate', (payload: unknown) => emitted.push(payload));

    await updateVideoStatus('vid-1', 'completed', 100, 'completed');

    expect(emitted).toHaveLength(1);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('Ingest job accounting failed'));
  });
});

describe('TranscriptMemoryService - every emit carries its owner (issue #6)', () => {
  let service: TranscriptMemoryService;
  type Payload = Record<string, unknown>;
  type Internals = Record<string, (...args: unknown[]) => Promise<unknown>>;
  let emitted: Array<{ event: string; payload: Payload }>;
  let Upload: { findByPk: MockFn; update: MockFn };
  let importSpy: jest.SpiedFunction<(...args: unknown[]) => Promise<unknown>>;
  const internals = () => service as unknown as Internals;
  const asVideo = (row: object) => row as unknown as Parameters<TranscriptMemoryService['importTranscriptForVideo']>[0];
  const asTranscript = (data: object) => data as unknown as Parameters<TranscriptMemoryService['importTranscriptForVideo']>[1];
  const EVENTS = [
    'statusUpdate', 'uploadStatusUpdate', 'documentImported', 'documentImportError', 'contentSourceStatusUpdate',
    'widgetContentImported', 'widgetContentImportError', 'transcriptImported', 'transcriptImportError',
  ];
  const ofType = (event: string) => emitted.filter((e) => e.event === event).map((e) => e.payload);
  const success = { importId: 'imp-1', status: 'success', collectionName: 'cc-x', segmentsImported: 2 };
  const video = {
    id: 'db-video-1', channelId: 'channel-1', youtubeId: 'yt-1', title: 'T',
    publishedAt: new Date('2026-01-01T00:00:00Z'), createdAt: new Date('2026-01-02T00:00:00Z'),
  };
  const transcript = { video_id: 'yt-1', video_title: 'T', video_url: '', segments: [{ text: 'hi', start_time: 0, end_time: 5 }] };
  const documentCompletion = {
    message_id: 'msg-1', type: 'document' as const, upload_id: 'upload-1', video_id: 'upload-1', user_id: 'user-B',
    channel_id: 'default', status: 'completed' as const, segments: [{ text: 'p', start_time: 0, end_time: 1 }],
    metadata: { documentType: 'pdf' as const, filename: 'a.pdf', title: 'A', chunkCount: 1, totalCharacters: 1, estimatedTokens: 1 },
    timestamp: new Date().toISOString(),
  };
  const widgetCompletion = {
    message_id: 'msg-1', type: 'widget_content' as const, content_source_id: 'cs-1', widget_id: 'widget-1', user_id: 'user-B',
    source_type: 'url' as const, status: 'completed' as const, segments: [{ text: 'p', start_time: 0, end_time: 1 }],
    metadata: { title: 'A', chunkCount: 1, totalCharacters: 1 }, timestamp: new Date().toISOString(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    service = new TranscriptMemoryService();
    emitted = [];
    for (const event of EVENTS) {
      service.on(event, (payload: Payload) => emitted.push({ event, payload }));
    }
    Upload = (await import('../../../../src/db/models/Upload')).default as unknown as { findByPk: MockFn; update: MockFn };
    (Upload.update as MockFn).mockImplementation(() => Promise.resolve([1]));
    (Video.update as MockFn).mockImplementation(() => Promise.resolve([1]));
    (Video.findByPk as MockFn).mockImplementation(() => Promise.resolve(video));
    (ContentSource.update as MockFn).mockImplementation(() => Promise.resolve([1]));
    (Channel.findByPk as MockFn).mockImplementation(() => Promise.resolve({ id: 'channel-1', userId: 'user-A', name: 'Ch' }));
    importSpy = jest.spyOn(internals(), 'importToChatCopilot').mockImplementation(() => Promise.resolve(success));
    jest.spyOn(internals(), 'updateWidgetQdrantStatus').mockImplementation(() => Promise.resolve());
  });

  it('updateUploadStatus reads the upload owner by primary key and carries it', async () => {
    (Upload.findByPk as MockFn).mockImplementation(() => Promise.resolve({ userId: 'user-A' }));
    await internals().updateUploadStatus('upload-1', 'processing', 90, 'memory_import');
    expect(Upload.findByPk).toHaveBeenCalledWith('upload-1', { attributes: ['userId'] });
    expect(ofType('uploadStatusUpdate')).toEqual([expect.objectContaining({ uploadId: 'upload-1', ownerUserId: 'user-A' })]);
  });

  it('updateUploadStatus emits a null owner when the owner read fails (fail closed)', async () => {
    // The attempt read (#34 R22) succeeds; the owner read after the write fails.
    (Upload.findByPk as MockFn)
      .mockImplementationOnce(() => Promise.resolve({ id: 'upload-1', processingStatus: 'processing', processingStartedAt: null }))
      .mockImplementation(() => Promise.reject(new Error('db down')));
    await internals().updateUploadStatus('upload-1', 'processing', 90, 'memory_import');
    expect(ofType('uploadStatusUpdate')).toEqual([expect.objectContaining({ ownerUserId: null })]);
  });

  it('documentImported carries upload.userId, not the message user_id', async () => {
    (Upload.findByPk as MockFn).mockImplementation(() => Promise.resolve({ id: 'upload-1', userId: 'user-A', title: 'A', createdAt: new Date() }));
    await internals().processDocument(documentCompletion);
    expect(ofType('documentImported')).toEqual([expect.objectContaining({ uploadId: 'upload-1', ownerUserId: 'user-A' })]);
  });

  it('documentImportError carries upload.userId once loaded, and null when the load itself failed', async () => {
    (Upload.findByPk as MockFn).mockImplementation(() => Promise.resolve({ id: 'upload-1', userId: 'user-A', title: 'A', createdAt: new Date() }));
    importSpy.mockImplementation(() => Promise.reject(new Error('copilot down')));
    await internals().processDocument(documentCompletion);
    expect(ofType('documentImportError')).toEqual([expect.objectContaining({ ownerUserId: 'user-A' })]);

    emitted = [];
    (Upload.findByPk as MockFn).mockImplementation(() => Promise.reject(new Error('db down')));
    await internals().processDocument(documentCompletion);
    expect(ofType('documentImportError')).toEqual([expect.objectContaining({ ownerUserId: null })]);
  });

  it('contentSourceStatusUpdate and widgetContentImported carry ContentSource.userId', async () => {
    (Widget.findByPk as MockFn).mockImplementation(() => Promise.resolve({ id: 'widget-1', channelId: null, slug: 's', userId: 'user-A', name: 'W' }));
    (ContentSource.findByPk as MockFn).mockImplementation(() => Promise.resolve({ id: 'cs-1', widgetId: 'widget-1', userId: 'user-A', createdAt: new Date() }));
    await internals().processWidgetContent(widgetCompletion);
    expect(ofType('contentSourceStatusUpdate').length).toBeGreaterThan(0);
    for (const update of ofType('contentSourceStatusUpdate')) {
      expect(update.ownerUserId).toBe('user-A');
    }
    expect(ofType('widgetContentImported')).toEqual([expect.objectContaining({ contentSourceId: 'cs-1', ownerUserId: 'user-A' })]);
  });

  it('widgetContentImportError carries a null owner when it fails before the content source is loaded', async () => {
    (Widget.findByPk as MockFn).mockImplementation(() => Promise.reject(new Error('db down')));
    (ContentSource.findByPk as MockFn).mockImplementation(() => Promise.resolve(null));
    await internals().processWidgetContent(widgetCompletion);
    expect(ofType('widgetContentImportError')).toEqual([expect.objectContaining({ contentSourceId: 'cs-1', ownerUserId: null })]);
  });

  it('transcriptImported carries channel.userId, and the memory statusUpdate the channel owner', async () => {
    await service.importTranscriptForVideo(asVideo(video), asTranscript(transcript), { messageId: 'msg-1' });
    expect(ofType('transcriptImported')).toEqual([expect.objectContaining({ databaseId: 'db-video-1', ownerUserId: 'user-A' })]);
    expect(ofType('statusUpdate').length).toBeGreaterThan(0);
    for (const update of ofType('statusUpdate')) {
      expect(update.ownerUserId).toBe('user-A');
    }
    expect(Channel.findByPk).toHaveBeenCalledWith('channel-1', { attributes: ['userId'] });
  });

  describe('issue #26: a completed import clears a stale kernel failure on its channel', () => {
    const failedChannel = { id: 'channel-1', userId: 'user-A', name: 'Ch', kernelStatus: 'failed' };

    it('kernelStatus failed: one guarded update to created / null', async () => {
      (Channel.findByPk as MockFn).mockImplementation(() => Promise.resolve(failedChannel));
      (Channel.update as MockFn).mockImplementation(() => Promise.resolve([1]));
      await service.importTranscriptForVideo(asVideo(video), asTranscript(transcript), { messageId: 'msg-1' });
      expect(Channel.update).toHaveBeenCalledTimes(1);
      expect(Channel.update).toHaveBeenCalledWith({ kernelStatus: 'created', kernelError: null }, { where: { id: 'channel-1', kernelStatus: 'failed' } });
      expect(ofType('transcriptImported')).toHaveLength(1);
    });

    it.each(['created', 'pending', undefined])('kernelStatus %p: no update', async (kernelStatus) => {
      (Channel.findByPk as MockFn).mockImplementation(() => Promise.resolve({ ...failedChannel, kernelStatus }));
      await service.importTranscriptForVideo(asVideo(video), asTranscript(transcript), { messageId: 'msg-1' });
      expect(Channel.update).not.toHaveBeenCalled();
      expect(ofType('transcriptImported')).toHaveLength(1);
    });

    it('a failed import does not clear it', async () => {
      (Channel.findByPk as MockFn).mockImplementation(() => Promise.resolve(failedChannel));
      importSpy.mockImplementation(() => Promise.reject(new Error('copilot down')));
      await service.importTranscriptForVideo(asVideo(video), asTranscript(transcript), { messageId: 'msg-1' });
      expect(Channel.update).not.toHaveBeenCalled();
    });

    it('an update error does not fail the import', async () => {
      (Channel.findByPk as MockFn).mockImplementation(() => Promise.resolve(failedChannel));
      (Channel.update as MockFn).mockImplementation(() => Promise.reject(new Error('db down')));
      await service.importTranscriptForVideo(asVideo(video), asTranscript(transcript), { messageId: 'msg-1' });
      expect(ofType('transcriptImported')).toHaveLength(1);
      expect(ofType('transcriptImportError')).toHaveLength(0);
    });
  });

  it('transcriptImportError (import path) carries channel.userId once loaded, else null', async () => {
    importSpy.mockImplementation(() => Promise.reject(new Error('copilot down')));
    await service.importTranscriptForVideo(asVideo(video), asTranscript(transcript), { messageId: 'msg-1' });
    expect(ofType('transcriptImportError')).toEqual([expect.objectContaining({ ownerUserId: 'user-A' })]);

    emitted = [];
    (Channel.findByPk as MockFn).mockImplementation(() => Promise.reject(new Error('db down')));
    await service.importTranscriptForVideo(asVideo(video), asTranscript(transcript), { messageId: 'msg-1' });
    expect(ofType('transcriptImportError')).toEqual([expect.objectContaining({ ownerUserId: null })]);
  });

  it('transcriptImportError (completion catch) resolves the owner from the video in hand, else null', async () => {
    const resolveSpy = jest.spyOn(internals(), 'resolveVideoForCompletion').mockImplementation(() => Promise.resolve(video));
    jest.spyOn(internals(), 'downloadTranscriptFromGCS').mockImplementation(() => Promise.reject(new Error('gcs 503')));
    const completion = { message_id: 'msg-1', video_id: 'yt-1', status: 'completed', transcript_location: 'gs://b/t.json', timestamp: '' };
    await internals().processTranscript(completion);
    expect(ofType('transcriptImportError')).toEqual([expect.objectContaining({ videoId: 'yt-1', ownerUserId: 'user-A' })]);

    emitted = [];
    resolveSpy.mockImplementation(() => Promise.reject(new Error('db down')));
    (Video.findOne as MockFn).mockImplementation(() => Promise.resolve(null));
    (Video.findAll as MockFn).mockImplementation(() => Promise.resolve([]));
    await internals().processTranscript(completion);
    expect(ofType('transcriptImportError')).toEqual([expect.objectContaining({ ownerUserId: null })]);
  });
});

describe('TranscriptMemoryService - updateVideoStatus never writes over a final outcome (issue #8 D3)', () => {
  let service: TranscriptMemoryService;
  type StatusArgs = [string, 'processing' | 'completed' | 'failed', number, string?, string?, string?];
  const updateVideoStatus = (...args: StatusArgs) =>
    (service as unknown as { updateVideoStatus(...a: StatusArgs): Promise<void> }).updateVideoStatus(...args);
  const notFinal = { [Op.notIn]: ['completed', 'failed'] };
  const notCompleted = { [Op.ne]: 'completed' };
  const inFlight = { [Op.in]: ['pending', 'processing'] }; // #34 R22: only an in-flight row becomes failed
  let emitted: unknown[];

  beforeEach(() => {
    jest.clearAllMocks();
    service = new TranscriptMemoryService();
    emitted = [];
    service.on('statusUpdate', (payload: unknown) => emitted.push(payload));
    (Video.update as MockFn).mockImplementation(() => Promise.resolve([1]));
    (Video.findByPk as MockFn).mockImplementation(() => Promise.resolve({ id: 'vid-1', youtubeId: 'yt-1', processingStatus: 'processing', ingestJobId: 'job-1' }));
  });

  const guards: Array<['processing' | 'completed' | 'failed', object]> = [
    ['processing', notFinal],
    ['completed', notCompleted],
    ['failed', inFlight],
  ];
  it.each(guards)('a %s write is guarded', async (status, guard) => {
    await updateVideoStatus('vid-1', status, 90, 'memory_import');
    // #34 R22: a failure is also pinned to the ingest job it was checked against.
    expect(Video.update).toHaveBeenCalledWith(expect.objectContaining({ processingStatus: status }),
      { where: { id: 'vid-1', processingStatus: guard, ...(status === 'failed' ? { ingestJobId: 'job-1' } : {}) } });
  });

  it('a processing write on a failed (swept) row writes nothing: no hook, no broadcast', async () => {
    (Video.update as MockFn).mockImplementation(() => Promise.resolve([0]));
    await updateVideoStatus('vid-1', 'processing', 90, 'memory_import');
    expect(mockOnVideoTerminal).not.toHaveBeenCalled();
    expect(emitted).toHaveLength(0);
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('vid-1 already has a final outcome'));
  });

  it('a completed write on a failed row warns with both ids, goes through, and runs the recount', async () => {
    (Video.findByPk as MockFn).mockImplementation(() => Promise.resolve({ id: 'vid-1', youtubeId: 'yt-1', processingStatus: 'failed', ingestJobId: 'job-1' }));
    await updateVideoStatus('vid-1', 'completed', 100, 'completed');
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/Late import after a final failure: video vid-1, ingest job job-1\..*refund stays/));
    expect(Video.update).toHaveBeenCalledWith(expect.objectContaining({ processingStatus: 'completed' }),
      { where: { id: 'vid-1', processingStatus: notCompleted } });
    expect(mockOnVideoTerminal).toHaveBeenCalledWith('vid-1', 'completed', undefined);
    expect(emitted).toHaveLength(1);
  });

  it('an ordinary completion does not warn', async () => {
    await updateVideoStatus('vid-1', 'completed', 100, 'completed');
    expect(logger.warn).not.toHaveBeenCalledWith(expect.stringContaining('Late import'));
    expect(mockOnVideoTerminal).toHaveBeenCalledWith('vid-1', 'completed', undefined);
  });

  it('a second completion (already completed) writes nothing and reports nothing', async () => {
    (Video.findByPk as MockFn).mockImplementation(() => Promise.resolve({ id: 'vid-1', processingStatus: 'completed', ingestJobId: 'job-1' }));
    (Video.update as MockFn).mockImplementation(() => Promise.resolve([0]));
    await updateVideoStatus('vid-1', 'completed', 100, 'completed');
    expect(mockOnVideoTerminal).not.toHaveBeenCalled();
    expect(emitted).toHaveLength(0);
  });
});
