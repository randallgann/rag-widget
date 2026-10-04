/**
 * demoTranscriptImport.test.ts
 * Owner: 17-07 / Task 2 / Wave 1 (GAP-01 closure)
 *
 * Integration test for the GAP-01 routing path: a completed Whisper transcript for a
 * channel-less, content_source-backed (is_demo / standalone) widget must be routed
 * through processWidgetContent so the content_source reaches vectorCount > 0 and the
 * widget's Qdrant collection / kernel become "created".
 *
 * This exercises transcriptMemoryService end-to-end through the service surface with
 * external boundaries mocked (GCS download + chat-copilot import fetch). Unit tests +
 * tsc could not catch GAP-01 — it was the routing between two real paths that was
 * broken — so this drives the actual processTranscript → fallback → processWidgetContent
 * flow. It fails against the pre-fix processTranscript (which returned early-and-silent).
 *
 * Invariants asserted (the GAP-01 truths):
 *   - channel-less is_demo widget → contentSource.vectorCount > 0 after completion
 *   - widget.qdrantCollectionStatus === 'created', qdrantCollectionName set, kernelStatus !== 'pending'
 *   - chat-copilot import called with the channel-less contextId (widget.slug || id), not a channel id
 * Guards:
 *   - regression: a channel-backed widget is NOT imported via the fallback (no double-import)
 *   - negative: unknown video_id with no content_source neither throws nor imports
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';

// ---- Mock GCP clients (avoid real network/credentials at construction) ----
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

// Mock the shared sequelize instance (db.ts destructures config.database at import).
jest.mock('../../../../src/config/db', () => ({
  __esModule: true,
  default: {
    where: jest.fn((left: any, right: any) => ({ __seqWhere: true, left, right })),
    json: jest.fn((path: string) => ({ __seqJson: path })),
  },
}));

// ---- Imports after mocks ----
import { TranscriptMemoryService } from '../../../../src/services/transcription/transcriptMemoryService';
import Video from '../../../../src/db/models/Video';
import Widget from '../../../../src/db/models/Widget';
import ContentSource from '../../../../src/db/models/ContentSource';

type MockFn = jest.Mock<any>;
const mockResolvedValue = (value: any) => jest.fn().mockImplementation(() => Promise.resolve(value));

const DEMO_ACCOUNT_ID = '00000000-0000-0000-0000-000000000001';
const YT_VIDEO_ID = 'aircAruvnKk'; // mirrors the 3Blue1Brown seed row from the live debug
const WIDGET_ID = 'widget-demo-001';
const CONTENT_SOURCE_ID = 'cs-demo-001';
const TRANSCRIPT_LOCATION = `gs://rag-widget-transcription-outputs/${YT_VIDEO_ID}.json`;

/** Wire the service's GCS download to return a transcript with `n` segments. */
function mockTranscriptSegments(service: TranscriptMemoryService, segments: Array<{ text: string; start_time: number; end_time: number }>) {
  const transcriptJson = JSON.stringify({
    video_id: YT_VIDEO_ID,
    video_title: 'But what is a neural network?',
    video_url: `https://www.youtube.com/watch?v=${YT_VIDEO_ID}`,
    segments,
  });
  (service as any).storageClient = {
    bucket: jest.fn().mockReturnValue({
      file: jest.fn().mockReturnValue({
        exists: mockResolvedValue([true]),
        download: mockResolvedValue([Buffer.from(transcriptJson)]),
      }),
    }),
  };
}

/** A channel-less is_demo widget instance with an update() spy. */
function makeChannelLessDemoWidget(overrides: Record<string, any> = {}) {
  return {
    id: WIDGET_ID,
    name: 'Demo: But what is a neural network?',
    userId: DEMO_ACCOUNT_ID,
    channelId: null,
    slug: null,
    isDemo: true,
    kernelStatus: 'pending',
    kernelCreatedAt: null,
    qdrantCollectionStatus: 'pending',
    qdrantCollectionName: `cc-${DEMO_ACCOUNT_ID}-${WIDGET_ID}-default`,
    qdrantCollectionCreatedAt: null,
    update: mockResolvedValue(undefined),
    ...overrides,
  };
}

function makeDemoContentSource(overrides: Record<string, any> = {}) {
  return {
    id: CONTENT_SOURCE_ID,
    widgetId: WIDGET_ID,
    userId: DEMO_ACCOUNT_ID,
    sourceType: 'youtube',
    title: 'Demo: But what is a neural network?',
    vectorCount: 0,
    metadata: { youtubeVideoId: YT_VIDEO_ID },
    ...overrides,
  };
}

describe('GAP-01: demo transcript import via content_source fallback', () => {
  let service: TranscriptMemoryService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new TranscriptMemoryService();
    (global as any).fetch = jest.fn();
  });

  describe('channel-less is_demo widget → vectors', () => {
    it('routes a completed transcript into processWidgetContent and reaches vectorCount > 0', async () => {
      // No videos row exists for this YouTube ID
      (Video.findAll as MockFn).mockResolvedValue([]);
      (Video.findByPk as MockFn).mockResolvedValue(null);

      // content_source fallback lookup + owning channel-less widget
      const contentSource = makeDemoContentSource();
      const widget = makeChannelLessDemoWidget();
      (ContentSource.findAll as MockFn).mockResolvedValue([contentSource]);
      (Widget.findByPk as MockFn).mockResolvedValue(widget);

      // After processWidgetContent imports, vectorCount is persisted via ContentSource.update;
      // the post-import re-read should reflect the imported count.
      (ContentSource.update as MockFn).mockResolvedValue([1]);
      (ContentSource.findByPk as MockFn).mockResolvedValue({ ...contentSource, vectorCount: 3, widgetId: WIDGET_ID });

      mockTranscriptSegments(service, [
        { text: 'A neural network is a function.', start_time: 0, end_time: 10 },
        { text: 'It is built from layers of neurons.', start_time: 10, end_time: 20 },
        { text: 'Each neuron holds an activation.', start_time: 20, end_time: 30 },
      ]);

      // chat-copilot import succeeds with 3 segments imported
      (global as any).fetch = mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          importId: 'imp-demo-1',
          status: 'success',
          collectionName: `cc-${DEMO_ACCOUNT_ID}-${WIDGET_ID}-default`,
          segmentsImported: 3,
        }),
      });

      await (service as any).processTranscript({
        message_id: 'msg-demo-1',
        video_id: YT_VIDEO_ID,
        video_url: `https://www.youtube.com/watch?v=${YT_VIDEO_ID}`,
        status: 'completed',
        transcript_location: TRANSCRIPT_LOCATION,
        timestamp: new Date().toISOString(),
      });

      // vectorCount persisted > 0 (== 3 from the import mock)
      const vectorUpdateCall = (ContentSource.update as MockFn).mock.calls.find(
        (c: any) => typeof c[0]?.vectorCount === 'number'
      ) as any;
      expect(vectorUpdateCall).toBeDefined();
      expect(vectorUpdateCall[0].vectorCount).toBeGreaterThan(0);
      expect(vectorUpdateCall[0].vectorCount).toBe(3);
    });

    it('flips qdrantCollectionStatus to "created" and leaves kernelStatus not pending', async () => {
      (Video.findAll as MockFn).mockResolvedValue([]);
      (Video.findByPk as MockFn).mockResolvedValue(null);

      const contentSource = makeDemoContentSource();
      const widget = makeChannelLessDemoWidget();
      (ContentSource.findAll as MockFn).mockResolvedValue([contentSource]);
      (Widget.findByPk as MockFn).mockResolvedValue(widget);
      (ContentSource.update as MockFn).mockResolvedValue([1]);
      (ContentSource.findByPk as MockFn).mockResolvedValue({ ...contentSource, vectorCount: 2 });

      mockTranscriptSegments(service, [
        { text: 'Segment one.', start_time: 0, end_time: 10 },
        { text: 'Segment two.', start_time: 10, end_time: 20 },
      ]);

      (global as any).fetch = mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          importId: 'imp-demo-2',
          status: 'success',
          collectionName: `cc-${DEMO_ACCOUNT_ID}-${WIDGET_ID}-default`,
          segmentsImported: 2,
        }),
      });

      await (service as any).processTranscript({
        message_id: 'msg-demo-2',
        video_id: YT_VIDEO_ID,
        video_url: `https://www.youtube.com/watch?v=${YT_VIDEO_ID}`,
        status: 'completed',
        transcript_location: TRANSCRIPT_LOCATION,
        timestamp: new Date().toISOString(),
      });

      // updateWidgetQdrantStatus runs on the same widget instance
      const widgetUpdate = (widget.update as MockFn).mock.calls.find(
        (c: any) => c[0]?.qdrantCollectionStatus === 'created'
      ) as any;
      expect(widgetUpdate).toBeDefined();
      expect(widgetUpdate[0].qdrantCollectionStatus).toBe('created');
      expect(widgetUpdate[0].qdrantCollectionName).toBe(`cc-${DEMO_ACCOUNT_ID}-${WIDGET_ID}-default`);
      // kernel readiness: a pending demo widget is promoted to 'created'
      expect(widgetUpdate[0].kernelStatus).toBe('created');
      expect(widgetUpdate[0].kernelStatus).not.toBe('pending');
    });

    it('imports with the channel-less contextId (widget.slug || id), proving the standalone branch', async () => {
      (Video.findAll as MockFn).mockResolvedValue([]);
      (Video.findByPk as MockFn).mockResolvedValue(null);

      const contentSource = makeDemoContentSource();
      // slug is null → contextId must fall back to widget.id (NOT a channel id)
      const widget = makeChannelLessDemoWidget({ slug: null });
      (ContentSource.findAll as MockFn).mockResolvedValue([contentSource]);
      (Widget.findByPk as MockFn).mockResolvedValue(widget);
      (ContentSource.update as MockFn).mockResolvedValue([1]);
      (ContentSource.findByPk as MockFn).mockResolvedValue({ ...contentSource, vectorCount: 1 });

      mockTranscriptSegments(service, [{ text: 'Only segment.', start_time: 0, end_time: 5 }]);

      const fetchMock = mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          importId: 'imp-demo-3',
          status: 'success',
          collectionName: `cc-${DEMO_ACCOUNT_ID}-${WIDGET_ID}-default`,
          segmentsImported: 1,
        }),
      });
      (global as any).fetch = fetchMock;

      await (service as any).processTranscript({
        message_id: 'msg-demo-3',
        video_id: YT_VIDEO_ID,
        video_url: `https://www.youtube.com/watch?v=${YT_VIDEO_ID}`,
        status: 'completed',
        transcript_location: TRANSCRIPT_LOCATION,
        timestamp: new Date().toISOString(),
      });

      // The chat-copilot import body proves the standalone branch: userId = DEMO_ACCOUNT_ID,
      // channelId (contextId) = widget.id (since slug is null), NOT a channel UUID.
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const fetchCall = (fetchMock as MockFn).mock.calls[0] as any;
      const body = JSON.parse(fetchCall[1].body as string);
      expect(body.userId).toBe(DEMO_ACCOUNT_ID);
      expect(body.channelId).toBe(WIDGET_ID);
      expect(body.sourceType).toBe('youtube');
    });
  });

  describe('regression: channel-backed widget is not double-imported via fallback', () => {
    it('does not call chat-copilot import for a widget with a non-null channelId', async () => {
      // Pre-condition for the fallback: no videos row matched (so the videos path didn't run),
      // but a matching content_source points at a CHANNEL-backed widget. The guard must skip it.
      (Video.findAll as MockFn).mockResolvedValue([]);
      (Video.findByPk as MockFn).mockResolvedValue(null);

      const contentSource = makeDemoContentSource();
      const channelWidget = makeChannelLessDemoWidget({ channelId: 'channel-real-123', isDemo: false });
      (ContentSource.findAll as MockFn).mockResolvedValue([contentSource]);
      (Widget.findByPk as MockFn).mockResolvedValue(channelWidget);

      const fetchMock = jest.fn();
      (global as any).fetch = fetchMock;

      await (service as any).processTranscript({
        message_id: 'msg-regress-1',
        video_id: YT_VIDEO_ID,
        video_url: `https://www.youtube.com/watch?v=${YT_VIDEO_ID}`,
        status: 'completed',
        transcript_location: TRANSCRIPT_LOCATION,
        timestamp: new Date().toISOString(),
      });

      // No import attempted; the channel-backed widget is not touched by the fallback.
      expect(fetchMock).not.toHaveBeenCalled();
      expect(channelWidget.update).not.toHaveBeenCalled();
    });
  });

  describe('negative: unknown video_id with no content_source', () => {
    it('neither throws nor imports when no content_source matches', async () => {
      (Video.findAll as MockFn).mockResolvedValue([]);
      (Video.findByPk as MockFn).mockResolvedValue(null);
      (ContentSource.findAll as MockFn).mockResolvedValue([null]);

      const fetchMock = jest.fn();
      (global as any).fetch = fetchMock;

      await expect(
        (service as any).processTranscript({
          message_id: 'msg-neg-1',
          video_id: 'unknown-video-xyz',
          video_url: 'https://www.youtube.com/watch?v=unknown-video-xyz',
          status: 'completed',
          transcript_location: 'gs://bucket/unknown-video-xyz.json',
          timestamp: new Date().toISOString(),
        })
      ).resolves.toBeUndefined();

      expect(fetchMock).not.toHaveBeenCalled();
      expect(Widget.findByPk).not.toHaveBeenCalled();
    });
  });

  describe('CR-01 guard: empty video_id must not match extraction-failed demo rows', () => {
    it('short-circuits before any content_source lookup when video_id is empty', async () => {
      (Video.findAll as MockFn).mockResolvedValue([]);
      (Video.findByPk as MockFn).mockResolvedValue(null);
      // If the guard were missing, this would match a demo row whose
      // metadata.youtubeVideoId === '' and bind the transcript to the wrong widget.
      (ContentSource.findOne as MockFn).mockResolvedValue(makeDemoContentSource({ metadata: { youtubeVideoId: '' } }));
      (Widget.findByPk as MockFn).mockResolvedValue(makeChannelLessDemoWidget());

      const fetchMock = jest.fn();
      (global as any).fetch = fetchMock;

      await expect(
        (service as any).processTranscript({
          message_id: 'msg-empty-vid',
          video_id: '',
          video_url: 'https://www.youtube.com/watch?v=',
          status: 'completed',
          transcript_location: 'gs://bucket/empty.json',
          timestamp: new Date().toISOString(),
        })
      ).resolves.toBeUndefined();

      // The guard fires before the content_source lookup — no lookup, no import.
      expect(ContentSource.findOne).not.toHaveBeenCalled();
      expect(Widget.findByPk).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});

/**
 * M0 cross-tenant routing: the same YouTube video can exist in several tenants' channels or
 * widgets. A completion must route by the publisher's correlation ids, and a bare YouTube-ID
 * completion may only route when the match is unambiguous — never to an arbitrary tenant.
 */
describe('completion routing: correlation first, never guess across tenants', () => {
  let service: TranscriptMemoryService;

  const completion = (overrides: Record<string, any> = {}) => ({
    message_id: 'msg-route-1',
    video_id: YT_VIDEO_ID,
    video_url: `https://www.youtube.com/watch?v=${YT_VIDEO_ID}`,
    status: 'completed',
    transcript_location: TRANSCRIPT_LOCATION,
    timestamp: new Date().toISOString(),
    ...overrides,
  });

  const importOk = () => mockResolvedValue({
    ok: true,
    json: () => Promise.resolve({ importId: 'imp-1', status: 'success', collectionName: 'cc-x', segmentsImported: 1 }),
  });

  beforeEach(() => {
    jest.clearAllMocks();
    service = new TranscriptMemoryService();
    mockTranscriptSegments(service, [{ text: 'Segment one.', start_time: 0, end_time: 10 }]);
  });

  it('routes by correlation.content_source_id with an exact lookup (no YouTube-ID search)', async () => {
    const contentSource = makeDemoContentSource();
    (Video.findByPk as MockFn).mockResolvedValue(null);
    (ContentSource.findByPk as MockFn).mockResolvedValue(contentSource);
    (Widget.findByPk as MockFn).mockResolvedValue(makeChannelLessDemoWidget());
    (ContentSource.update as MockFn).mockResolvedValue([1]);
    const fetchMock = importOk();
    (global as any).fetch = fetchMock;

    await (service as any).processTranscript(completion({ correlation: { content_source_id: CONTENT_SOURCE_ID } }));

    expect(ContentSource.findByPk).toHaveBeenCalledWith(CONTENT_SOURCE_ID);
    expect(ContentSource.findAll).not.toHaveBeenCalled();
    expect(Video.findAll).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalled();
  });

  it('does NOT import when two tenants hold the same YouTube video and neither is in flight', async () => {
    (Video.findAll as MockFn).mockResolvedValue([]);
    const candidates = [
      makeDemoContentSource({ id: 'cs-tenant-a', processingStatus: 'completed' }),
      makeDemoContentSource({ id: 'cs-tenant-b', processingStatus: 'completed' }),
    ];
    (ContentSource.findAll as MockFn).mockResolvedValue(candidates);
    // A single-row lookup would arbitrarily return one tenant's row — the old bug
    (ContentSource.findOne as MockFn).mockResolvedValue(candidates[0]);
    (Widget.findByPk as MockFn).mockResolvedValue(makeChannelLessDemoWidget());
    const fetchMock = jest.fn();
    (global as any).fetch = fetchMock;

    await (service as any).processTranscript(completion());

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('routes a bare YouTube-ID completion to the single in-flight content source among several', async () => {
    (Video.findAll as MockFn).mockResolvedValue([]);
    const inFlight = makeDemoContentSource({ id: 'cs-in-flight', processingStatus: 'processing' });
    (ContentSource.findAll as MockFn).mockResolvedValue([
      makeDemoContentSource({ id: 'cs-done', processingStatus: 'completed' }),
      inFlight,
    ]);
    (Widget.findByPk as MockFn).mockResolvedValue(makeChannelLessDemoWidget());
    (ContentSource.update as MockFn).mockResolvedValue([1]);
    (ContentSource.findByPk as MockFn).mockResolvedValue(inFlight);
    (global as any).fetch = importOk();

    await (service as any).processTranscript(completion());

    expect(Widget.findByPk).toHaveBeenCalledWith(WIDGET_ID);
    const statusUpdate = (ContentSource.update as MockFn).mock.calls.find((c: any) => c[1]?.where?.id === 'cs-done');
    expect(statusUpdate).toBeUndefined();
  });

  it('does NOT pick a videos row when the YouTube ID matches several tenants\' channels', async () => {
    const videos = [
      { id: 'v-tenant-a', youtubeId: YT_VIDEO_ID, channelId: 'ch-a', processingStatus: 'completed' },
      { id: 'v-tenant-b', youtubeId: YT_VIDEO_ID, channelId: 'ch-b', processingStatus: 'completed' },
    ];
    (Video.findAll as MockFn).mockResolvedValue(videos);
    // A single-row lookup would arbitrarily return one tenant's row — the old bug
    (Video.findOne as MockFn).mockResolvedValue(videos[0]);
    (ContentSource.findAll as MockFn).mockResolvedValue([]);
    const fetchMock = jest.fn();
    (global as any).fetch = fetchMock;

    await (service as any).processTranscript(completion());

    expect(fetchMock).not.toHaveBeenCalled();
    expect(Video.update).not.toHaveBeenCalled();
  });

  it('routes by correlation.video_id with findByPk before any YouTube-ID lookup', async () => {
    (Video.findByPk as MockFn).mockResolvedValue(null);
    (ContentSource.findAll as MockFn).mockResolvedValue([]);
    (Video.findAll as MockFn).mockResolvedValue([]);
    (global as any).fetch = jest.fn();

    await (service as any).processTranscript(completion({ correlation: { video_id: '11111111-2222-3333-4444-555555555555' } }));

    expect(Video.findByPk).toHaveBeenCalledWith('11111111-2222-3333-4444-555555555555');
  });
});
