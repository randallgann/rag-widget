/**
 * Issue #38 proof: an upload does not grow the api-service heap by its file size.
 *
 *   NODE_OPTIONS=--max-old-space-size=2048 npx ts-node --transpile-only scripts/upload-memory-proof.ts [--mb 300] [--old]
 *
 * Drives the REAL upload middleware (multer disk storage), controller (uploadFile) and service
 * (validateFile, the streamed GCS upload, the row, the probe call) over real HTTP with a generated
 * file. GCS is a stream that discards, the probe answers at once, and the DB row, user lookup and
 * logger are stubs, injected before anything loads, so no .env is read and no database or cloud
 * service is touched. It samples process RSS during the upload and prints before / peak / after.
 *
 * Pass: peak RSS growth under 100 MB for a 300 MB file. `--old` runs the pre-#38 shape for contrast
 * (a simulation of ef28f2c's path: multer memoryStorage, blob.save(buffer), and the probe's extra
 * temp-file copy of the buffer).
 *
 * The generated file and the upload temp dir are deleted at the end.
 */
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { Writable } from 'stream';

const args = process.argv.slice(2);
const sizeMb = Number(args[args.indexOf('--mb') + 1]) || 300;
const oldShape = args.includes('--old');
const MB = 1024 * 1024;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-memory-proof-'));
process.env.NODE_ENV = 'test'; // no sweep timer
process.env.UPLOAD_TMP_DIR = path.join(work, 'uploads');
process.env.UPLOAD_MAX_MEDIA_BYTES = String((sizeMb + 50) * MB); // room for the test file

// ---- stubs, injected into the require cache before the real modules load ----
const src = path.join(__dirname, '..', 'src');
const inject = (request: string, exports: unknown) => {
  const id = require.resolve(request);
  require.cache[id] = { id, filename: id, loaded: true, exports } as NodeJS.Module;
};
const quiet = { info() {}, warn() {}, error() {}, debug() {} };
inject(path.join(src, 'config/environment'), { config: {} });
inject(path.join(src, 'config/logger'), { logger: quiet });
inject(path.join(src, 'config/db'), { __esModule: true, default: {} });
inject(path.join(src, 'db/models/Folder'), { __esModule: true, default: { findOne: async () => ({}) } });
inject(path.join(src, 'db/models/Upload'), {
  __esModule: true,
  default: { create: async (row: Record<string, unknown>) => ({ id: 'proof-upload', ...row, update: async () => undefined }) },
});
inject(path.join(src, 'services/userService'), { userService: { getUserByAuth0Id: async () => ({ id: 'proof-user' }) } });
inject(path.join(src, 'services/billing/walletDisplay'), { insufficientBalanceBody: () => ({}) });
inject(path.join(src, 'services/uploads/uploadBilling'), {
  isDocumentUpload: () => false,
  chargeUploadAttempt: async () => 'k',
  refundUploadAttempt: async () => true,
  quoteUpload: async () => ({}),
  UploadDurationUnreadable: class extends Error {},
  UploadInsufficientBalance: class extends Error {},
  UploadQuoteConflict: class extends Error {},
});
inject(path.join(src, 'services/uploads/mediaDurationProbe'), { probeMediaDuration: async () => ({ ok: true, durationSeconds: 60 }) });
let gcsBytes = 0;
const sink = () => new Writable({ write(chunk: Buffer, _enc, done) { gcsBytes += chunk.length; done(); } });
inject(require.resolve('@google-cloud/storage'), {
  Storage: class {
    bucket() {
      return { file: () => ({ createWriteStream: sink, save: async (buffer: Buffer) => { gcsBytes += buffer.length; } }) };
    }
  },
});
inject(require.resolve('@google-cloud/pubsub'), { PubSub: class { topic() { return { publishMessage: async () => 'x' }; } } });

// eslint-disable-next-line @typescript-eslint/no-var-requires
const express = require('express');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const multer = require('multer');

async function buildApp() {
  const app = express();
  const auth = (req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = { userId: 'auth0|proof' }; next(); };
  if (!oldShape) {
    const { uploadSingleFile, handleUploadError } = await import('../src/api/middlewares/upload');
    const { uploadFile } = await import('../src/api/controllers/uploadController');
    app.post('/upload', auth, uploadSingleFile, handleUploadError, uploadFile);
  } else {
    // The pre-#38 shape: the whole file in the heap, saved as a buffer, then copied to a probe temp file.
    const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: (sizeMb + 50) * MB, files: 1 } }).single('file');
    app.post('/upload', auth, upload, async (req: { file: { buffer: Buffer } }, res: { status: (n: number) => { json: (b: unknown) => void } }) => {
      gcsBytes += req.file.buffer.length; // blob.save(file.buffer)
      const probeCopy = path.join(work, 'probe-copy.mp3');
      await fs.promises.writeFile(probeCopy, req.file.buffer); // the probe's own temp copy
      await fs.promises.rm(probeCopy, { force: true });
      res.status(201).json({ ok: true });
    });
  }
  app.use((error: { message: string; statusCode?: number }, _req: unknown, res: { status: (n: number) => { json: (b: unknown) => void } }, _next: unknown) => {
    res.status(error.statusCode ?? 500).json({ message: error.message });
  });
  return app;
}

function generate(filePath: string, bytes: number) {
  const chunk = Buffer.alloc(MB, 0x5a);
  const fd = fs.openSync(filePath, 'w');
  for (let written = 0; written < bytes; written += MB) fs.writeSync(fd, chunk, 0, Math.min(MB, bytes - written));
  fs.closeSync(fd);
}

function postFile(port: number, filePath: string, bytes: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const boundary = 'llmx-proof-boundary';
    const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="proof.mp3"\r\nContent-Type: audio/mpeg\r\n\r\n`);
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    const req = http.request({
      host: '127.0.0.1', port, method: 'POST', path: '/upload',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, 'content-length': String(head.length + bytes + tail.length) },
    }, res => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)); });
    req.on('error', reject);
    req.write(head);
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('end', () => req.end(tail));
    stream.pipe(req, { end: false });
  });
}

const mb = (bytes: number) => (bytes / MB).toFixed(1);
const gc = () => (global as { gc?: () => void }).gc?.();

async function main() {
  const bytes = sizeMb * MB;
  const filePath = path.join(work, 'proof.mp3');
  generate(filePath, bytes);
  const app = await buildApp();
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', () => resolve()));
  try {
    gc();
    await new Promise(r => setTimeout(r, 200));
    const before = process.memoryUsage();
    let peakRss = before.rss;
    let peakHeap = before.heapUsed;
    const sampler = setInterval(() => {
      const now = process.memoryUsage();
      peakRss = Math.max(peakRss, now.rss);
      peakHeap = Math.max(peakHeap, now.heapUsed);
    }, 10);
    const status = await postFile((server.address() as { port: number }).port, filePath, bytes);
    clearInterval(sampler);
    gc();
    await new Promise(r => setTimeout(r, 200));
    const after = process.memoryUsage();
    const leftovers = fs.existsSync(process.env.UPLOAD_TMP_DIR!) ? fs.readdirSync(process.env.UPLOAD_TMP_DIR!) : [];
    const growth = peakRss - before.rss;
    console.log(`shape:            ${oldShape ? 'OLD (simulated ef28f2c: memoryStorage + buffer)' : 'NEW (#38: disk streaming)'}`);
    console.log(`file:             ${sizeMb} MB, HTTP ${status}, GCS received ${mb(gcsBytes)} MB`);
    console.log(`rss before:       ${mb(before.rss)} MB   heapUsed ${mb(before.heapUsed)} MB`);
    console.log(`rss peak:         ${mb(peakRss)} MB   heapUsed ${mb(peakHeap)} MB`);
    console.log(`rss after:        ${mb(after.rss)} MB   heapUsed ${mb(after.heapUsed)} MB`);
    console.log(`peak rss growth:  ${mb(growth)} MB`);
    console.log(`temp files left:  ${leftovers.length}`);
    if (!oldShape) {
      const pass = status === 201 && gcsBytes === bytes && growth < 100 * MB && leftovers.length === 0;
      console.log(pass ? 'PASS: peak RSS growth under 100 MB, the whole file reached GCS, no temp file left'
        : 'FAIL: see the numbers above');
      process.exitCode = pass ? 0 : 1;
    }
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  fs.rmSync(work, { recursive: true, force: true });
  process.exitCode = 1;
});
