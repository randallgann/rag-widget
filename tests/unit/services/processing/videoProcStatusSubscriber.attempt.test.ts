import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { Op } from 'sequelize';

/**
 * Issue #34 R22 on the transcriptor's upload and widget-content status paths: which paid attempt a
 * failure belongs to. A retryable failure (final: false) is not an outcome; a final failure ends only
 * an in-flight row (guarded write), never a completed one; a failure older than the attempt in flight
 * is stale and changes nothing; a failure without a timestamp fails the row but refunds nothing
 * (refund_unattributed); otherwise exactly the current attempt is refunded, once.
 */

type AsyncFn = (...a: unknown[]) => Promise<unknown>;

jest.mock('@google-cloud/pubsub', () => ({ PubSub: jest.fn(() => ({ subscription: () => ({}) })) }));
jest.mock('../../../../src/config/environment', () => ({ config: { gcp: { projectId: 'synthetic', pubsub: { videoProcessingStatusSubscription: 'synthetic' } } } }));
const mockLogger = { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() };
jest.mock('../../../../src/config/logger', () => ({ logger: mockLogger }));
jest.mock('../../../../src/db/models/Video', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/db/models/Channel', () => ({ __esModule: true, default: {} }));

interface Row { id: string; userId: string; widgetId?: string; processingStatus: string; processingStartedAt: Date | null; metadata?: Record<string, unknown>; update: jest.Mock }
const rows = new Map<string, Row>();
// A static update honouring its WHERE at write time, as Postgres does (the guard under test).
const staticUpdate = (patch: Record<string, unknown>, opts: { where: { id: string; processingStatus?: { [Op.in]: string[] } } }) => {
  const row = rows.get(opts.where.id);
  const allowed = opts.where.processingStatus?.[Op.in];
  if (!row || (allowed && !allowed.includes(row.processingStatus))) return Promise.resolve([0]);
  // ...and the attempt it was read for (processing_started_at unchanged), when the write pins one.
  const expected = (opts.where as { processingStartedAt?: Date }).processingStartedAt;
  if (expected && new Date(row.processingStartedAt!).getTime() !== new Date(expected).getTime()) return Promise.resolve([0]);
  Object.assign(row, patch);
  return Promise.resolve([1]);
};
jest.mock('../../../../src/db/models/Upload', () => ({
  __esModule: true,
  default: { findByPk: (id: string) => Promise.resolve(rows.get(id) ?? null), update: (p: never, o: never) => staticUpdate(p, o) },
}));
jest.mock('../../../../src/db/models/ContentSource', () => ({
  __esModule: true,
  default: {
    findByPk: (id: string) => Promise.resolve(rows.get(id) ?? null),
    findAll: () => Promise.resolve([...rows.values()].filter(r => r.metadata?.youtubeVideoId)),
    update: (p: never, o: never) => staticUpdate(p, o),
  },
}));
const mockRefundUpload = jest.fn<AsyncFn>();
const mockRefundContent = jest.fn<AsyncFn>();
jest.mock('../../../../src/services/uploads/uploadBilling', () => ({ refundUploadAttempt: (...a: unknown[]) => mockRefundUpload(...a) }));
jest.mock('../../../../src/services/content/contentBilling', () => ({ refundContentAttempt: (...a: unknown[]) => mockRefundContent(...a) }));

import { VideoProcStatusSubscriber } from '../../../../src/services/processing/videoProcStatusSubscriber';

const STARTED = new Date('2026-10-22T15:00:00Z');
const AFTER = '2026-10-22T15:05:00Z';
const BEFORE = '2026-10-22T14:55:00Z';
const KEY = 'content:c-1:qt_B';

function seed(id: string, processingStatus: string, extra: Partial<Row> = {}): Row {
  const row: Row = {
    id, userId: 'owner', widgetId: 'w-1', processingStatus, processingStartedAt: STARTED, metadata: { currentAttemptKey: KEY },
    update: jest.fn(async (p: unknown) => Object.assign(row, p)),
    ...extra,
  };
  rows.set(id, row);
  return row;
}

const subscriber = new VideoProcStatusSubscriber() as unknown as {
  handleUploadStatus(d: unknown): Promise<void>;
  handleWidgetContentStatus(d: unknown): Promise<void>;
};
const uploadFailure = (extra: Record<string, unknown> = {}) =>
  subscriber.handleUploadStatus({ type: 'document', upload_id: 'up-1', stage: 'failed', details: 'worker failed', timestamp: AFTER, ...extra });
const contentFailure = (extra: Record<string, unknown> = {}) =>
  subscriber.handleWidgetContentStatus({ type: 'widget_content', content_source_id: 'c-1', widget_id: 'w-1', status: 'failed', error: 'worker failed', timestamp: AFTER, ...extra });

beforeEach(() => {
  jest.clearAllMocks();
  rows.clear();
  mockRefundUpload.mockResolvedValue(true);
  mockRefundContent.mockResolvedValue(true);
});

type Case = [string, string, (extra?: Record<string, unknown>) => Promise<void>, jest.Mock<AsyncFn>];
const cases: Case[] = [
  ['upload', 'up-1', uploadFailure, mockRefundUpload],
  ['widget content', 'c-1', contentFailure, mockRefundContent],
];
describe.each(cases)('%s', (_kind, id, fail, refund) => {
  it('a final failure of the attempt in flight fails it and refunds that attempt once; a repeat is a no-op', async () => {
    seed(id, 'processing');
    await fail();
    await fail();
    expect(rows.get(id)?.processingStatus).toBe('failed');
    expect(refund).toHaveBeenCalledTimes(1);
  });

  it('an interim failure (final: false) is still processing, at stage retrying, with no refund', async () => {
    seed(id, 'processing');
    await fail({ final: false });
    expect(rows.get(id)).toMatchObject({ processingStatus: 'processing', processingStage: 'retrying' });
    expect(refund).not.toHaveBeenCalled();
  });

  it('a completed row is never failed', async () => {
    seed(id, 'completed');
    await fail();
    expect(rows.get(id)?.processingStatus).toBe('completed');
    expect(refund).not.toHaveBeenCalled();
  });

  it('a failure older than the attempt in flight (an earlier attempt) is ignored', async () => {
    seed(id, 'processing');
    await fail({ timestamp: BEFORE });
    expect(rows.get(id)?.processingStatus).toBe('processing');
    expect(refund).not.toHaveBeenCalled();
  });

  it('a failure without a timestamp fails the row, refunds nothing and warns refund_unattributed', async () => {
    seed(id, 'processing');
    await fail({ timestamp: undefined });
    expect(rows.get(id)?.processingStatus).toBe('failed');
    expect(refund).not.toHaveBeenCalled();
    expect(mockLogger.warn).toHaveBeenCalledWith('refund_unattributed', expect.objectContaining({ resourceId: id, rowStartedAt: STARTED }));
  });

  it('the guarded write loses to an outcome committed after the read: no refund', async () => {
    const row = seed(id, 'processing');
    const realFind = rows.get.bind(rows);
    jest.spyOn(rows, 'get').mockImplementationOnce(key => {
      const found = realFind(key);
      const snapshot = found ? { ...found } : undefined;
      row.processingStatus = 'completed'; // the import commits between our read and our write
      return snapshot as Row | undefined;
    });
    await fail();
    expect(row.processingStatus).toBe('completed');
    expect(refund).not.toHaveBeenCalled();
  });
});

it('widget content refunds exactly the attempt named by metadata.currentAttemptKey', async () => {
  seed('c-1', 'processing');
  await contentFailure();
  expect(mockRefundContent).toHaveBeenCalledWith('c-1', 'worker failed', KEY);
});

describe('pinned to the attempt read (re-review MF1/MF2)', () => {
  const claimBInBetween = (row: Row) => {
    const get = rows.get.bind(rows);
    jest.spyOn(rows, 'get').mockImplementationOnce(key => {
      const read = get(key);
      const snapshot = read ? { ...read, metadata: { ...read.metadata } } : undefined;
      row.processingStartedAt = new Date('2026-10-22T15:10:00Z'); // attempt B claimed after our read
      row.processingStatus = 'processing';
      row.metadata = { currentAttemptKey: 'content:c-1:qt_NEW' };
      return snapshot as Row | undefined;
    });
  };

  it.each(cases)('%s: a failure read for attempt A never ends attempt B claimed in between', async (_kind, id, fail, refund) => {
    const row = seed(id, 'processing');
    claimBInBetween(row);
    await fail();
    expect(row.processingStatus).toBe('processing');
    expect(refund).not.toHaveBeenCalled();
  });

  it.each(cases)('%s: a progress or retry report never reopens a completed row', async (_kind, id, fail, refund) => {
    seed(id, 'completed');
    await fail({ final: false });
    expect(rows.get(id)?.processingStatus).toBe('completed');
    if (id === 'up-1') {
      await subscriber.handleUploadStatus({ type: 'document', upload_id: id, stage: 'chunking', progress: 40, timestamp: AFTER });
    } else {
      await subscriber.handleWidgetContentStatus({ type: 'widget_content', content_source_id: id, widget_id: 'w-1', status: 'processing', progress: 40, timestamp: AFTER });
    }
    expect(rows.get(id)?.processingStatus).toBe('completed');
    expect(refund).not.toHaveBeenCalled();
  });

  it('an upload refund names the attempt start read with the failure (a later retry cannot redirect it)', async () => {
    seed('up-1', 'processing');
    await uploadFailure();
    expect(mockRefundUpload).toHaveBeenCalledWith('up-1', 'worker failed', null, STARTED);
  });
});

describe('YouTube widget content through the transcriptor (video_id = the YouTube id)', () => {
  const YT = 'ytVideo0001';
  const ytStatus = (extra: Record<string, unknown>) =>
    (subscriber as unknown as { handleMessage(m: unknown): Promise<void> }).handleMessage({
      data: Buffer.from(JSON.stringify({ video_id: YT, progress_percent: 40, timestamp: AFTER, ...extra })),
      ack: jest.fn(),
    });
  const seedYt = (processingStatus: string) => seed('c-1', processingStatus, { metadata: { youtubeVideoId: YT, currentAttemptKey: KEY } });

  it('an interim failure (final: false) is still processing, at stage retrying, with no refund', async () => {
    seedYt('processing');
    await ytStatus({ status: 'failed', error: 'yt-dlp 403', final: false });
    expect(rows.get('c-1')).toMatchObject({ processingStatus: 'processing', processingStage: 'retrying' });
    expect(mockRefundContent).not.toHaveBeenCalled();
  });

  it('a final failure fails the attempt and refunds exactly it, by its key', async () => {
    seedYt('processing');
    await ytStatus({ status: 'failed', error: 'yt-dlp 403', final: true });
    expect(rows.get('c-1')?.processingStatus).toBe('failed');
    expect(mockRefundContent).toHaveBeenCalledTimes(1);
    expect(mockRefundContent).toHaveBeenCalledWith('c-1', 'yt-dlp 403', KEY);
  });

  it('a completed source is never reopened or failed', async () => {
    seedYt('completed');
    await ytStatus({ status: 'processing' });
    await ytStatus({ status: 'failed', error: 'late', final: true });
    expect(rows.get('c-1')?.processingStatus).toBe('completed');
    expect(mockRefundContent).not.toHaveBeenCalled();
  });

  it('a failure older than the attempt in flight is ignored', async () => {
    seedYt('processing');
    await ytStatus({ status: 'failed', error: 'old', final: true, timestamp: BEFORE });
    expect(rows.get('c-1')?.processingStatus).toBe('processing');
    expect(mockRefundContent).not.toHaveBeenCalled();
  });
});

// OBSERVABILITY R5: one structured warn line per final failure, none for anything else
describe('failure log lines (upload_failed, content_failed)', () => {
  const warned = (event: string) => mockLogger.warn.mock.calls.filter(([name]) => name === event).map(([, fields]) => fields);

  it('a final upload failure logs upload_failed with the upload id and the error', async () => {
    seed('up-1', 'processing');
    await uploadFailure({ details: 'pdf-parse: bad xref\nstack line' });
    expect(warned('upload_failed')).toEqual([{ event: 'upload_failed', uploadId: 'up-1', error: 'pdf-parse: bad xref' }]);
  });

  it('a final widget content failure logs content_failed with the source, the widget and the error', async () => {
    seed('c-1', 'processing');
    await contentFailure();
    expect(warned('content_failed')).toEqual([{ event: 'content_failed', contentSourceId: 'c-1', widgetId: 'w-1', error: 'worker failed' }]);
  });

  it('YouTube widget content failed through the transcriptor logs content_failed with the message video id', async () => {
    seed('c-1', 'processing', { metadata: { youtubeVideoId: 'ytVideo0001', currentAttemptKey: KEY } });
    await (subscriber as unknown as { handleMessage(m: unknown): Promise<void> }).handleMessage({
      data: Buffer.from(JSON.stringify({ video_id: 'ytVideo0001', status: 'failed', error: 'yt-dlp 403', final: true, timestamp: AFTER })),
      ack: jest.fn(),
    });
    expect(warned('content_failed')).toEqual([
      { event: 'content_failed', contentSourceId: 'c-1', widgetId: 'w-1', videoId: 'ytVideo0001', error: 'yt-dlp 403' }]);
  });

  it.each([
    ['an interim failure', { final: false }, 'processing'],
    ['a failure of an earlier attempt', { timestamp: BEFORE }, 'processing'],
    ['a failure on a completed row', {}, 'completed'],
  ])('%s logs no failure line', async (_name, extra, status) => {
    seed('up-1', status);
    seed('c-1', status);
    await uploadFailure(extra);
    await contentFailure(extra);
    expect(warned('upload_failed')).toEqual([]);
    expect(warned('content_failed')).toEqual([]);
  });

  it('a completed upload or content logs no failure line', async () => {
    seed('up-1', 'processing');
    seed('c-1', 'processing');
    await subscriber.handleUploadStatus({ type: 'document', upload_id: 'up-1', stage: 'completed', timestamp: AFTER });
    await subscriber.handleWidgetContentStatus({ type: 'widget_content', content_source_id: 'c-1', widget_id: 'w-1', status: 'completed', timestamp: AFTER });
    expect(warned('upload_failed')).toEqual([]);
    expect(warned('content_failed')).toEqual([]);
  });
});
