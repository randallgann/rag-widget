import { describe, it, expect, jest, beforeEach, afterAll } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * Issue #38: one source for the upload caps (default 100 MB, production's real request-body limit)
 * and the upload temp directory, plus the sweep that removes crash leftovers.
 */

const mockWarn = jest.fn();
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: (...a: unknown[]) => mockWarn(...a), error: jest.fn(), debug: jest.fn() },
}));

import {
  DEFAULT_MAX_DOCUMENT_BYTES,
  DEFAULT_MAX_MEDIA_BYTES,
  STALE_UPLOAD_MS,
  formatBytes,
  maxDocumentBytes,
  maxMediaBytes,
  maxUploadBytes,
  removeTempUpload,
  sweepStaleUploads,
  uploadTmpDir,
} from '../../../../src/services/uploads/uploadLimits';

const MB = 1024 * 1024;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-limits-test-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.UPLOAD_MAX_MEDIA_BYTES;
  delete process.env.UPLOAD_MAX_DOCUMENT_BYTES;
  delete process.env.UPLOAD_TMP_DIR;
});

describe('the caps', () => {
  it('default to 100 MB each (the production ingress limit)', () => {
    expect(DEFAULT_MAX_MEDIA_BYTES).toBe(100 * MB);
    expect(DEFAULT_MAX_DOCUMENT_BYTES).toBe(100 * MB);
    expect(maxMediaBytes()).toBe(100 * MB);
    expect(maxDocumentBytes()).toBe(100 * MB);
    expect(maxUploadBytes()).toBe(100 * MB);
  });

  it('come from the environment; multer stops at the larger of the two', () => {
    process.env.UPLOAD_MAX_MEDIA_BYTES = String(2 * 1024 * MB);
    process.env.UPLOAD_MAX_DOCUMENT_BYTES = String(50 * MB);
    expect(maxMediaBytes()).toBe(2 * 1024 * MB);
    expect(maxDocumentBytes()).toBe(50 * MB);
    expect(maxUploadBytes()).toBe(2 * 1024 * MB);
  });

  it.each(['0', '-5', 'abc', '1.5', ' '])('an unusable value (%p) falls back to the default, with a warning unless blank', value => {
    process.env.UPLOAD_MAX_MEDIA_BYTES = value;
    expect(maxMediaBytes()).toBe(100 * MB);
    if (value.trim() !== '') expect(mockWarn).toHaveBeenCalled();
  });

  it.each([[100 * MB, '100 MB'], [50 * MB, '50 MB'], [1024 * MB, '1 GB'], [1536 * MB, '1.5 GB'], [2 * 1024 * MB, '2 GB'], [64 * 1024, '64 KB']])(
    '%p bytes reads "%s"',
    (bytes, text) => expect(formatBytes(bytes)).toBe(text)
  );
});

describe('the temp directory', () => {
  it('defaults under the OS temp dir and can be set', () => {
    expect(uploadTmpDir()).toBe(path.join(os.tmpdir(), 'llmx-uploads'));
    process.env.UPLOAD_TMP_DIR = scratch;
    expect(uploadTmpDir()).toBe(scratch);
  });

  it('removeTempUpload deletes a file and tolerates a missing one or none', async () => {
    const filePath = path.join(scratch, 'one.mp3');
    fs.writeFileSync(filePath, 'x');
    await removeTempUpload(filePath);
    expect(fs.existsSync(filePath)).toBe(false);
    await expect(removeTempUpload(filePath)).resolves.toBeUndefined();
    await expect(removeTempUpload(undefined)).resolves.toBeUndefined();
  });

  it('the sweep removes files older than an hour and keeps newer ones', async () => {
    const dir = fs.mkdtempSync(path.join(scratch, 'sweep-'));
    const old = path.join(dir, 'old.mp4');
    const fresh = path.join(dir, 'fresh.mp4');
    fs.writeFileSync(old, 'x');
    fs.writeFileSync(fresh, 'x');
    const longAgo = new Date(Date.now() - STALE_UPLOAD_MS - 60_000);
    fs.utimesSync(old, longAgo, longAgo);

    expect(await sweepStaleUploads(dir)).toBe(1);
    expect(fs.existsSync(old)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
  });

  it('the sweep of a missing directory removes nothing and does not throw', async () => {
    expect(await sweepStaleUploads(path.join(scratch, 'does-not-exist'))).toBe(0);
  });
});
