import { describe, it, expect, jest, beforeAll, afterAll, beforeEach } from '@jest/globals';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import express, { NextFunction, Request, Response } from 'express';
import request from 'supertest';

/**
 * Issue #38 with the real multer and real HTTP: an upload streams to a temp file in UPLOAD_TMP_DIR
 * (the handler gets a path, never a buffer), and a file that is refused, too large, or cut off by
 * a client that leaves mid-stream leaves nothing behind.
 */

jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const CAP = 64 * 1024; // a small cap keeps the test light
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-disk-test-'));
const files = () => fs.readdirSync(dir);

let app: express.Express;
let received: Express.Multer.File | undefined;

beforeAll(async () => {
  process.env.UPLOAD_TMP_DIR = dir;
  process.env.UPLOAD_MAX_MEDIA_BYTES = String(CAP);
  process.env.UPLOAD_MAX_DOCUMENT_BYTES = String(CAP);
  // Loaded after the environment is set: the middleware reads its directory and cap at load.
  const { uploadSingleFile, handleUploadError } = await import('../../../../src/api/middlewares/upload');
  app = express();
  app.post('/upload', uploadSingleFile, handleUploadError, (req: Request, res: Response) => {
    received = req.file;
    res.status(201).json({ ok: true });
  });
  app.use((error: { statusCode?: number; message: string }, _req: Request, res: Response, _next: NextFunction) => {
    res.status(error.statusCode ?? 500).json({ message: error.message });
  });
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  delete process.env.UPLOAD_TMP_DIR;
  delete process.env.UPLOAD_MAX_MEDIA_BYTES;
  delete process.env.UPLOAD_MAX_DOCUMENT_BYTES;
});

beforeEach(() => {
  received = undefined;
  for (const name of files()) fs.rmSync(path.join(dir, name), { force: true });
});

const waitFor = async (check: () => boolean, ms = 2_000) => {
  const until = Date.now() + ms;
  while (!check() && Date.now() < until) await new Promise(r => setTimeout(r, 20));
};

describe('POST with the upload middleware', () => {
  it('streams the file to disk: the handler gets a path in UPLOAD_TMP_DIR, with its extension and no buffer', async () => {
    const body = Buffer.alloc(CAP - 1, 7);
    const res = await request(app).post('/upload').attach('file', body, { filename: 'talk.pdf', contentType: 'application/pdf' });
    expect(res.status).toBe(201);
    expect(received?.buffer).toBeUndefined();
    expect(path.dirname(received!.path)).toBe(dir);
    expect(received!.path).toMatch(/\.pdf$/);
    expect(path.basename(received!.path)).not.toContain('talk');
    expect(fs.statSync(received!.path).size).toBe(CAP - 1);
    expect(received!.size).toBe(CAP - 1);
  });

  it('a file over the cap is refused with the cap in the message, and its partial file is gone', async () => {
    const res = await request(app).post('/upload').attach('file', Buffer.alloc(CAP + 1024, 7), { filename: 'big.pdf', contentType: 'application/pdf' });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('File too large. Maximum size is 64 KB');
    await waitFor(() => files().length === 0);
    expect(files()).toEqual([]);
    expect(received).toBeUndefined();
  });

  it.each([
    ['talk.mp3', 'audio/mpeg'],
    ['clip.mp4', 'video/mp4'],
    ['voice.bin', 'audio/ogg'],
  ])('#43: audio or video (%s) is refused with the "coming soon" 415 before anything is written', async (filename, contentType) => {
    const res = await request(app).post('/upload').attach('file', Buffer.from('ID3'), { filename, contentType });
    expect(res.status).toBe(415);
    expect(res.body.message).toBe('Audio and video upload is coming soon. You can upload PDF, DOCX or TXT files.');
    expect(files()).toEqual([]);
    expect(received).toBeUndefined();
  });

  it('an unsupported type is refused before anything is written', async () => {
    const res = await request(app).post('/upload').attach('file', Buffer.from('MZ'), { filename: 'tool.exe', contentType: 'application/octet-stream' });
    expect(res.status).toBe(400);
    expect(files()).toEqual([]);
  });

  it('a client that leaves mid-upload leaves no partial file', async () => {
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', () => resolve()));
    try {
      const { port } = server.address() as { port: number };
      const boundary = 'llmx-test-boundary';
      const head = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="cut.pdf"\r\nContent-Type: application/pdf\r\n\r\n`;
      const req = http.request({
        host: '127.0.0.1', port, method: 'POST', path: '/upload',
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, 'content-length': String(head.length + CAP) },
      });
      req.on('error', () => undefined);
      req.write(head);
      req.write(Buffer.alloc(CAP / 2, 7));
      await waitFor(() => files().length === 1); // the partial file exists while the body streams
      req.destroy();
      await waitFor(() => files().length === 0);
      expect(files()).toEqual([]);
      expect(received).toBeUndefined();
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
