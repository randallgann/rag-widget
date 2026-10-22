import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Worker } from 'worker_threads';
import { logger } from '../../config/logger';

/**
 * Reads a media upload's length before anything is charged (Issue #34 P3-R6, R15).
 *
 * The file is written to a temp file and parsed by music-metadata 12.x in a worker_thread
 * (mediaDurationWorker.mjs, copied beside this module into dist by `npm run build:workers`):
 *   - the 2 GB buffer is never copied into the worker; it reads the temp file;
 *   - a 10 s timeout, a ~256 MB heap limit, and one probe at a time per pod;
 *   - any failure is "unreadable", with a reason; the caller keeps duration_seconds NULL, which
 *     refuses processing, and logs upload_duration_unreadable.
 * The temp file is deleted on every path.
 */

export type ProbeFailureReason = 'no_duration' | 'parse_error' | 'timeout' | 'worker_crash';

export type ProbeResult =
  | { ok: true; durationSeconds: number }
  | { ok: false; reason: ProbeFailureReason; detail?: string };

export interface ProbeOptions {
  timeoutMs?: number;
  maxHeapMb?: number;
  /** Test seam: the worker script to run. */
  workerPath?: string;
}

export const PROBE_TIMEOUT_MS = 10_000;
export const PROBE_MAX_HEAP_MB = 256;

/** The worker sits beside this file: src/ under ts-node and jest, dist/ in the image. */
export const DEFAULT_WORKER_PATH = path.join(__dirname, 'mediaDurationWorker.mjs');

// One probe at a time per pod: each call waits for the previous one to settle.
let queue: Promise<unknown> = Promise.resolve();

function runWorker(filePath: string, options: Required<ProbeOptions>): Promise<ProbeResult> {
  return new Promise(resolve => {
    let settled = false;
    const finish = (result: ProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate().catch(() => undefined);
      resolve(result);
    };
    const worker = new Worker(options.workerPath, {
      workerData: { filePath },
      resourceLimits: { maxOldGenerationSizeMb: options.maxHeapMb },
    });
    const timer = setTimeout(() => finish({ ok: false, reason: 'timeout' }), options.timeoutMs);
    worker.once('message', (message: { durationSeconds?: number | null; error?: string }) => {
      if (message.error !== undefined) {
        finish({ ok: false, reason: 'parse_error', detail: message.error.slice(0, 200) });
      } else if (typeof message.durationSeconds === 'number' && message.durationSeconds > 0) {
        finish({ ok: true, durationSeconds: message.durationSeconds });
      } else {
        finish({ ok: false, reason: 'no_duration' });
      }
    });
    // A resource-limit kill (ERR_WORKER_OUT_OF_MEMORY) or an uncaught error in the worker.
    worker.once('error', (error: Error) => finish({ ok: false, reason: 'worker_crash', detail: error.message.slice(0, 200) }));
    worker.once('exit', code => finish({ ok: false, reason: 'worker_crash', detail: `exited with code ${code} before answering` }));
  });
}

/** Probe a media buffer's duration in seconds (fractional), or why it couldn't be read. */
export function probeMediaDuration(buffer: Buffer, originalName: string, options: ProbeOptions = {}): Promise<ProbeResult> {
  const resolved: Required<ProbeOptions> = {
    timeoutMs: options.timeoutMs ?? PROBE_TIMEOUT_MS,
    maxHeapMb: options.maxHeapMb ?? PROBE_MAX_HEAP_MB,
    workerPath: options.workerPath ?? DEFAULT_WORKER_PATH,
  };
  const run = async (): Promise<ProbeResult> => {
    // The extension helps music-metadata pick a parser; the name itself never leaves this module.
    const ext = path.extname(originalName).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 8);
    const tempPath = path.join(os.tmpdir(), `upload-probe-${crypto.randomUUID()}${ext}`);
    try {
      await fs.promises.writeFile(tempPath, buffer);
      return await runWorker(tempPath, resolved);
    } catch (error: unknown) {
      return { ok: false, reason: 'worker_crash', detail: error instanceof Error ? error.message.slice(0, 200) : String(error) };
    } finally {
      await fs.promises.rm(tempPath, { force: true }).catch((rmError: unknown) => {
        logger.warn(`media probe: could not delete temp file: ${rmError instanceof Error ? rmError.message : rmError}`);
      });
    }
  };
  const result = queue.then(run, run);
  queue = result.catch(() => undefined);
  return result;
}
