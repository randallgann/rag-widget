import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * Issue #34 R22 (re-review MF1/MF2) in the memory import's upload and widget-content status writes:
 * every write is pinned to the attempt it read (status and processing_started_at), so a write read
 * for attempt A never lands on an attempt B claimed in between, a progress write never reopens a
 * finished row, and a failure refunds exactly the attempt it was read for.
 */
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
    where: jest.fn((left: unknown, right: unknown) => ({ __seqWhere: true, left, right })),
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

const mockRefundUpload = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockRefundContent = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/services/uploads/uploadBilling', () => ({ refundUploadAttempt: (...a: unknown[]) => mockRefundUpload(...a) }));
jest.mock('../../../../src/services/content/contentBilling', () => ({ refundContentAttempt: (...a: unknown[]) => mockRefundContent(...a) }));

import { TranscriptMemoryService } from '../../../../src/services/transcription/transcriptMemoryService';
import ContentSource from '../../../../src/db/models/ContentSource';
import { logger } from '../../../../src/config/logger';

type MockFn = jest.Mock<(...a: unknown[]) => Promise<unknown>>;
type Status = 'processing' | 'completed' | 'failed';
interface Internals {
  updateUploadStatus(id: string, status: Status, progress: number, stage?: string, error?: string, ts?: string): Promise<void>;
  updateContentSourceStatus(id: string, status: Status, progress: number, stage?: string, error?: string, ts?: string): Promise<void>;
}

const STARTED = new Date('2026-10-22T15:00:00Z');
const AFTER = '2026-10-22T15:05:00Z';
const BEFORE = '2026-10-22T14:55:00Z';
const KEY = 'content:cs-1:qt_A';
const inFlight = (id: string) => ({ where: { id, processingStatus: { [Op.in]: ['pending', 'processing'] }, processingStartedAt: STARTED } });
const completable = (id: string) => ({ where: { id, processingStatus: { [Op.in]: ['pending', 'processing', 'failed'] }, processingStartedAt: STARTED } });

let service: Internals;
let Upload: { findByPk: MockFn; update: MockFn };

beforeEach(async () => {
  jest.clearAllMocks();
  service = new TranscriptMemoryService() as unknown as Internals;
  Upload = (await import('../../../../src/db/models/Upload')).default as unknown as { findByPk: MockFn; update: MockFn };
  Upload.findByPk.mockImplementation(() => Promise.resolve({ id: 'up-1', userId: 'user-A', processingStatus: 'processing', processingStartedAt: STARTED }));
  Upload.update.mockImplementation(() => Promise.resolve([1]));
  (ContentSource.findByPk as unknown as MockFn).mockImplementation(() => Promise.resolve({
    id: 'cs-1', widgetId: 'w-1', userId: 'user-A', processingStatus: 'processing', processingStartedAt: STARTED, metadata: { currentAttemptKey: KEY },
  }));
  (ContentSource.update as unknown as MockFn).mockImplementation(() => Promise.resolve([1]));
  mockRefundUpload.mockResolvedValue(true);
  mockRefundContent.mockResolvedValue(true);
});

describe('uploads', () => {
  it('a failure is pinned to the attempt read and refunds that attempt by its start', async () => {
    await service.updateUploadStatus('up-1', 'failed', 90, 'memory_import', 'boom', AFTER);
    expect(Upload.update).toHaveBeenCalledWith(expect.objectContaining({ processingStatus: 'failed' }), inFlight('up-1'));
    expect(mockRefundUpload).toHaveBeenCalledWith('up-1', 'boom', null, STARTED);
  });

  it('a pinned write that matched nothing (another attempt, or a finished row) refunds nothing', async () => {
    Upload.update.mockImplementation(() => Promise.resolve([0]));
    await service.updateUploadStatus('up-1', 'failed', 90, 'memory_import', 'boom', AFTER);
    expect(mockRefundUpload).not.toHaveBeenCalled();
  });

  it('a progress write is in-flight only (never reopens a finished row); a completion may land on a failed row of the same attempt', async () => {
    await service.updateUploadStatus('up-1', 'processing', 90, 'memory_import');
    expect(Upload.update).toHaveBeenLastCalledWith(expect.objectContaining({ processingStatus: 'processing' }), inFlight('up-1'));
    await service.updateUploadStatus('up-1', 'completed', 100, 'completed');
    expect(Upload.update).toHaveBeenLastCalledWith(expect.objectContaining({ processingStatus: 'completed' }), completable('up-1'));
  });

  it('a failure older than the attempt read writes nothing', async () => {
    await service.updateUploadStatus('up-1', 'failed', 90, 'memory_import', 'old', BEFORE);
    expect(Upload.update).not.toHaveBeenCalled();
    expect(mockRefundUpload).not.toHaveBeenCalled();
  });

  it('a failure without a timestamp fails the attempt but refunds nothing, and warns', async () => {
    await service.updateUploadStatus('up-1', 'failed', 90, 'memory_import', 'no stamp');
    expect(Upload.update).toHaveBeenCalled();
    expect(mockRefundUpload).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith('refund_unattributed', expect.objectContaining({ kind: 'upload', resourceId: 'up-1', rowStartedAt: STARTED }));
  });
});

describe('widget content', () => {
  it('a failure is pinned to the attempt read and refunds it by the key read with it', async () => {
    await service.updateContentSourceStatus('cs-1', 'failed', 90, 'memory_import', 'boom', AFTER);
    expect(ContentSource.update).toHaveBeenCalledWith(expect.objectContaining({ processingStatus: 'failed' }), inFlight('cs-1'));
    expect(mockRefundContent).toHaveBeenCalledWith('cs-1', 'boom', KEY);
  });

  it('a pinned write that matched nothing refunds nothing', async () => {
    (ContentSource.update as unknown as MockFn).mockImplementation(() => Promise.resolve([0]));
    await service.updateContentSourceStatus('cs-1', 'failed', 90, 'memory_import', 'boom', AFTER);
    expect(mockRefundContent).not.toHaveBeenCalled();
  });

  it('a progress write is in-flight only', async () => {
    await service.updateContentSourceStatus('cs-1', 'processing', 90, 'memory_import');
    expect(ContentSource.update).toHaveBeenCalledWith(expect.objectContaining({ processingStatus: 'processing' }), inFlight('cs-1'));
  });

  it('a failure older than the attempt read writes nothing', async () => {
    await service.updateContentSourceStatus('cs-1', 'failed', 90, 'memory_import', 'old', BEFORE);
    expect(ContentSource.update).not.toHaveBeenCalled();
    expect(mockRefundContent).not.toHaveBeenCalled();
  });
});
