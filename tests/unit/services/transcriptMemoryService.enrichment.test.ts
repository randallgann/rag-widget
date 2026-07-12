/**
 * Unit tests for META-02: enrichment fields on ChatCopilotImportRequest
 *
 * Tests that all three call sites in transcriptMemoryService populate
 * channelName and uploadDate with correct values and D-09 fallbacks.
 *
 * These tests focus on the shape of the request object sent to
 * importToChatCopilot — captured via fetch mock.
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';

// ── Dependency mocks (must precede service import) ──────────────────────────

// KC-16: the resolver now imports the KnowledgeContext model, so it must be mocked here
// alongside the other models — otherwise the real model loads src/config/db and this suite
// (which stubs config/environment) blows up at import time.
jest.mock('../../../src/db/models/KnowledgeContext', () => ({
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

// Storage mock — shared mutable references so beforeEach can re-configure after clearAllMocks
const gcsTranscriptBody = JSON.stringify({
  video_id: 'yt-abc',
  video_title: 'Test Video',
  video_url: 'https://youtube.com/watch?v=abc',
  segments: [{ text: 'Hello world', start_time: 0.0, end_time: 3.0 }],
});

const mockGcsFileExists = jest.fn().mockImplementation(() => Promise.resolve([true]));
const mockGcsFileDownload = jest.fn().mockImplementation(
  () => Promise.resolve([Buffer.from(gcsTranscriptBody)])
);
const mockGcsFile = jest.fn().mockReturnValue({ exists: mockGcsFileExists, download: mockGcsFileDownload });
const mockGcsBucket = jest.fn().mockReturnValue({ file: mockGcsFile });
const mockStorageInstance = { bucket: mockGcsBucket };

jest.mock('@google-cloud/storage', () => ({
  Storage: jest.fn().mockImplementation(() => mockStorageInstance),
}));

jest.mock('../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../src/config/environment', () => ({
  __esModule: true,
  config: {
    gcp: {
      projectId: 'test-project',
      pubsub: {
        videoProcessingResultsTopic: 'test-results-topic',
        videoProcessingResultsSubscription: 'test-results-sub',
      },
    },
    kernelApi: { baseUrl: 'http://test-chat-copilot:3080' },
  },
}));

jest.mock('../../../src/db/models/Video', () => ({
  __esModule: true,
  default: { findByPk: jest.fn(), findOne: jest.fn(), update: jest.fn() },
}));

jest.mock('../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: { findByPk: jest.fn(), findOne: jest.fn(), findAll: jest.fn() },
}));

jest.mock('../../../src/db/models/Upload', () => ({
  __esModule: true,
  default: { findByPk: jest.fn(), update: jest.fn() },
}));

jest.mock('../../../src/db/models/Folder', () => ({
  __esModule: true,
  default: { findByPk: jest.fn() },
}));

jest.mock('../../../src/db/models/Widget', () => ({
  __esModule: true,
  default: { findByPk: jest.fn(), findOne: jest.fn(), update: jest.fn() },
}));

jest.mock('../../../src/db/models/ContentSource', () => ({
  __esModule: true,
  default: { findByPk: jest.fn(), findOne: jest.fn(), update: jest.fn() },
}));

jest.mock('../../../src/config/db', () => ({
  __esModule: true,
  default: {
    where: jest.fn(),
    json: jest.fn(),
    fn: jest.fn(),
    col: jest.fn(),
    literal: jest.fn(),
    Op: {},
  },
}));

// ── Import models AFTER mocking so they are the mock versions ───────────────
import { TranscriptMemoryService } from '../../../src/services/transcription/transcriptMemoryService';
import Video from '../../../src/db/models/Video';
import Channel from '../../../src/db/models/Channel';
import Upload from '../../../src/db/models/Upload';
import Folder from '../../../src/db/models/Folder';
import Widget from '../../../src/db/models/Widget';
import ContentSource from '../../../src/db/models/ContentSource';
import { Storage } from '@google-cloud/storage';

// ── Follow existing test pattern: typed MockFn + mockImplementation helper ──
type MockFn = jest.Mock<any>;
const mockResolved = (value: any) => jest.fn().mockImplementation(() => Promise.resolve(value));

// ── Shared fixtures ──────────────────────────────────────────────────────────

const PUBLISHED_AT = new Date('2024-03-15T10:00:00Z');
const CREATED_AT = new Date('2024-03-16T08:00:00Z');
const UPLOAD_CREATED_AT = new Date('2024-04-01T12:00:00Z');

const mockChannelData = {
  id: '11111111-2222-3333-4444-555555555555',
  name: 'My Tech Channel',
  userId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  folderId: null,
};

const mockVideoData = {
  id: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
  channelId: '11111111-2222-3333-4444-555555555555',
  title: 'Test Video',
  publishedAt: PUBLISHED_AT,
  createdAt: CREATED_AT,
};

const mockWidgetData = {
  id: 'cccccccc-dddd-eeee-ffff-000000000001',
  name: 'My Widget',
  slug: 'my-widget',
  channelId: null,
  userId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
};

const mockUploadData = {
  id: 'dddddddd-eeee-ffff-0000-111111111111',
  title: 'My Document',
  createdAt: UPLOAD_CREATED_AT,
};

// ── Helper to extract the parsed JSON body from the last fetch call ──────────

function getCapturedRequest(): Record<string, any> {
  const mockFetch = (global as any).fetch as MockFn;
  expect(mockFetch).toHaveBeenCalled();
  const callArgs = mockFetch.mock.calls[mockFetch.mock.calls.length - 1];
  const init = callArgs[1] as RequestInit;
  return JSON.parse(init.body as string);
}

function makeFetchSuccess() {
  (global as any).fetch = mockResolved({
    ok: true,
    json: mockResolved({
      importId: 'import-001',
      status: 'success',
      collectionName: 'cc-user-channel-default',
      segmentsImported: 1,
    }),
  });
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe('TranscriptMemoryService — META-02 enrichment fields', () => {
  let service: TranscriptMemoryService;

  beforeEach(() => {
    jest.clearAllMocks();
    makeFetchSuccess();

    // Re-configure GCS storage mocks BEFORE creating service instance
    // (clearAllMocks clears jest.fn() implementations including the Storage constructor)
    mockGcsFileExists.mockImplementation(() => Promise.resolve([true]));
    mockGcsFileDownload.mockImplementation(() => Promise.resolve([Buffer.from(gcsTranscriptBody)]));
    mockGcsFile.mockReturnValue({ exists: mockGcsFileExists, download: mockGcsFileDownload });
    mockGcsBucket.mockReturnValue({ file: mockGcsFile });
    (Storage as unknown as MockFn).mockImplementation(() => mockStorageInstance);

    service = new TranscriptMemoryService();
    // Directly override the private storageClient to bypass any constructor mock resolution issues
    (service as any).storageClient = mockStorageInstance;

    // Default safe stubs
    (Folder.findByPk as MockFn).mockImplementation(() => Promise.resolve(null));
    (Widget.update as MockFn).mockImplementation(() => Promise.resolve([1]));
    (Widget.findOne as MockFn).mockImplementation(() => Promise.resolve(null));
    (ContentSource.findByPk as MockFn).mockImplementation(() => Promise.resolve(null));
    (ContentSource.findOne as MockFn).mockImplementation(() => Promise.resolve(null));
    (ContentSource.update as MockFn).mockImplementation(() => Promise.resolve([1]));
    (Video.update as MockFn).mockImplementation(() => Promise.resolve([1]));
    (Upload.update as MockFn).mockImplementation(() => Promise.resolve([1]));
    (Channel.findAll as MockFn).mockImplementation(() => Promise.resolve([]));
  });

  // ── Test 1: processTranscript — channel.name and Video.publishedAt ─────────

  it('Test 1: processTranscript sets channelName=Channel.name and uploadDate=Video.publishedAt', async () => {
    (Video.findByPk as MockFn).mockImplementation(() => Promise.resolve({ ...mockVideoData }));
    (Video.findOne as MockFn).mockImplementation(() => Promise.resolve(null));
    (Channel.findByPk as MockFn).mockImplementation(() => Promise.resolve({ ...mockChannelData }));

    await (service as any).processTranscript({
      message_id: 'msg-001',
      video_id: mockVideoData.id,
      video_url: 'https://youtube.com/watch?v=abc',
      status: 'completed',
      transcript_location: 'gs://bucket/path/transcript.json',
      channel_id: mockChannelData.id,
      user_id: mockChannelData.userId,
      video_title: 'Test Video',
      timestamp: new Date().toISOString(),
    });

    const body = getCapturedRequest();

    expect(body.channelName).toBe('My Tech Channel');
    expect(body.uploadDate).toBe(PUBLISHED_AT.toISOString());
    // channelName must NOT be the channelId UUID (Pitfall 3)
    expect(body.channelName).not.toBe(mockChannelData.id);
    expect(body.channelName).not.toBe(mockVideoData.channelId);
  });

  // ── Test 2: processTranscript — publishedAt null falls back to createdAt ──

  it('Test 2: processTranscript falls back to Video.createdAt when publishedAt is null', async () => {
    (Video.findByPk as MockFn).mockImplementation(() =>
      Promise.resolve({ ...mockVideoData, publishedAt: null })
    );
    (Video.findOne as MockFn).mockImplementation(() => Promise.resolve(null));
    (Channel.findByPk as MockFn).mockImplementation(() => Promise.resolve({ ...mockChannelData }));

    await (service as any).processTranscript({
      message_id: 'msg-002',
      video_id: mockVideoData.id,
      video_url: 'https://youtube.com/watch?v=abc',
      status: 'completed',
      transcript_location: 'gs://bucket/path/transcript.json',
      channel_id: mockChannelData.id,
      user_id: mockChannelData.userId,
      video_title: 'Test Video',
      timestamp: new Date().toISOString(),
    });

    const body = getCapturedRequest();

    expect(body.channelName).toBe('My Tech Channel');
    expect(body.uploadDate).toBe(CREATED_AT.toISOString());
    expect(body.uploadDate).not.toBeNull();
    expect(body.uploadDate).not.toBe('');
  });

  // ── Test 3: processWidgetContent — standalone widget uses widget.name ──────

  it('Test 3: processWidgetContent (standalone widget) sets channelName=widget.name and non-null uploadDate', async () => {
    const standaloneWidget = { ...mockWidgetData, channelId: null };
    (Widget.findByPk as MockFn).mockImplementation(() => Promise.resolve(standaloneWidget));
    (ContentSource.findByPk as MockFn).mockImplementation(() =>
      Promise.resolve({ id: 'cs-uuid-5555', createdAt: CREATED_AT, vectorCount: 0, widgetId: standaloneWidget.id })
    );

    await (service as any).processWidgetContent({
      message_id: 'msg-003',
      type: 'widget_content',
      content_source_id: 'cs-uuid-5555',
      widget_id: standaloneWidget.id,
      user_id: 'user-uuid-9999',
      source_type: 'youtube',
      status: 'completed',
      segments: [{ text: 'Hello', start_time: 0.0, end_time: 3.0 }],
      metadata: { title: 'Widget Video', chunkCount: 1, totalCharacters: 5 },
      timestamp: new Date().toISOString(),
    });

    const body = getCapturedRequest();

    expect(body.channelName).toBe('My Widget');
    expect(body.uploadDate).toBeTruthy();
    expect(() => new Date(body.uploadDate)).not.toThrow();
    // channelName must not be a UUID
    expect(body.channelName).not.toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

    // AMENDMENT 1 (KC1_USERID_DECISION.md, Option C / rider 1): the standalone ingest branch
    // is keyed on widget.userId, NOT the Pub/Sub message's user_id. validateWidgetAccess forces
    // the two equal for every API-reachable ingest; this fixture diverges them deliberately
    // (widget.userId = 'aaaaaaaa-…' vs message user_id = 'user-uuid-9999') to PIN the rule.
    // If this assertion ever flips back to 'user-uuid-9999', the T-22-15 namespace-injection
    // surface has been re-opened — fix the service, not this test.
    expect(body.userId).toBe(mockWidgetData.userId);
    expect(body.userId).not.toBe('user-uuid-9999');

    // …and the contextId is still the widget slug, so the collection remains
    // cc-{widget.userId}-my-widget-default.
    expect(body.channelId).toBe('my-widget');
  });

  // ── Test 4: processDocument — channelName='Uploads', uploadDate=createdAt ──

  it('Test 4: processDocument sets channelName="Uploads" and uploadDate=upload.createdAt', async () => {
    (Upload.findByPk as MockFn).mockImplementation(() => Promise.resolve({ ...mockUploadData }));
    (Folder.findByPk as MockFn).mockImplementation(() => Promise.resolve(null));

    await (service as any).processDocument({
      message_id: 'msg-004',
      type: 'document',
      upload_id: mockUploadData.id,
      video_id: mockUploadData.id,
      user_id: 'user-uuid-9999',
      channel_id: 'default',
      status: 'completed',
      segments: [{ text: 'Document text', start_time: 0.0, end_time: 1.0 }],
      metadata: {
        documentType: 'pdf',
        filename: 'test.pdf',
        title: 'Test Document',
        chunkCount: 1,
        totalCharacters: 13,
        estimatedTokens: 3,
      },
      timestamp: new Date().toISOString(),
    });

    const body = getCapturedRequest();

    expect(body.channelName).toBe('Uploads');
    expect(body.uploadDate).toBe(UPLOAD_CREATED_AT.toISOString());
    expect(body.channelName).not.toBe(mockUploadData.id);
    expect(body.channelName).not.toBe('default');
  });

  // ── Test 5: channelName is NEVER a UUID at any call site ──────────────────

  it('Test 5: channelName is never equal to channelId/contextId UUID (Pitfall 3 guard)', async () => {
    (Video.findByPk as MockFn).mockImplementation(() => Promise.resolve({ ...mockVideoData }));
    (Video.findOne as MockFn).mockImplementation(() => Promise.resolve(null));
    (Channel.findByPk as MockFn).mockImplementation(() => Promise.resolve({ ...mockChannelData }));

    await (service as any).processTranscript({
      message_id: 'msg-005',
      video_id: mockVideoData.id,
      video_url: 'https://youtube.com/watch?v=abc',
      status: 'completed',
      transcript_location: 'gs://bucket/path/transcript.json',
      channel_id: mockChannelData.id,
      user_id: mockChannelData.userId,
      video_title: 'Test Video',
      timestamp: new Date().toISOString(),
    });

    const body = getCapturedRequest();
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    // channelName must be human-readable, not a UUID
    expect(body.channelName).not.toMatch(uuidPattern);
    // channelId (the contextId) differs from channelName
    expect(body.channelId).not.toBe(body.channelName);
  });
});
