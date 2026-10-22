import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * Issue #43 (planner R1): the documents-only gate, REAL here (unmocked). Audio and video have no
 * processor yet (#44), so every media path through the upload service is refused with 415 before
 * any money moves: nothing debited (the ledger, which counts only committed debits, stays empty),
 * nothing published, the row unchanged and its lock released. Documents still process, free.
 * The transaction fake is the reviewer's from reviewerUpload.test.ts (it models rollback).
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

beforeEach(() => {
  jest.clearAllMocks();
  order.length = 0;
  ledger.length = 0;
  rowLocks.clear();
  mockPublish.mockResolvedValue('msg-1');
  mockCharge.mockResolvedValue('upload:up-1:qt_X');
});

describe('the documents-only gate in the upload service (unmocked)', () => {
  it.each(['mp3', 'mp4', 'webm'])('startProcessing a pre-existing %s upload: 415, no debit, nothing published, row unchanged, lock released', async format => {
    const row = uploadRow(format);
    mockUploadFindByPk.mockResolvedValue(row);

    await expect(uploadService.startProcessing({ uploadId: 'up-1', quoteId: 'qt_A', modelType: 'accurate' }))
      .rejects.toMatchObject({ statusCode: 415, message: 'Audio and video upload is coming soon. You can upload PDF, DOCX or TXT files.' });

    expect(mockCharge).not.toHaveBeenCalled();
    expect(ledger).toEqual([]);
    expect(mockPublish).not.toHaveBeenCalled();
    expect(row.processingStatus).toBe('pending');
    expect(rowLocks.size).toBe(0);
    expect(mockRefund).not.toHaveBeenCalled();
  });

  it('validateFile refuses audio and video with the same 415', () => {
    for (const name of ['talk.mp3', 'clip.mov', 'voice.wav']) {
      expect(() => uploadService.validateFile({ originalname: name, mimetype: 'audio/mpeg', size: 10, path: '/unused' } as never))
        .toThrow(expect.objectContaining({ statusCode: 415 }) as never);
    }
  });

  it('handleFileUpload of audio: 415, nothing stored, no row', async () => {
    await expect(uploadService.handleFileUpload({ userId: 'user-1', file: { originalname: 'talk.mp3', mimetype: 'audio/mpeg', size: 10, path: '/unused' } as never }))
      .rejects.toMatchObject({ statusCode: 415 });
    expect(mockUploadCreate).not.toHaveBeenCalled();
    expect(mockProbe).not.toHaveBeenCalled();
  });

  it('a document still processes: free (no debit), published once', async () => {
    const row = uploadRow('pdf');
    mockUploadFindByPk.mockResolvedValue(row);
    await uploadService.startProcessing({ uploadId: 'up-1' });
    expect(mockCharge).not.toHaveBeenCalled();
    expect(mockPublish).toHaveBeenCalledTimes(1);
    expect(row.processingStatus).toBe('processing');
  });

  it('another account\'s upload is a 404 when the caller is named (defence in depth)', async () => {
    const row = uploadRow('pdf');
    mockUploadFindByPk.mockResolvedValue(row);
    await expect(uploadService.startProcessing({ uploadId: 'up-1', userId: 'someone-else' })).rejects.toMatchObject({ statusCode: 404 });
    expect(mockPublish).not.toHaveBeenCalled();
    expect(row.processingStatus).toBe('pending');
  });
});
