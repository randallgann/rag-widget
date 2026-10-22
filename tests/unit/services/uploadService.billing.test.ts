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
  default: { create: (...a: unknown[]) => mockUploadCreate(...a), findByPk: (...a: unknown[]) => mockUploadFindByPk(...a) },
}));
jest.mock('../../../src/db/models/Folder', () => ({ __esModule: true, default: {} }));

const mockProbe = jest.fn<AsyncFn>();
jest.mock('../../../src/services/uploads/mediaDurationProbe', () => ({ __esModule: true, probeMediaDuration: (...a: unknown[]) => mockProbe(...a) }));
const mockCharge = jest.fn<AsyncFn>();
const mockRefund = jest.fn<AsyncFn>();
jest.mock('../../../src/services/uploads/uploadBilling', () => ({
  __esModule: true,
  isDocumentUpload: (u: { format: string }) => ['pdf', 'docx', 'txt'].includes(u.format),
  chargeUploadAttempt: (...a: unknown[]) => { order.push('charge'); return mockCharge(...a); },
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

    expect(mockCharge).toHaveBeenCalledWith('user-1', expect.objectContaining({ id: 'up-1' }), 'accurate', 'qt_X');
    expect(order).toEqual(['charge', 'update:processing', 'publish']);
  });

  it('a refused charge (stale quote, short balance, unreadable) publishes nothing', async () => {
    mockUploadFindByPk.mockResolvedValue(uploadRow('mp3'));
    mockCharge.mockRejectedValue(new Error('quote conflict'));

    await expect(uploadService.startProcessing({ uploadId: 'up-1', quoteId: 'qt_X' })).rejects.toThrow('quote conflict');
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('a publish failure refunds the attempt it charged', async () => {
    mockUploadFindByPk.mockResolvedValue(uploadRow('mp3'));
    mockPublish.mockRejectedValue(new Error('pubsub down'));

    await expect(uploadService.startProcessing({ uploadId: 'up-1', quoteId: 'qt_X' })).rejects.toMatchObject({ statusCode: 500 });
    expect(mockRefund).toHaveBeenCalledWith('up-1', 'could not be published for processing');
  });

  it('a document is processed free: no charge, no refund', async () => {
    mockUploadFindByPk.mockResolvedValue(uploadRow('docx'));
    await uploadService.startProcessing({ uploadId: 'up-1' });
    expect(mockCharge).not.toHaveBeenCalled();
    expect(mockPublish).toHaveBeenCalled();
  });
});
