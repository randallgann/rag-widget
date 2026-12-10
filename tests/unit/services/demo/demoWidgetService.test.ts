/**
 * demoWidgetService.test.ts
 * Owner: 17-03 / Task 2 / Wave 2
 *
 * Behavioral tests for demo widget lifecycle:
 *   - createDemoWidget: isDemo=true, DEMO_ACCOUNT_ID, expiresAt set, no triggerTranscription (cost-ceiling)
 *   - adoptDemoContent: re-keys widget + content_source, calls triggerTranscription exactly once
 *   - cleanupExpiredWidget: ignores non-demo widgets; deletes collection + rows + widget
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';

// ---- Mock logger ----
jest.mock('../../../../src/config/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

// ---- Mock Widget model ----
const mockWidgetCreate = jest.fn() as jest.Mock<any>;
const mockWidgetUpdate = jest.fn() as jest.Mock<any>;
const mockWidgetFindByPk = jest.fn() as jest.Mock<any>;
const mockWidgetFindOne = jest.fn() as jest.Mock<any>;

jest.mock('../../../../src/db/models/Widget', () => ({
  __esModule: true,
  default: {
    create: mockWidgetCreate,
    update: mockWidgetUpdate,
    findByPk: mockWidgetFindByPk,
    findOne: mockWidgetFindOne,
  },
}));

// ---- KC-17: the transaction + the knowledge_contexts registry ----
// Sentinel transaction so the assertions can prove which writes joined it — and, crucially,
// that the chat-copilot fetch and triggerTranscription did NOT (T-24-12).
//
// The default export must be a REAL Sequelize instance (it never connects — `new Sequelize()`
// only builds config): the resolver's require graph pulls in Channel/Folder, whose `Model.init`
// calls need a genuine Sequelize. Only `transaction` is stubbed.
const MOCK_TX = { id: 'mock-tx' };
const mockTransaction = jest.fn(async (cb: any) => cb({ id: 'mock-tx' })) as jest.Mock<any>;
jest.mock('../../../../src/config/db', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Sequelize } = require('sequelize');
  const instance = new Sequelize('postgres://u:p@localhost:5432/testdb', { logging: false });
  instance.transaction = (cb: any) => mockTransaction(cb);
  return { __esModule: true, default: instance };
});

const mockKcBulkCreate = jest.fn() as jest.Mock<any>;
const mockKcFindOne = jest.fn() as jest.Mock<any>;
jest.mock('../../../../src/db/models/KnowledgeContext', () => ({
  __esModule: true,
  default: {
    bulkCreate: mockKcBulkCreate,
    findOne: mockKcFindOne,
    findByPk: jest.fn(),
  },
}));

// ---- Mock ContentSource model ----
const mockContentSourceCreate = jest.fn() as jest.Mock<any>;
const mockContentSourceUpdate = jest.fn() as jest.Mock<any>;
const mockContentSourceDestroy = jest.fn() as jest.Mock<any>;
const mockContentSourceFindOne = jest.fn() as jest.Mock<any>;

jest.mock('../../../../src/db/models/ContentSource', () => ({
  __esModule: true,
  default: {
    create: mockContentSourceCreate,
    update: mockContentSourceUpdate,
    destroy: mockContentSourceDestroy,
    findOne: mockContentSourceFindOne,
  },
}));

// ---- Mock chunker ----
const mockChunkText = jest.fn() as jest.Mock<any>;
jest.mock('../../../../src/services/processing/chunker', () => ({
  __esModule: true,
  chunkText: mockChunkText,
}));

// ---- Mock embeddingService ----
const mockGetEmbeddings = jest.fn() as jest.Mock<any>;
jest.mock('../../../../src/services/guardrails/embeddingService', () => ({
  __esModule: true,
  embeddingService: { getEmbeddings: mockGetEmbeddings },
}));

// ---- Mock transcriptionTriggerService ----
const mockTriggerTranscription = jest.fn() as jest.Mock<any>;
jest.mock('../../../../src/services/transcription/transcriptionTrigger', () => ({
  __esModule: true,
  transcriptionTriggerService: { triggerTranscription: mockTriggerTranscription },
}));

// ---- Mock AppError ----
jest.mock('../../../../src/api/middlewares/errorHandler', () => ({
  __esModule: true,
  AppError: class AppError extends Error {
    statusCode: number;
    constructor(message: string, statusCode: number) {
      super(message);
      this.statusCode = statusCode;
    }
  },
}));

// ---- Mock fetch (used to call chat-copilot and Qdrant) ----
const mockFetch = jest.fn() as jest.Mock<any>;
global.fetch = mockFetch as any;

import {
  createDemoWidget,
  adoptDemoContent,
  cleanupExpiredWidget,
  seedSampleWidget,
  findSampleWidget,
} from '../../../../src/services/demo/demoWidgetService';

// ---- Test constants ----
const DEMO_ACCOUNT_ID = '00000000-0000-0000-0000-000000000001';
const YOUTUBE_URL = 'https://www.youtube.com/watch?v=abc123';
const CAPTION_TEXT = 'Hello world. This is a test caption for the demo widget.';
const WIDGET_ID = 'widget-demo-999';
const CONTENT_SOURCE_ID = 'cs-001';

/**
 * Build a mock widget instance with an `update` and `destroy` method
 */
function makeMockWidget(overrides: Record<string, any> = {}) {
  const widget = {
    id: WIDGET_ID,
    name: `Demo: ${YOUTUBE_URL.slice(0, 60)}`,
    userId: DEMO_ACCOUNT_ID,
    isDemo: true,
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    status: 'active',
    qdrantCollectionName: `cc-${DEMO_ACCOUNT_ID}-${WIDGET_ID}-default`,
    ...overrides,
    update: (jest.fn() as jest.Mock<any>).mockResolvedValue(null),
    destroy: (jest.fn() as jest.Mock<any>).mockResolvedValue(null),
  };
  return widget;
}

/**
 * Build a mock content source instance with an `update` method
 */
function makeMockContentSource(overrides: Record<string, any> = {}) {
  return {
    id: CONTENT_SOURCE_ID,
    widgetId: WIDGET_ID,
    userId: DEMO_ACCOUNT_ID,
    sourceType: 'youtube',
    metadata: { youtubeVideoId: 'abc123', youtubeUrl: YOUTUBE_URL },
    ...overrides,
    update: (jest.fn() as jest.Mock<any>).mockResolvedValue(null),
  };
}

describe('demoWidgetService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.DEMO_ACCOUNT_ID = DEMO_ACCOUNT_ID;

    // KC-17 defaults: the transaction runs its callback; the registry upsert resolves.
    mockTransaction.mockImplementation(async (cb: any) => cb(MOCK_TX));
    mockKcBulkCreate.mockResolvedValue([]);
    mockKcFindOne.mockResolvedValue({
      id: 'kc-demo',
      userId: DEMO_ACCOUNT_ID,
      contextId: WIDGET_ID,
      origin: 'demo',
    });

    // Default: chunker returns one chunk
    mockChunkText.mockReturnValue([
      { text: CAPTION_TEXT, index: 0, startPosition: 0, endPosition: CAPTION_TEXT.length, estimatedTokens: 10 },
    ]);

    // Default: embeddings are available
    mockGetEmbeddings.mockResolvedValue([
      { embedding: [0.1, 0.2], tokensUsed: 10, model: 'text-embedding-ada-002' },
    ]);

    // Default: chat-copilot import succeeds
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        importId: 'imp-001',
        status: 'success',
        collectionName: `cc-${DEMO_ACCOUNT_ID}-${WIDGET_ID}-default`,
        segmentsImported: 1,
      }),
    });
  });

  afterEach(() => {
    delete process.env.DEMO_ACCOUNT_ID;
  });

  // =========================================================================
  // createDemoWidget
  // =========================================================================
  describe('createDemoWidget', () => {
    it('creates a widget with isDemo=true and userId=DEMO_ACCOUNT_ID', async () => {
      const mockWidget = makeMockWidget();
      mockWidgetCreate.mockResolvedValue(mockWidget);
      mockContentSourceCreate.mockResolvedValue(makeMockContentSource());

      await createDemoWidget(YOUTUBE_URL, CAPTION_TEXT);

      expect(mockWidgetCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: DEMO_ACCOUNT_ID,
          isDemo: true,
          status: 'active',
        }),
        { transaction: MOCK_TX }   // KC-17: the widget row commits with its registry linkage
      );
    });

    it('sets expiresAt to approximately now + 24h', async () => {
      const mockWidget = makeMockWidget();
      mockWidgetCreate.mockResolvedValue(mockWidget);
      mockContentSourceCreate.mockResolvedValue(makeMockContentSource());

      const before = Date.now();
      await createDemoWidget(YOUTUBE_URL, CAPTION_TEXT);
      const after = Date.now();

      const createCall = mockWidgetCreate.mock.calls[0][0] as any;
      const expiresAt: Date = createCall.expiresAt;
      const expectedLow = before + 23 * 60 * 60 * 1000;
      const expectedHigh = after + 25 * 60 * 60 * 1000;

      expect(expiresAt.getTime()).toBeGreaterThan(expectedLow);
      expect(expiresAt.getTime()).toBeLessThan(expectedHigh);
    });

    it('sets qdrantCollectionName matching cc-{DEMO_ACCOUNT_ID}-{widgetId}-default', async () => {
      const mockWidget = makeMockWidget();
      mockWidgetCreate.mockResolvedValue(mockWidget);
      mockContentSourceCreate.mockResolvedValue(makeMockContentSource());

      await createDemoWidget(YOUTUBE_URL, CAPTION_TEXT);

      // update() is called on the widget instance to set qdrantCollectionName.
      // D-07: byte-identical to the pre-KC-3 name — the FK is written alongside it, not instead.
      expect(mockWidget.update).toHaveBeenCalledWith(
        expect.objectContaining({
          qdrantCollectionName: `cc-${DEMO_ACCOUNT_ID}-${WIDGET_ID}-default`,
          knowledgeContextId: 'kc-demo',
        }),
        { transaction: MOCK_TX }
      );
    });

    it('KC-17: registers an origin=demo context row for (DEMO_ACCOUNT_ID, widget.id) inside the transaction', async () => {
      const mockWidget = makeMockWidget();
      mockWidgetCreate.mockResolvedValue(mockWidget);
      mockContentSourceCreate.mockResolvedValue(makeMockContentSource());

      await createDemoWidget(YOUTUBE_URL, CAPTION_TEXT);

      expect(mockKcBulkCreate).toHaveBeenCalledWith(
        [expect.objectContaining({
          userId: DEMO_ACCOUNT_ID,
          contextId: WIDGET_ID,   // no channelId, no slug -> contextId = widget.id
          origin: 'demo',
        })],
        expect.objectContaining({ ignoreDuplicates: true, transaction: MOCK_TX })
      );
    });

    it('🔴 T-24-12: the chat-copilot import fetch happens AFTER the transaction commits, never inside it', async () => {
      const mockWidget = makeMockWidget();
      mockWidgetCreate.mockResolvedValue(mockWidget);
      mockContentSourceCreate.mockResolvedValue(makeMockContentSource());

      const order: string[] = [];
      mockTransaction.mockImplementation(async (cb: any) => {
        const result = await cb(MOCK_TX);
        order.push('tx-committed');
        return result;
      });
      mockFetch.mockImplementation(async () => {
        order.push('fetch');
        return {
          ok: true,
          json: async () => ({ collectionName: `cc-${DEMO_ACCOUNT_ID}-${WIDGET_ID}-default`, segmentsImported: 1 }),
        };
      });

      await createDemoWidget(YOUTUBE_URL, CAPTION_TEXT);

      expect(order).toEqual(['tx-committed', 'fetch']);
    });

    it('NEVER calls triggerTranscription (cost-ceiling invariant T-17-Cost)', async () => {
      const mockWidget = makeMockWidget();
      mockWidgetCreate.mockResolvedValue(mockWidget);
      mockContentSourceCreate.mockResolvedValue(makeMockContentSource());

      await createDemoWidget(YOUTUBE_URL, CAPTION_TEXT);

      // Cost-ceiling: Whisper must never be enqueued on the anonymous path
      expect(mockTriggerTranscription).toHaveBeenCalledTimes(0);
    });

    it('creates a ContentSource with sourceType=youtube and userId=DEMO_ACCOUNT_ID', async () => {
      const mockWidget = makeMockWidget();
      mockWidgetCreate.mockResolvedValue(mockWidget);
      mockContentSourceCreate.mockResolvedValue(makeMockContentSource());

      await createDemoWidget(YOUTUBE_URL, CAPTION_TEXT);

      expect(mockContentSourceCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: DEMO_ACCOUNT_ID,
          widgetId: WIDGET_ID,
          sourceType: 'youtube',
        })
      );
    });

    it('throws AppError 503 when embeddingService returns null', async () => {
      const mockWidget = makeMockWidget();
      mockWidgetCreate.mockResolvedValue(mockWidget);
      mockContentSourceCreate.mockResolvedValue(makeMockContentSource());
      mockGetEmbeddings.mockResolvedValue(null); // no embeddings configured

      await expect(createDemoWidget(YOUTUBE_URL, CAPTION_TEXT)).rejects.toMatchObject({
        statusCode: 503,
      });
      // triggerTranscription still must not be called
      expect(mockTriggerTranscription).toHaveBeenCalledTimes(0);
    });

    it('returns the created widget', async () => {
      const mockWidget = makeMockWidget();
      mockWidgetCreate.mockResolvedValue(mockWidget);
      mockContentSourceCreate.mockResolvedValue(makeMockContentSource());

      const result = await createDemoWidget(YOUTUBE_URL, CAPTION_TEXT);

      expect(result).toBe(mockWidget);
    });
  });

  // =========================================================================
  // adoptDemoContent
  // =========================================================================
  describe('adoptDemoContent', () => {
    const NEW_USER_ID = 'user-real-111';

    /** Build a valid ephemeral demo widget that passes CR-04 validation */
    const makeValidDemoWidget = () =>
      makeMockWidget({
        userId: DEMO_ACCOUNT_ID,
        isDemo: true,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000), // non-null = ephemeral
      });

    beforeEach(() => {
      mockWidgetUpdate.mockResolvedValue([1]);
      mockContentSourceUpdate.mockResolvedValue([1]);
      mockTriggerTranscription.mockResolvedValue({
        status: 'queued',
        message_id: 'm1',
        video_url: YOUTUBE_URL,
        video_id: 'abc123',
      });
      // CR-04: adoptDemoContent now loads the widget to validate it before re-keying.
      mockWidgetFindByPk.mockResolvedValue(makeValidDemoWidget());
    });

    it('re-keys widget: userId=newUserId, isDemo=false, expiresAt=null', async () => {
      mockContentSourceFindOne.mockResolvedValue(
        makeMockContentSource({ metadata: { youtubeVideoId: 'abc123', youtubeUrl: YOUTUBE_URL } })
      );

      await adoptDemoContent(WIDGET_ID, NEW_USER_ID);

      expect(mockWidgetUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: NEW_USER_ID,
          isDemo: false,
          expiresAt: null,
        }),
        expect.objectContaining({ where: { id: WIDGET_ID } })
      );
    });

    it('re-keys ContentSource rows to newUserId', async () => {
      mockContentSourceFindOne.mockResolvedValue(
        makeMockContentSource({ metadata: { youtubeVideoId: 'abc123', youtubeUrl: YOUTUBE_URL } })
      );

      await adoptDemoContent(WIDGET_ID, NEW_USER_ID);

      expect(mockContentSourceUpdate).toHaveBeenCalledWith(
        { userId: NEW_USER_ID },
        expect.objectContaining({ where: { widgetId: WIDGET_ID } })
      );
    });

    it('calls triggerTranscription exactly once with the YouTube URL', async () => {
      mockContentSourceFindOne.mockResolvedValue(
        makeMockContentSource({ metadata: { youtubeVideoId: 'abc123', youtubeUrl: YOUTUBE_URL } })
      );

      await adoptDemoContent(WIDGET_ID, NEW_USER_ID);

      expect(mockTriggerTranscription).toHaveBeenCalledTimes(1);
      expect(mockTriggerTranscription).toHaveBeenCalledWith(
        YOUTUBE_URL,
        expect.objectContaining({ modelType: 'openai' })
      );
    });

    // ---- KC-17 / T-24-23: the FK re-point ----

    it('🔴 T-24-23: re-points the knowledge-context FK to (newUserId, widgetId) with origin=widget', async () => {
      // If adoption left the FK at (DEMO_ACCOUNT_ID, widgetId), post-KC-17 resolveForWidget —
      // which reads the FK FIRST — would return DEMO_ACCOUNT_ID as the owner where PRE-PHASE it
      // returned the ADOPTING user. (userId, contextId) is the D-01 cross-service wire unit and
      // triggerTranscription fires immediately, so the wrong pair would be consumed on the very
      // next ingest. This is also the exact pair migration 014 backfills.
      mockContentSourceFindOne.mockResolvedValue(
        makeMockContentSource({ metadata: { youtubeVideoId: 'abc123', youtubeUrl: YOUTUBE_URL } })
      );
      mockKcFindOne.mockResolvedValue({
        id: 'kc-adopted',
        userId: NEW_USER_ID,
        contextId: WIDGET_ID,
        origin: 'widget',
      });

      await adoptDemoContent(WIDGET_ID, NEW_USER_ID);

      // origin is 'widget', NOT 'demo' — the widget is no longer a demo. Matches 014's
      // `CASE WHEN bool_or(w.is_demo) THEN 'demo' ELSE 'widget' END` for the same row.
      expect(mockKcBulkCreate).toHaveBeenCalledWith(
        [expect.objectContaining({
          userId: NEW_USER_ID,
          contextId: WIDGET_ID,
          origin: 'widget',
        })],
        expect.objectContaining({ ignoreDuplicates: true, transaction: MOCK_TX })
      );
      expect(mockWidgetUpdate).toHaveBeenCalledWith(
        { knowledgeContextId: 'kc-adopted' },
        expect.objectContaining({ where: { id: WIDGET_ID }, transaction: MOCK_TX })
      );
    });

    it('☢️ THE SHIELD: adoption NEVER writes qdrantCollectionName — the registry moves, the data does not', async () => {
      // The vectors stay in cc-{DEMO_ACCOUNT_ID}-{id}-default. The stored column is the ONLY
      // record of that, and collectionNameForWidget still returns it because the widget is
      // STANDALONE. Rewriting it here would point every read at an empty collection (D-07).
      mockContentSourceFindOne.mockResolvedValue(
        makeMockContentSource({ metadata: { youtubeVideoId: 'abc123', youtubeUrl: YOUTUBE_URL } })
      );

      await adoptDemoContent(WIDGET_ID, NEW_USER_ID);

      expect(mockWidgetUpdate).toHaveBeenCalled();
      for (const call of mockWidgetUpdate.mock.calls) {
        expect(Object.prototype.hasOwnProperty.call(call[0], 'qdrantCollectionName')).toBe(false);
      }
    });

    it('T-24-12: the re-key + FK writes are transactional, and triggerTranscription runs AFTER the commit', async () => {
      mockContentSourceFindOne.mockResolvedValue(
        makeMockContentSource({ metadata: { youtubeVideoId: 'abc123', youtubeUrl: YOUTUBE_URL } })
      );

      const order: string[] = [];
      mockTransaction.mockImplementation(async (cb: any) => {
        const result = await cb(MOCK_TX);
        order.push('tx-committed');
        return result;
      });
      mockTriggerTranscription.mockImplementation(async () => {
        order.push('triggerTranscription');
      });

      await adoptDemoContent(WIDGET_ID, NEW_USER_ID);

      // Holding a Postgres transaction open across an HTTP call is how connection pools die.
      expect(order).toEqual(['tx-committed', 'triggerTranscription']);

      // Both re-keys joined the transaction.
      expect(mockWidgetUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ userId: NEW_USER_ID, isDemo: false, expiresAt: null }),
        expect.objectContaining({ where: { id: WIDGET_ID }, transaction: MOCK_TX })
      );
      expect(mockContentSourceUpdate).toHaveBeenCalledWith(
        { userId: NEW_USER_ID },
        expect.objectContaining({ where: { widgetId: WIDGET_ID }, transaction: MOCK_TX })
      );
    });

    // ---- CR-04 validation tests ----

    it('CR-04: refuses adoption when widget does not exist (no-op, no throw)', async () => {
      mockWidgetFindByPk.mockResolvedValue(null);

      await adoptDemoContent(WIDGET_ID, NEW_USER_ID);

      expect(mockWidgetUpdate).not.toHaveBeenCalled();
      expect(mockTriggerTranscription).not.toHaveBeenCalled();
    });

    it('CR-04: refuses adoption when widget.isDemo is false (non-demo widget)', async () => {
      mockWidgetFindByPk.mockResolvedValue(
        makeMockWidget({ isDemo: false, userId: DEMO_ACCOUNT_ID, expiresAt: new Date(Date.now() + 1000) })
      );

      await adoptDemoContent(WIDGET_ID, NEW_USER_ID);

      expect(mockWidgetUpdate).not.toHaveBeenCalled();
      expect(mockTriggerTranscription).not.toHaveBeenCalled();
    });

    it('CR-04: refuses adoption when widget is not owned by DEMO_ACCOUNT_ID (already adopted or foreign widget)', async () => {
      mockWidgetFindByPk.mockResolvedValue(
        makeMockWidget({ isDemo: true, userId: 'some-other-user', expiresAt: new Date(Date.now() + 1000) })
      );

      await adoptDemoContent(WIDGET_ID, NEW_USER_ID);

      expect(mockWidgetUpdate).not.toHaveBeenCalled();
      expect(mockTriggerTranscription).not.toHaveBeenCalled();
    });

    it('CR-04: refuses adoption when widget.expiresAt is null (permanent seeded sample channel)', async () => {
      mockWidgetFindByPk.mockResolvedValue(
        makeMockWidget({ isDemo: true, userId: DEMO_ACCOUNT_ID, expiresAt: null })
      );

      await adoptDemoContent(WIDGET_ID, NEW_USER_ID);

      expect(mockWidgetUpdate).not.toHaveBeenCalled();
      expect(mockTriggerTranscription).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // cleanupExpiredWidget
  // =========================================================================
  describe('cleanupExpiredWidget', () => {
    it('ignores non-demo widgets (returns early without destroying)', async () => {
      mockWidgetFindByPk.mockResolvedValue(makeMockWidget({ isDemo: false }));

      await cleanupExpiredWidget(WIDGET_ID);

      expect(mockContentSourceDestroy).not.toHaveBeenCalled();
    });

    it('ignores non-existent widgets (returns early)', async () => {
      mockWidgetFindByPk.mockResolvedValue(null);

      await cleanupExpiredWidget(WIDGET_ID);

      expect(mockContentSourceDestroy).not.toHaveBeenCalled();
    });

    it('destroys ContentSource rows for the demo widget', async () => {
      const mockWidget = makeMockWidget({ qdrantCollectionName: null });
      mockWidgetFindByPk.mockResolvedValue(mockWidget);
      mockContentSourceDestroy.mockResolvedValue(1);

      await cleanupExpiredWidget(WIDGET_ID);

      expect(mockContentSourceDestroy).toHaveBeenCalledWith(
        expect.objectContaining({ where: { widgetId: WIDGET_ID } })
      );
    });

    it('calls widget.destroy() to remove the widget row', async () => {
      const mockWidget = makeMockWidget({ qdrantCollectionName: null });
      mockWidgetFindByPk.mockResolvedValue(mockWidget);
      mockContentSourceDestroy.mockResolvedValue(1);

      await cleanupExpiredWidget(WIDGET_ID);

      expect(mockWidget.destroy).toHaveBeenCalledTimes(1);
    });

    it('attempts to delete the Qdrant collection when qdrantCollectionName is set', async () => {
      const collectionName = `cc-${DEMO_ACCOUNT_ID}-${WIDGET_ID}-default`;
      const mockWidget = makeMockWidget({ qdrantCollectionName: collectionName });
      mockWidgetFindByPk.mockResolvedValue(mockWidget);
      mockContentSourceDestroy.mockResolvedValue(1);
      mockFetch.mockResolvedValue({ ok: true });

      await cleanupExpiredWidget(WIDGET_ID);

      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining(collectionName),
        expect.objectContaining({ method: 'DELETE' })
      );
    });
  });
  // =========================================================================
  // seedSampleWidget (the landing page's permanent sample widgets)
  // =========================================================================
  describe('seedSampleWidget', () => {
    const SEED = {
      name: 'CrashCourse',
      title: 'Intro to Psychology',
      channelName: 'CrashCourse',
      videoUrl: 'https://www.youtube.com/watch?v=vo4pMVb0R6M',
    };

    it('creates a permanent demo widget, registers it and queues the video with its content source id', async () => {
      const widget = makeMockWidget({ name: SEED.name, expiresAt: null, qdrantCollectionName: null });
      const source = makeMockContentSource();
      mockWidgetFindOne.mockResolvedValue(null);
      mockWidgetCreate.mockResolvedValue(widget);
      mockContentSourceCreate.mockResolvedValue(source);
      mockTriggerTranscription.mockResolvedValue({ success: true });

      const result = await seedSampleWidget(SEED);

      expect(mockWidgetCreate).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'CrashCourse', userId: DEMO_ACCOUNT_ID, isDemo: true, expiresAt: null, status: 'active' }),
        { transaction: MOCK_TX },
      );
      // The registry row and the collection name are written in the same transaction.
      expect(mockKcBulkCreate).toHaveBeenCalled();
      expect(widget.update).toHaveBeenCalledWith(
        { qdrantCollectionName: `cc-${DEMO_ACCOUNT_ID}-${WIDGET_ID}-default`, knowledgeContextId: 'kc-demo' },
        { transaction: MOCK_TX },
      );
      expect(mockContentSourceCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          widgetId: WIDGET_ID,
          userId: DEMO_ACCOUNT_ID,
          sourceType: 'youtube',
          processingStatus: 'processing',
          metadata: expect.objectContaining({ youtubeVideoId: 'vo4pMVb0R6M', youtubeUrl: SEED.videoUrl }),
        }),
        { transaction: MOCK_TX },
      );
      // Without the correlation the finished transcript cannot be routed to this content source.
      expect(mockTriggerTranscription).toHaveBeenCalledTimes(1);
      expect(mockTriggerTranscription).toHaveBeenCalledWith(SEED.videoUrl, {
        modelType: 'openai',
        correlation: { content_source_id: CONTENT_SOURCE_ID },
      });
      expect(result).toEqual({ widgetId: WIDGET_ID, contentSourceId: CONTENT_SOURCE_ID, created: true, queued: true, status: 'processing' });
    });

    it('looks the widget up as a permanent demo widget of the demo account', async () => {
      mockWidgetFindOne.mockResolvedValue(null);
      mockWidgetCreate.mockResolvedValue(makeMockWidget({ expiresAt: null }));
      mockContentSourceCreate.mockResolvedValue(makeMockContentSource());
      mockTriggerTranscription.mockResolvedValue({ success: true });

      await seedSampleWidget(SEED);

      expect(mockWidgetFindOne).toHaveBeenCalledWith({
        where: { name: 'CrashCourse', userId: DEMO_ACCOUNT_ID, isDemo: true, expiresAt: null },
      });
    });

    it('leaves an existing sample widget alone: nothing created, nothing queued', async () => {
      mockWidgetFindOne.mockResolvedValue(makeMockWidget({ expiresAt: null }));
      mockContentSourceFindOne.mockResolvedValue(makeMockContentSource({ processingStatus: 'completed' }));

      const result = await seedSampleWidget(SEED, { requeue: true });

      expect(mockWidgetCreate).not.toHaveBeenCalled();
      expect(mockContentSourceCreate).not.toHaveBeenCalled();
      expect(mockTriggerTranscription).not.toHaveBeenCalled();
      expect(result).toEqual({ widgetId: WIDGET_ID, contentSourceId: CONTENT_SOURCE_ID, created: false, queued: false, status: 'completed' });
    });

    it('does not requeue a failed video unless asked', async () => {
      mockWidgetFindOne.mockResolvedValue(makeMockWidget({ expiresAt: null }));
      mockContentSourceFindOne.mockResolvedValue(makeMockContentSource({ processingStatus: 'failed' }));

      const result = await seedSampleWidget(SEED);

      expect(mockTriggerTranscription).not.toHaveBeenCalled();
      expect(result.status).toBe('failed');
    });

    it('with requeue, queues a failed video again on the same content source', async () => {
      const source = makeMockContentSource({ processingStatus: 'failed' });
      mockWidgetFindOne.mockResolvedValue(makeMockWidget({ expiresAt: null }));
      mockContentSourceFindOne.mockResolvedValue(source);
      mockTriggerTranscription.mockResolvedValue({ success: true });

      const result = await seedSampleWidget(SEED, { requeue: true });

      expect(mockWidgetCreate).not.toHaveBeenCalled();
      expect(source.update).toHaveBeenCalledWith(expect.objectContaining({ processingStatus: 'processing', processingError: null }));
      expect(mockTriggerTranscription).toHaveBeenCalledWith(SEED.videoUrl, {
        modelType: 'openai',
        correlation: { content_source_id: CONTENT_SOURCE_ID },
      });
      expect(result).toEqual({ widgetId: WIDGET_ID, contentSourceId: CONTENT_SOURCE_ID, created: false, queued: true, status: 'processing' });
    });

    it('marks the content source failed and rethrows when the job cannot be queued', async () => {
      const source = makeMockContentSource();
      mockWidgetFindOne.mockResolvedValue(null);
      mockWidgetCreate.mockResolvedValue(makeMockWidget({ expiresAt: null }));
      mockContentSourceCreate.mockResolvedValue(source);
      mockTriggerTranscription.mockRejectedValue(new Error('pubsub down'));

      await expect(seedSampleWidget(SEED)).rejects.toThrow('pubsub down');

      expect(source.update).toHaveBeenCalledWith(expect.objectContaining({ processingStatus: 'failed' }));
    });

    it('refuses a URL that is not a YouTube video before touching the database', async () => {
      await expect(seedSampleWidget({ ...SEED, videoUrl: 'https://example.com/' })).rejects.toThrow('Not a YouTube video URL');
      expect(mockWidgetFindOne).not.toHaveBeenCalled();
      expect(mockWidgetCreate).not.toHaveBeenCalled();
    });
  });

  describe('findSampleWidget', () => {
    it('returns null when the sample widget is not seeded', async () => {
      mockWidgetFindOne.mockResolvedValue(null);
      expect(await findSampleWidget('CrashCourse')).toBeNull();
    });

    it('returns the widget id with its video status and vector count', async () => {
      mockWidgetFindOne.mockResolvedValue(makeMockWidget({ expiresAt: null }));
      mockContentSourceFindOne.mockResolvedValue(makeMockContentSource({ processingStatus: 'completed', vectorCount: 42 }));
      expect(await findSampleWidget('CrashCourse')).toEqual({ widgetId: WIDGET_ID, status: 'completed', vectorCount: 42 });
    });
  });
});
