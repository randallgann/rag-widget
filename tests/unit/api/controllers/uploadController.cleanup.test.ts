import { describe, it, expect, jest, beforeEach, afterAll } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { NextFunction, Request, Response } from 'express';

/**
 * Issue #38: POST /api/uploads owns multer's temp file and deletes it on every path: success, a
 * refusal (validation or size), a storage or DB error, an unknown user. GCS keeps the upload.
 */

type AsyncFn = (...a: unknown[]) => Promise<unknown>;

jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
const mockHandleFileUpload = jest.fn<AsyncFn>();
jest.mock('../../../../src/services/uploadService', () => ({
  __esModule: true,
  uploadService: { handleFileUpload: (...a: unknown[]) => mockHandleFileUpload(...a) },
}));
const mockGetUser = jest.fn<AsyncFn>();
jest.mock('../../../../src/services/userService', () => ({
  __esModule: true,
  userService: { getUserByAuth0Id: (...a: unknown[]) => mockGetUser(...a) },
}));
jest.mock('../../../../src/services/billing/walletDisplay', () => ({ __esModule: true, insufficientBalanceBody: jest.fn() }));
jest.mock('../../../../src/services/uploads/uploadBilling', () => ({
  __esModule: true,
  quoteUpload: jest.fn(),
  UploadDurationUnreadable: class extends Error {},
  UploadInsufficientBalance: class extends Error {},
  UploadQuoteConflict: class extends Error {},
}));

import { uploadFile } from '../../../../src/api/controllers/uploadController';
import { AppError } from '../../../../src/api/middlewares/errorHandler';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-ctrl-test-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

function tempFile(): string {
  const filePath = path.join(scratch, `${Math.random().toString(16).slice(2)}.mp3`);
  fs.writeFileSync(filePath, 'bytes');
  return filePath;
}

async function call(filePath: string) {
  const req = {
    user: { userId: 'auth0|u' },
    body: { title: 'A talk' },
    file: { originalname: 'talk.mp3', mimetype: 'audio/mpeg', size: 5, path: filePath },
  } as unknown as Request;
  const json = jest.fn();
  const res = { status: jest.fn(() => ({ json })) } as unknown as Response;
  const next = jest.fn() as unknown as NextFunction & jest.Mock;
  await uploadFile(req, res, next);
  return { res, next };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue({ id: 'user-1' });
  mockHandleFileUpload.mockResolvedValue({ id: 'up-1' });
});

describe('the temp file is deleted on every path', () => {
  it('success: 201, and the temp file is gone', async () => {
    const filePath = tempFile();
    const { res } = await call(filePath);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(mockHandleFileUpload).toHaveBeenCalledWith(expect.objectContaining({ file: expect.objectContaining({ path: filePath }) }));
    expect(fs.existsSync(filePath)).toBe(false);
  });

  it.each([
    ['a refusal (validation or size)', new AppError('File size exceeds maximum limit of 100 MB for media files', 400)],
    ['a storage error', new AppError('Failed to upload file to storage', 500)],
    ['a DB error', new Error('connection reset')],
  ])('%s: the error goes on, and the temp file is gone', async (_case, error) => {
    mockHandleFileUpload.mockRejectedValue(error);
    const filePath = tempFile();
    const { next } = await call(filePath);
    expect(next).toHaveBeenCalledWith(error);
    expect(fs.existsSync(filePath)).toBe(false);
  });

  it('an unknown user: 404 and the temp file is gone, with nothing uploaded', async () => {
    mockGetUser.mockResolvedValue(null);
    const filePath = tempFile();
    const { next } = await call(filePath);
    expect((next.mock.calls[0][0] as AppError).statusCode).toBe(404);
    expect(mockHandleFileUpload).not.toHaveBeenCalled();
    expect(fs.existsSync(filePath)).toBe(false);
  });
});
