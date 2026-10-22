import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { NextFunction, Request, Response } from 'express';

/**
 * Issue #43 (planner R1): the documents-only gate, REAL here (unmocked), at the upload endpoints.
 * Quoting or processing a pre-existing audio/video upload answers 415 before the service is asked
 * for anything: no quote, no lock, no debit. A document goes through as before (with the caller's
 * id passed down for the service's own ownership check).
 */

type AsyncFn = (...a: unknown[]) => Promise<unknown>;

jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
const mockGetUploadById = jest.fn<AsyncFn>();
const mockStartProcessing = jest.fn<AsyncFn>();
jest.mock('../../../../src/services/uploadService', () => ({
  __esModule: true,
  uploadService: {
    getUploadById: (...a: unknown[]) => mockGetUploadById(...a),
    startProcessing: (...a: unknown[]) => mockStartProcessing(...a),
  },
}));
jest.mock('../../../../src/services/userService', () => ({
  __esModule: true,
  userService: { getUserByAuth0Id: () => Promise.resolve({ id: 'user-1' }) },
}));
jest.mock('../../../../src/services/billing/walletDisplay', () => ({ __esModule: true, insufficientBalanceBody: jest.fn() }));
const mockQuoteUpload = jest.fn<AsyncFn>();
jest.mock('../../../../src/services/uploads/uploadBilling', () => ({
  __esModule: true,
  quoteUpload: (...a: unknown[]) => mockQuoteUpload(...a),
  UploadDurationUnreadable: class extends Error {},
  UploadInsufficientBalance: class extends Error {},
  UploadQuoteConflict: class extends Error {},
}));

import { quoteProcessing, startProcessing } from '../../../../src/api/controllers/uploadController';

async function call(handler: typeof quoteProcessing) {
  const req = { user: { userId: 'auth0|u' }, params: { id: 'up-1' }, body: { quote_id: 'qt_X', modelType: 'accurate' } } as unknown as Request;
  const json = jest.fn();
  const res = { status: jest.fn(() => ({ json })) } as unknown as Response;
  const next = jest.fn() as unknown as NextFunction & jest.Mock;
  await handler(req, res, next);
  return { res, next };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockQuoteUpload.mockResolvedValue({ free: true, price_usd_micros: 0 });
  mockStartProcessing.mockResolvedValue({ id: 'up-1' });
});

describe.each([
  ['quote', quoteProcessing],
  ['process', startProcessing],
])('%s a pre-existing audio/video upload', (_name, handler) => {
  it.each(['mp3', 'mov', 'wav'])('%s: 415 "coming soon"; no quote, no lock, no debit', async format => {
    mockGetUploadById.mockResolvedValue({ id: 'up-1', userId: 'user-1', format });
    const { next } = await call(handler);
    expect(next).toHaveBeenCalledWith(expect.objectContaining({
      statusCode: 415, message: 'Audio and video upload is coming soon. You can upload PDF, DOCX or TXT files.',
    }));
    expect(mockQuoteUpload).not.toHaveBeenCalled();
    expect(mockStartProcessing).not.toHaveBeenCalled();
  });
});

describe('a document', () => {
  it('is quoted (free) and processed, with the caller passed to the service', async () => {
    mockGetUploadById.mockResolvedValue({ id: 'up-1', userId: 'user-1', format: 'pdf' });
    await call(quoteProcessing);
    expect(mockQuoteUpload).toHaveBeenCalled();
    await call(startProcessing);
    expect(mockStartProcessing).toHaveBeenCalledWith(expect.objectContaining({ uploadId: 'up-1', userId: 'user-1' }));
  });
});
