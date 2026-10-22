import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { Request, Response } from 'express';

/**
 * Issue #38: GET /api/config serves the upload caps the server enforces, so the dashboard shows
 * the same ones (100 MB each by default).
 */

jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { getConfig } from '../../../../src/api/controllers/configController';

function call() {
  const json = jest.fn();
  const res = { json, status: jest.fn(() => ({ json })) } as unknown as Response;
  getConfig({ headers: {} } as Request, res);
  return (json.mock.calls[0][0] as { data: { uploadLimits: unknown } }).data.uploadLimits;
}

beforeEach(() => {
  delete process.env.UPLOAD_MAX_MEDIA_BYTES;
  delete process.env.UPLOAD_MAX_DOCUMENT_BYTES;
});

describe('GET /api/config uploadLimits', () => {
  it('defaults to 100 MB for media and documents', () => {
    expect(call()).toEqual({ maxMediaBytes: 100 * 1024 * 1024, maxDocumentBytes: 100 * 1024 * 1024 });
  });

  it('reflects the configured caps', () => {
    process.env.UPLOAD_MAX_MEDIA_BYTES = String(2 * 1024 * 1024 * 1024);
    process.env.UPLOAD_MAX_DOCUMENT_BYTES = String(50 * 1024 * 1024);
    expect(call()).toEqual({ maxMediaBytes: 2 * 1024 * 1024 * 1024, maxDocumentBytes: 50 * 1024 * 1024 });
  });
});
