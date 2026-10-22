import { describe, it, expect, jest, beforeAll, afterAll } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * Issue #34 P3-R6 / R15: the media duration probe (music-metadata 12.x in a worker_thread, reading
 * the upload's own temp file by path; Issue #38: it neither copies nor deletes it). This file is THE RECORD of which accepted upload types have a readable length
 * (§7.5): a type listed as unreadable is refused with "We couldn't read this file's length" and
 * logged as upload_duration_unreadable. Fixtures are 2-3 s files made with ffmpeg
 * (tests/fixtures/media); the MediaRecorder-style WebM is a live-muxed WebM with no Duration
 * element, as browsers record it.
 */

jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { probeMediaDuration, ProbeResult } from '../../../../src/services/uploads/mediaDurationProbe';

const MEDIA = path.join(__dirname, '../../../fixtures/media');
const WORKERS = path.join(__dirname, '../../../fixtures/workers');

// Small inputs for the worker-behaviour cases live in one scratch directory.
let scratch: string;
let tmpBefore: string[];
const bytesFile = (name: string, content: string) => {
  const filePath = path.join(scratch, name);
  fs.writeFileSync(filePath, content);
  return filePath;
};

beforeAll(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-test-'));
  tmpBefore = fs.readdirSync(os.tmpdir()).filter(name => name.startsWith('upload-probe-'));
});

afterAll(() => {
  // Issue #38: the probe makes no copy of its own (the old upload-probe-* temp files).
  expect(fs.readdirSync(os.tmpdir()).filter(name => name.startsWith('upload-probe-'))).toEqual(tmpBefore);
  fs.rmSync(scratch, { recursive: true, force: true });
});

const probeFixture = (name: string) => probeMediaDuration(path.join(MEDIA, name));

/**
 * The record: [fixture, accepted extension, readable?, seconds when readable]. With
 * music-metadata 12.2.3: every type reads except AVI and FLV (unsupported containers:
 * parse_error) and a MediaRecorder-style WebM (no Duration element: no_duration).
 * (12.0.0 and 12.1.x could not read MOV either; 12.2.0 added it.)
 */
const RECORD: Array<[string, string, boolean, number | null]> = [
  ['short.mp3', '.mp3', true, 2],
  ['short.wav', '.wav', true, 2],
  ['short.flac', '.flac', true, 2],
  ['short.aac', '.aac', true, 2.2],
  ['short.ogg', '.ogg', true, 2],
  ['short.m4a', '.m4a', true, 2],
  ['short.wma', '.wma', true, 2],
  ['short.mp4', '.mp4', true, 2],
  ['short.m4v', '.m4v', true, 2],
  ['short.mov', '.mov', true, 2],
  ['short.mkv', '.mkv', true, 2.1],
  ['short.webm', '.webm', true, 2],
  ['short.avi', '.avi', false, null],
  ['short.flv', '.flv', false, null],
  ['short.wmv', '.wmv', true, 2.1],
  ['fragmented.mp4', '.mp4 (fragmented)', true, 3],
  ['mediarecorder-style.webm', '.webm (MediaRecorder)', false, null],
];

describe('the per-type record (R15 / §7.5)', () => {
  it.each(RECORD)('%s (%s): readable = %p', async (fixture, _type, readable, seconds) => {
    const result = await probeFixture(fixture);
    if (readable) {
      expect(result).toMatchObject({ ok: true });
      expect((result as Extract<ProbeResult, { ok: true }>).durationSeconds).toBeCloseTo(seconds as number, 0);
    } else {
      expect(result.ok).toBe(false);
    }
  }, 30_000);
});

describe('each unreadable reason', () => {
  it('no_duration: a file that parses but carries no length', async () => {
    expect(await probeFixture('mediarecorder-style.webm')).toEqual({ ok: false, reason: 'no_duration' });
  }, 30_000);

  it('parse_error: a container the parser does not support (AVI, FLV)', async () => {
    expect(await probeFixture('short.avi')).toMatchObject({ ok: false, reason: 'parse_error' });
    expect(await probeFixture('short.flv')).toMatchObject({ ok: false, reason: 'parse_error' });
  }, 30_000);

  it('no_duration: bytes that are not media at all', async () => {
    expect(await probeMediaDuration(bytesFile('fake.mp3', 'this is not an mp3 at all, just text'))).toEqual({ ok: false, reason: 'no_duration' });
  }, 30_000);

  it('timeout: a worker that never answers is stopped', async () => {
    const started = Date.now();
    const result = await probeMediaDuration(bytesFile('a.mp3', 'x'), { workerPath: path.join(WORKERS, 'hang.mjs'), timeoutMs: 300 });
    expect(result).toEqual({ ok: false, reason: 'timeout' });
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 30_000);

  it('worker_crash: an uncaught error in the worker', async () => {
    const result = await probeMediaDuration(bytesFile('a.mp3', 'x'), { workerPath: path.join(WORKERS, 'throws.mjs') });
    expect(result).toMatchObject({ ok: false, reason: 'worker_crash' });
  }, 30_000);

  it('worker_crash: a heap-limit kill', async () => {
    const result = await probeMediaDuration(bytesFile('a.mp3', 'x'), { workerPath: path.join(WORKERS, 'oom.mjs'), maxHeapMb: 16, timeoutMs: 20_000 });
    expect(result).toMatchObject({ ok: false, reason: 'worker_crash' });
  }, 30_000);
});

describe('one probe at a time per pod', () => {
  it('a second probe starts only after the first finished', async () => {
    const slow = path.join(WORKERS, 'slow-ok.mjs');
    const started = Date.now();
    const [a, b] = await Promise.all([
      probeMediaDuration(bytesFile('a.mp3', 'x'), { workerPath: slow }),
      probeMediaDuration(bytesFile('b.mp3', 'x'), { workerPath: slow }),
    ]);
    expect(a).toEqual({ ok: true, durationSeconds: 2 });
    expect(b).toEqual({ ok: true, durationSeconds: 2 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(600);
  }, 30_000);
});

describe('the file belongs to the caller (Issue #38)', () => {
  it('the probe reads the file by path and leaves it where it was, on success and on failure', async () => {
    const good = path.join(scratch, 'kept.mp3');
    fs.copyFileSync(path.join(MEDIA, 'short.mp3'), good);
    expect(await probeMediaDuration(good)).toMatchObject({ ok: true });
    expect(fs.existsSync(good)).toBe(true);

    const bad = bytesFile('kept-bad.mp3', 'not media');
    expect((await probeMediaDuration(bad)).ok).toBe(false);
    expect(fs.existsSync(bad)).toBe(true);
  }, 30_000);
});
