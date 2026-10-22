import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * Issue #34 P3-R6 in the upload service: the length of a media upload is probed at upload time
 * (unreadable keeps NULL and logs upload_duration_unreadable with id, mime, size and reason; never
 * the file name), and processing charges a media upload BEFORE publishing (a publish failure
 * refunds that attempt). Documents are never probed or charged.
 */

type AsyncFn = (...a: unknown[]) => Promise<unknown>;
const order: string[] = [];

const mockPublish = jest.fn<AsyncFn>();
jest.mock('@google-cloud/pubsub', () => ({
  PubSub: jest.fn().mockImplementation(() => ({ topic: () => ({ publishMessage: (...a: unknown[]) => { order.push('publish'); return mockPublish(...a); } }) })),
}));
jest.mock('@google-cloud/storage', () => ({
  Storage: jest.fn().mockImplementation(() => ({ bucket: () => ({ file: () => ({ save: () => Promise.resolve() }) }) })),
}));
const mockLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.mock('../../../src/config/logger', () => ({ __esModule: true, logger: mockLogger }));

const mockUploadCreate = jest.fn<AsyncFn>();
const mockUploadFindByPk = jest.fn<AsyncFn>();
jest.mock('../../../src/db/models/Upload', () => ({
  __esModule: true,
  default: {
    create: (...a: unknown[]) => mockUploadCreate(...a),
    // With { transaction, lock } it waits for the row's lock, then snapshots the row for rollback.
    findByPk: async (...a: unknown[]) => {
      const opts = a[1] as { transaction?: FakeTx; lock?: unknown; skipLocked?: boolean } | undefined;
      const tx = opts?.transaction;
      if (tx && opts?.lock) {
        const id = String(a[0]);
        if (rowLocks.has(id) && opts.skipLocked) return null;
        while (rowLocks.has(id)) await rowLocks.get(id);
        let free: () => void = () => undefined;
        rowLocks.set(id, new Promise<void>(r => { free = r; }));
        tx.release = () => { rowLocks.delete(id); free(); };
      }
      const row = await mockUploadFindByPk(...a) as Record<string, unknown> | null;
      if (tx && row) tx.snapshots.set(row, { processingStatus: row.processingStatus, processingStartedAt: row.processingStartedAt });
      return row;
    },
  },
}));
jest.mock('../../../src/db/models/Folder', () => ({ __esModule: true, default: {} }));

const mockProbe = jest.fn<AsyncFn>();
jest.mock('../../../src/services/uploads/mediaDurationProbe', () => ({ __esModule: true, probeMediaDuration: (...a: unknown[]) => mockProbe(...a) }));
const mockCharge = jest.fn<AsyncFn>();
const mockRefund = jest.fn<AsyncFn>();

// R20b edit (named in the hand-off): the real path's transaction. It MODELS rollback: a debit made
// inside a transaction counts in `ledger` only when that transaction commits, and a rolled-back
// transaction restores every row it locked. Rows are locked per id: a second transaction waits, or
// with skipLocked (Postgres SKIP LOCKED) does not see the row.
interface FakeTx { LOCK: { UPDATE: 'UPDATE' }; debits: unknown[]; snapshots: Map<object, Record<string, unknown>>; release: () => void; commit: () => Promise<void>; rollback: () => Promise<void> }
const ledger: unknown[] = [];
const rowLocks = new Map<string, Promise<void>>();
jest.mock('../../../src/config/db', () => ({
  __esModule: true,
  default: {
    transaction: async () => {
      const tx: FakeTx = {
        LOCK: { UPDATE: 'UPDATE' }, debits: [], snapshots: new Map(), release: () => undefined,
        commit: async () => { ledger.push(...tx.debits); tx.release(); },
        rollback: async () => { tx.snapshots.forEach((snap, row) => Object.assign(row, snap)); tx.release(); },
      };
      return tx;
    },
  },
}));
jest.mock('../../../src/services/uploads/uploadBilling', () => ({
  __esModule: true,
  isDocumentUpload: (u: { format: string }) => ['pdf', 'docx', 'txt'].includes(u.format),
  chargeUploadAttempt: async (...a: unknown[]) => {
    order.push('charge');
    const key = await mockCharge(...a);
    (a[4] as FakeTx | undefined)?.debits.push(key);
    return key;
  },
  refundUploadAttempt: (...a: unknown[]) => mockRefund(...a),
}));

import { uploadService } from '../../../src/services/uploadService';

function uploadRow(format: string) {
  const row = {
    id: 'up-1', userId: 'user-1', format, filePath: 'gs://b/p', language: null, processingStatus: 'pending',
    update: jest.fn((patch: unknown) => { order.push(`update:${(patch as { processingStatus?: string }).processingStatus ?? 'duration'}`); Object.assign(row, patch); return Promise.resolve(row); }),
  };
  return row;
}

const file = (name: string, mimetype: string) => ({ originalname: name, mimetype, size: 2048, buffer: Buffer.from('bytes') }) as never;

beforeEach(() => {
  jest.clearAllMocks();
  order.length = 0;
  ledger.length = 0;
  rowLocks.clear();
  mockPublish.mockResolvedValue('msg-1');
  mockCharge.mockResolvedValue('upload:up-1:qt_X');
});

describe('probing at upload', () => {
  it('stores a readable length (whole seconds, rounded up)', async () => {
    const row = uploadRow('mp3');
    mockUploadCreate.mockResolvedValue(row);
    mockProbe.mockResolvedValue({ ok: true, durationSeconds: 125.2 });

    await uploadService.handleFileUpload({ userId: 'user-1', file: file('talk.mp3', 'audio/mpeg') });

    expect(mockProbe).toHaveBeenCalledWith(Buffer.from('bytes'), 'talk.mp3');
    expect(row.update).toHaveBeenCalledWith({ durationSeconds: 126 });
  });

  it.each(['no_duration', 'parse_error', 'timeout', 'worker_crash'])(
    'unreadable (%s) keeps NULL and logs upload_duration_unreadable without the file name',
    async reason => {
      const row = uploadRow('webm');
      mockUploadCreate.mockResolvedValue(row);
      mockProbe.mockResolvedValue({ ok: false, reason });

      await uploadService.handleFileUpload({ userId: 'user-1', file: file('secret-name.webm', 'video/webm') });

      expect(row.update).not.toHaveBeenCalled();
      expect(mockLogger.warn).toHaveBeenCalledWith('upload_duration_unreadable', {
        event: 'upload_duration_unreadable', uploadId: 'up-1', mimeType: 'video/webm', byteSize: 2048, reason,
      });
      expect(JSON.stringify(mockLogger.warn.mock.calls)).not.toContain('secret-name');
    }
  );

  it('a document is never probed', async () => {
    mockUploadCreate.mockResolvedValue(uploadRow('pdf'));
    await uploadService.handleFileUpload({ userId: 'user-1', file: file('doc.pdf', 'application/pdf') });
    expect(mockProbe).not.toHaveBeenCalled();
  });
});

describe('startProcessing', () => {
  it('charges a media upload before marking it processing and publishing', async () => {
    mockUploadFindByPk.mockResolvedValue(uploadRow('mp3'));

    await uploadService.startProcessing({ uploadId: 'up-1', quoteId: 'qt_X', modelType: 'accurate' });

    // R20b: the debit and the claim share one transaction, which is committed before the publish.
    expect(mockCharge).toHaveBeenCalledWith('user-1', expect.objectContaining({ id: 'up-1' }), 'accurate', 'qt_X', expect.objectContaining({ LOCK: expect.anything() }));
    expect(order).toEqual(['charge', 'update:processing', 'publish']);
    expect(ledger).toEqual(['upload:up-1:qt_X']);
  });

  it('a refused charge (stale quote, short balance, unreadable) publishes nothing', async () => {
    mockUploadFindByPk.mockResolvedValue(uploadRow('mp3'));
    mockCharge.mockRejectedValue(new Error('quote conflict'));

    await expect(uploadService.startProcessing({ uploadId: 'up-1', quoteId: 'qt_X' })).rejects.toThrow('quote conflict');
    expect(mockPublish).not.toHaveBeenCalled();
    expect(ledger).toEqual([]);
  });

  it('a publish failure refunds exactly the attempt it charged (R21) and leaves the upload retryable', async () => {
    const row = uploadRow('mp3');
    mockUploadFindByPk.mockResolvedValue(row);
    mockPublish.mockRejectedValue(new Error('pubsub down'));

    await expect(uploadService.startProcessing({ uploadId: 'up-1', quoteId: 'qt_X' })).rejects.toMatchObject({ statusCode: 500 });
    expect(mockRefund).toHaveBeenCalledTimes(1);
    expect(mockRefund).toHaveBeenCalledWith('up-1', 'could not be published for processing', 'upload:up-1:qt_X');
    expect(row.processingStatus).toBe('failed');
  });

  it('R20: an upload already processing is refused with 409 before any debit', async () => {
    const row = uploadRow('mp3');
    row.processingStatus = 'processing';
    mockUploadFindByPk.mockResolvedValue(row);

    await expect(uploadService.startProcessing({ uploadId: 'up-1', quoteId: 'qt_X' })).rejects.toMatchObject({ statusCode: 409 });
    expect(mockCharge).not.toHaveBeenCalled();
    expect(mockPublish).not.toHaveBeenCalled();
    expect(ledger).toEqual([]);
  });

  it('a missing upload is a 404', async () => {
    mockUploadFindByPk.mockResolvedValue(null);
    await expect(uploadService.startProcessing({ uploadId: 'up-1', quoteId: 'qt_X' })).rejects.toMatchObject({ statusCode: 404 });
    expect(mockCharge).not.toHaveBeenCalled();
  });

  it('the attempt start is stamped under the lock, before the debit (the refund finds its debit by it)', async () => {
    const row = uploadRow('mp3') as ReturnType<typeof uploadRow> & { processingStartedAt?: Date };
    mockUploadFindByPk.mockResolvedValue(row);
    let debitAt = 0;
    mockCharge.mockImplementation(async () => { debitAt = Date.now(); return 'upload:up-1:qt_X'; });

    await uploadService.startProcessing({ uploadId: 'up-1', quoteId: 'qt_X' });
    expect(row.processingStartedAt).toBeInstanceOf(Date);
    expect(row.processingStartedAt!.getTime()).toBeLessThanOrEqual(debitAt);
  });

  it('a document is processed free: no charge, no refund', async () => {
    mockUploadFindByPk.mockResolvedValue(uploadRow('docx'));
    await uploadService.startProcessing({ uploadId: 'up-1' });
    expect(mockCharge).not.toHaveBeenCalled();
    expect(mockPublish).toHaveBeenCalled();
  });
});
