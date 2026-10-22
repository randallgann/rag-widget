import path from 'path';
import { Worker } from 'worker_threads';

/**
 * Reads a media upload's length before anything is charged (Issue #34 P3-R6, R15).
 *
 * The upload's own temp file (multer streams it to disk, Issue #38) is parsed by music-metadata
 * 12.x in a worker_thread (mediaDurationWorker.mjs, copied beside this module into dist by
 * `npm run build:workers`):
 *   - the worker reads the file by path; nothing is buffered or copied here;
 *   - a 10 s timeout, a ~256 MB heap limit, and one probe at a time per pod;
 *   - any failure is "unreadable", with a reason; the caller keeps duration_seconds NULL, which
 *     refuses processing, and logs upload_duration_unreadable.
 * The probe never deletes the file: the request that received the upload owns it.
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

/**
 * Probe a media file's duration in seconds (fractional), or why it couldn't be read. Its extension
 * helps music-metadata pick a parser.
 */
export function probeMediaDuration(filePath: string, options: ProbeOptions = {}): Promise<ProbeResult> {
  const resolved: Required<ProbeOptions> = {
    timeoutMs: options.timeoutMs ?? PROBE_TIMEOUT_MS,
    maxHeapMb: options.maxHeapMb ?? PROBE_MAX_HEAP_MB,
    workerPath: options.workerPath ?? DEFAULT_WORKER_PATH,
  };
  const run = async (): Promise<ProbeResult> => {
    try {
      return await runWorker(filePath, resolved);
    } catch (error: unknown) {
      return { ok: false, reason: 'worker_crash', detail: error instanceof Error ? error.message.slice(0, 200) : String(error) };
    }
  };
  const result = queue.then(run, run);
  queue = result.catch(() => undefined);
  return result;
}
