// Media duration probe worker (Issue #34 P3-R6, R15).
//
// A plain ESM script run in a worker_thread by mediaDurationProbe.ts, so the main (CommonJS)
// code never imports music-metadata: 12.x is ESM-only, and a crafted file can only take this
// worker down (timeout, crash or heap limit), never the API process. It reads the temp file at
// workerData.filePath and posts exactly one message: { durationSeconds } or { error }.
import { parentPort, workerData } from 'node:worker_threads';
import { parseFile } from 'music-metadata';

try {
  const metadata = await parseFile(workerData.filePath, { duration: true, skipCovers: true });
  const duration = metadata.format.duration;
  parentPort.postMessage({
    durationSeconds: typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : null,
  });
} catch (error) {
  parentPort.postMessage({ error: error instanceof Error ? error.message : String(error) });
}
