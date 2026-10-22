// Test worker: dies with an uncaught error before answering (the probe's worker_crash path).
throw new Error('synthetic worker crash');
