// Test worker: answers 2 s after 300 ms (checks one probe at a time per pod).
import { parentPort } from 'node:worker_threads';
setTimeout(() => parentPort.postMessage({ durationSeconds: 2 }), 300);
