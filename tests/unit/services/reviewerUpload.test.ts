import { it, expect, jest, beforeEach } from '@jest/globals';

/**
 * The reviewer's #34 P3 upload repros (docs/review/issue-34-p3/01-reviewer-upload.test.ts.txt), with
 * the R20b edits named in the hand-off: the transaction mock above, repro 1's assertion (rollback, not
 * compensation) and the concurrent repro's second call (refused, R20a). The fixture's other cases
 * are uploadService.billing.test.ts's own and live there.
 *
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

// Issue #43 R1: this suite proves the media charging path kept for #44, so the documents-only gate is opened here only.
jest.mock('../../../src/services/uploads/documentOnly', () => ({ __esModule: true, assertDocumentFormat: () => undefined, assertDocumentFilename: () => undefined, mediaUploadUnavailable: () => new Error('unused') }));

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

it('review: failure to mark processing after debit must not lose the charge',async()=>{
 const row=uploadRow('mp3');row.update.mockRejectedValue(new Error('temporary DB write failure'));
 mockUploadFindByPk.mockResolvedValue(row);
 await expect(uploadService.startProcessing({uploadId:'up-1',quoteId:'qt_A'})).rejects.toThrow();
 expect(mockCharge).toHaveBeenCalledTimes(1);expect(mockPublish).not.toHaveBeenCalled();
 // R20b: the debit and the claim rolled back together: net charge 0, and the row is still eligible.
 expect(ledger).toEqual([]);expect(row.processingStatus).toBe('pending');
 expect(mockRefund).not.toHaveBeenCalled();
});
it('review: concurrent process requests with different quotes charge and publish once',async()=>{
 const row=uploadRow('mp3');mockUploadFindByPk.mockResolvedValue(row);
 let release:(()=>void)|undefined, entered:(()=>void)|undefined;
 const held=new Promise<void>(r=>release=r), charging=new Promise<void>(r=>entered=r);
 mockCharge.mockImplementationOnce(async()=>{entered!();await held;return 'attemptA';}).mockResolvedValue('attemptB');
 const first=uploadService.startProcessing({uploadId:'up-1',quoteId:'qt_A'});
 await charging;
 // R20a: the second request is refused (was a bare await); the money assertions are unchanged.
 await expect(uploadService.startProcessing({uploadId:'up-1',quoteId:'qt_B'})).rejects.toMatchObject({statusCode:409});
 release!();await first;
 expect(mockCharge).toHaveBeenCalledTimes(1);expect(mockPublish).toHaveBeenCalledTimes(1);
});
