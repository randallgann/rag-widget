import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { Op } from 'sequelize';

/**
 * End-to-end completion accounting for Transcription API jobs (T1-P2 rework, finding 1).
 *
 * Drives the REAL status sinks (VideoProcStatusSubscriber for transcriptor messages,
 * TranscriptMemoryService.updateVideoStatus for the memory import) and the REAL
 * ingestJobService.onVideoTerminal over ONE shared in-memory videos table. Only the
 * boundaries are faked: the DB rows, Pub/Sub, Storage, and the wallet refund.
 *
 * The rule under test: a job reads 'completed' only once every accepted video has
 * finished its memory import; an unfinished sibling never counts as imported.
 */

type Row = {
  id: string;
  youtubeId: string;
  channelId: string;
  ingestJobId: string | null;
  durationSeconds: number;
  processingStatus: string;
  processingStage: string | null;
  processingProgress: number;
  processingLastUpdated: Date | null;
};
const rows = new Map<string, Row>();

/**
 * One-shot hook run at the start of the NEXT write, before it applies. It models a second,
 * independent DB client committing between a handler's read and its write (the race the
 * reviewer reproduced). It is cleared before it runs, so writes it makes itself proceed.
 */
let beforeNextWrite: (() => Promise<unknown>) | null = null;
async function interleave() {
  if (beforeNextWrite) {
    const hook = beforeNextWrite;
    beforeNextWrite = null;
    await hook();
  }
}

/** A WHERE predicate evaluated against the row AT WRITE TIME, as Postgres does. */
function rowMatches(r: Row, where: Record<string | symbol, unknown>): boolean {
  // Op.or is a symbol key, which Object.entries skips: evaluate it explicitly (the stale sweep uses it).
  const ands = (where as Record<symbol, unknown>)[Op.and] as Array<Record<string | symbol, unknown>> | undefined;
  const ors = (where as Record<symbol, unknown>)[Op.or] as Array<Record<string | symbol, unknown>> | undefined;
  if (ands && !ands.every(branch => rowMatches(r, branch))) return false;
  if (ors && !ors.some(branch => rowMatches(r, branch))) return false;
  return Object.entries(where).every(([k, cond]) => {
    const value = (r as unknown as Record<string, unknown>)[k];
    if (cond !== null && typeof cond === 'object') {
      const ops = cond as Record<symbol, unknown>;
      if (Op.ne in ops) return value !== ops[Op.ne];
      if (Op.notIn in ops) return !(ops[Op.notIn] as unknown[]).includes(value);
      if (Op.in in ops) return (ops[Op.in] as unknown[]).includes(value);
      if (Op.lt in ops) return value instanceof Date && value < (ops[Op.lt] as Date);
      if (Op.gte in ops) return (value as number) >= (ops[Op.gte] as number);
      throw new Error(`unsupported operator in fake WHERE for ${k}`);
    }
    return value === cond;
  });
}

const asInstance = (r: Row) => ({
  ...r,
  // Instance update writes by primary key only: it does NOT re-check stored state.
  update: async (patch: Partial<Row>) => {
    await interleave();
    Object.assign(r, patch);
  },
});

jest.mock('../../../../src/db/models/Video', () => ({
  __esModule: true,
  default: {
    findByPk: (id: unknown) => Promise.resolve(rows.has(id as string) ? asInstance(rows.get(id as string) as Row) : null),
    update: async (patch: unknown, opts: unknown) => {
      await interleave();
      const where = (opts as { where: Record<string, unknown> }).where;
      const r = rows.get(where.id as string);
      const hit = r && rowMatches(r, where);
      if (hit) Object.assign(r, patch);
      return [hit ? 1 : 0];
    },
    count: (q: unknown) => {
      const where = (q as { where: Record<string, unknown> }).where;
      return Promise.resolve([...rows.values()].filter(r =>
        Object.entries(where).every(([k, v]) => (r as unknown as Record<string, unknown>)[k] === v)).length);
    },
    findAll: (q: unknown) => {
      const { where, limit } = (q ?? {}) as { where?: Record<string | symbol, unknown>; limit?: number };
      const hits = [...rows.values()].filter(r => !where || rowMatches(r, where)).map(asInstance);
      return Promise.resolve(limit ? hits.slice(0, limit) : hits);
    },
    findOne: () => Promise.resolve(null),
  },
}));

interface Job {
  id: string; userId: string; status: string; createdAt: Date; videosAccepted: number; videosCompleted: number; videosFailed: number;
  billedMinutes: number; priceUsdMicros: string; creditedUsdMicros: string | number; completedAt: Date | null;
  error: string | null; save: () => Promise<void>;
}
let job: Job;
jest.mock('../../../../src/db/models/IngestJob', () => ({
  __esModule: true,
  default: { findByPk: () => Promise.resolve(job) },
}));

const refunded = new Set<string>();
const mockRefundIngest = jest.fn((_u: unknown, micros: unknown, _j: unknown, videoId: unknown) => {
  if (refunded.has(videoId as string)) return Promise.resolve(null);
  refunded.add(videoId as string);
  return Promise.resolve({ usdMicros: micros as number, tokenTransactionId: `tt-${videoId}` });
});
jest.mock('../../../../src/services/billing/tokenTrackingService', () => ({
  __esModule: true,
  InsufficientBalanceError: class extends Error {},
  tokenTrackingService: {
    refundIngest: (...a: unknown[]) => mockRefundIngest(...(a as [unknown, unknown, unknown, unknown])),
    broadcastBalanceUpdate: () => Promise.resolve(),
  },
}));
jest.mock('../../../../src/services/programmaticApiKey/costGovernance', () => ({ __esModule: true }));
jest.mock('../../../../src/services/processing/videoProcessor', () => ({ __esModule: true, videoProcessorService: {} }));
jest.mock('../../../../src/config/redis', () => ({ __esModule: true, getRedisClient: () => null }));

jest.mock('../../../../src/config/db', () => ({
  __esModule: true,
  default: {
    // A managed transaction (the stale sweep's lock) runs its callback; an unmanaged one is returned.
    transaction: (cb?: unknown) => {
      const tx = { commit: () => Promise.resolve(), rollback: () => Promise.resolve(), LOCK: { UPDATE: 'UPDATE' } };
      return typeof cb === 'function' ? (cb as (t: unknown) => Promise<unknown>)(tx) : Promise.resolve(tx);
    },
    // The sweep's advisory lock: this process always gets it.
    query: () => Promise.resolve([{ locked: true }]),
    where: jest.fn(),
    json: jest.fn(),
  },
}));
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../../../src/config/environment', () => ({
  __esModule: true,
  config: {
    gcp: { projectId: 'p', pubsub: { videoProcessingStatusSubscription: 's', videoProcessingResultsTopic: 't', videoProcessingResultsSubscription: 'r' } },
    kernelApi: { baseUrl: 'http://kernel:3080' },
    youtube: { apiKey: 'k' },
  },
}));
jest.mock('@google-cloud/pubsub', () => ({
  PubSub: jest.fn().mockImplementation(() => ({ subscription: jest.fn().mockReturnValue({ on: jest.fn(), close: jest.fn() }) })),
}));
jest.mock('@google-cloud/storage', () => ({ Storage: jest.fn().mockImplementation(() => ({})) }));
jest.mock('../../../../src/db/models/Channel', () => ({ __esModule: true, default: { findByPk: () => Promise.resolve(null), findOne: jest.fn(), findAll: jest.fn() } }));
jest.mock('../../../../src/db/models/Upload', () => ({ __esModule: true, default: { findByPk: jest.fn(), update: jest.fn() } }));
jest.mock('../../../../src/db/models/ContentSource', () => ({ __esModule: true, default: { findAll: () => Promise.resolve([]), findByPk: jest.fn(), findOne: jest.fn(), update: jest.fn() } }));
jest.mock('../../../../src/db/models/Folder', () => ({ __esModule: true, default: { findByPk: jest.fn() } }));
jest.mock('../../../../src/db/models/Widget', () => ({ __esModule: true, default: { findByPk: jest.fn(), findOne: jest.fn(), update: jest.fn() } }));
// The stale sweep imports the cache model statically; no video here belongs to a cache row.
jest.mock('../../../../src/db/models/TranscriptCache', () => ({ __esModule: true, default: { findByPk: () => Promise.resolve(null), update: jest.fn() } }));
jest.mock('../../../../src/db/models/KnowledgeContext', () => ({ __esModule: true, default: { findByPk: jest.fn(), findOne: jest.fn(), bulkCreate: jest.fn() } }));

import { VideoProcStatusSubscriber } from '../../../../src/services/processing/videoProcStatusSubscriber';
import { TranscriptMemoryService } from '../../../../src/services/transcription/transcriptMemoryService';
import { staleVideoSweep } from '../../../../src/services/transcription/staleVideoSweep';
import { logger } from '../../../../src/config/logger';

const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const LEGACY = 'cccccccc-0000-4000-8000-00000000000c';

const subscriber = new VideoProcStatusSubscriber();
const memory = new TranscriptMemoryService();

/**
 * A transcriptor message on the progress topic (real shape: video_id, status, current_stage, and the
 * worker's own timestamp; #34 R22). `timestamp: null` sends none.
 */
const transcriptor = (videoId: string, status: string, stage: string, error?: string, final?: boolean, timestamp: string | null = new Date().toISOString()) =>
  (subscriber as unknown as { handleMessage(m: unknown): Promise<void> }).handleMessage({
    data: Buffer.from(JSON.stringify({ video_id: videoId, status, progress_percent: status === 'failed' ? 30 : 90, current_stage: stage, error, final, ...(timestamp ? { timestamp } : {}) })),
    ack: jest.fn(),
  });

/** The memory import's own status writes (transcriptMemoryService lines ~628-719), for a completion stamped now. */
const memoryImport = (videoId: string, status: 'processing' | 'completed' | 'failed', error?: string, timestamp: string | undefined = new Date().toISOString()) =>
  (memory as unknown as { updateVideoStatus(...a: unknown[]): Promise<void> })
    .updateVideoStatus(videoId, status, status === 'completed' ? 100 : 90, status === 'completed' ? 'completed' : 'memory_import', error, timestamp);

function seed(ids: string[], ingestJobId: string | null) {
  for (const id of ids) {
    rows.set(id, {
      id, youtubeId: `yt-${id.slice(0, 4)}`, channelId: 'col-1', ingestJobId, durationSeconds: 61,
      processingStatus: 'processing', processingStage: 'queued', processingProgress: 0, processingLastUpdated: null,
    });
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  rows.clear();
  refunded.clear();
  beforeNextWrite = null;
  job = {
    id: 'job-1', userId: 'user-1', status: 'processing', createdAt: new Date(Date.now() - 60_000), videosAccepted: 0, videosCompleted: 0, videosFailed: 0,
    billedMinutes: 4, priceUsdMicros: '400000', creditedUsdMicros: '0', completedAt: null, error: null,
    save: () => Promise.resolve(),
  };
});

describe('ingest job completion waits for the memory import', () => {
  it('one video: transcriptor completed -> job processing; import completed -> job completed', async () => {
    seed([A], 'job-1');
    job.videosAccepted = 1;

    await transcriptor(A, 'completed', 'completed');
    expect(rows.get(A)?.processingStatus).toBe('processing');
    expect(job.status).toBe('processing');
    expect(job.completedAt).toBeNull();

    await memoryImport(A, 'processing');
    expect(job.status).toBe('processing');

    await memoryImport(A, 'completed');
    expect(rows.get(A)?.processingStatus).toBe('completed');
    expect(job).toMatchObject({ status: 'completed', videosCompleted: 1, videosFailed: 0 });
    expect(job.completedAt).not.toBeNull();
    expect(mockRefundIngest).not.toHaveBeenCalled();
  });

  it('two overlapping videos: A imported while B is only transcribed -> still processing; then B import fails -> partial + ONE refund', async () => {
    seed([A, B], 'job-1');
    job.videosAccepted = 2;

    // Both finish transcription; A's import completes first.
    await transcriptor(A, 'processing', 'transcription_completed');
    await transcriptor(B, 'completed', 'completed');
    await memoryImport(A, 'completed');

    // B has only been transcribed: it must NOT count as imported.
    expect(job).toMatchObject({ status: 'processing', videosCompleted: 1, videosFailed: 0 });
    expect(job.completedAt).toBeNull();

    // Duplicate deliveries: A's import again, and a late transcriptor message for A.
    await memoryImport(A, 'completed');
    await transcriptor(A, 'completed', 'transcription_completed');
    expect(rows.get(A)?.processingStatus).toBe('completed');
    expect(job).toMatchObject({ status: 'processing', videosCompleted: 1 });

    // B's import fails (twice: redelivery).
    await memoryImport(B, 'failed', 'Failed to download transcript from GCS');
    await memoryImport(B, 'failed', 'Failed to download transcript from GCS');

    expect(job).toMatchObject({ status: 'partial', videosCompleted: 1, videosFailed: 1 });
    expect(job.completedAt).not.toBeNull();
    // 61 s -> 2 min at the job's own $0.10/min = 200_000 micros, refunded once
    expect(mockRefundIngest).toHaveBeenCalledWith('user-1', 200_000, 'job-1', B, expect.anything());
    expect(refunded).toEqual(new Set([B]));
    expect(Number(job.creditedUsdMicros)).toBe(200_000);
  });

  it('a transcriptor failure is terminal on its own: failed + refund without any import', async () => {
    seed([A], 'job-1');
    job.videosAccepted = 1;

    await transcriptor(A, 'failed', 'error', 'yt-dlp 403');

    expect(job).toMatchObject({ status: 'failed', videosFailed: 1, error: 'yt-dlp 403' });
    expect(refunded).toEqual(new Set([A]));
  });

  it('issue #19: an interim failure then a success on redelivery -> completed, charged once, no refund', async () => {
    seed([A], 'job-1');
    job.videosAccepted = 1;

    await transcriptor(A, 'failed', 'error', 'yt-dlp timed out', false);
    expect(rows.get(A)).toMatchObject({ processingStatus: 'processing', processingStage: 'retrying' });
    expect(job).toMatchObject({ status: 'processing', videosFailed: 0 });

    await transcriptor(A, 'completed', 'completed');
    await memoryImport(A, 'completed');

    expect(rows.get(A)?.processingStatus).toBe('completed');
    expect(job).toMatchObject({ status: 'completed', videosCompleted: 1, videosFailed: 0 });
    expect(mockRefundIngest).not.toHaveBeenCalled();
    expect(Number(job.creditedUsdMicros)).toBe(0);
  });

  it('issue #19: interim failures then a final failure -> failed with exactly one refund', async () => {
    seed([A], 'job-1');
    job.videosAccepted = 1;

    await transcriptor(A, 'failed', 'error', 'yt-dlp timed out', false);
    await transcriptor(A, 'failed', 'error', 'yt-dlp timed out', false);
    expect(mockRefundIngest).not.toHaveBeenCalled();

    await transcriptor(A, 'failed', 'error', 'yt-dlp timed out', true);

    expect(rows.get(A)?.processingStatus).toBe('failed');
    expect(job).toMatchObject({ status: 'failed', videosFailed: 1, error: 'yt-dlp timed out' });
    expect(mockRefundIngest).toHaveBeenCalledTimes(1);
    expect(refunded).toEqual(new Set([A]));
  });

  // Reviewer's regression cases (issue #19 P1 review): Pub/Sub does not keep order.
  it('a delayed interim failure cannot resurrect a refunded video or stall its sibling recount', async () => {
    seed([A, B], 'job-1');
    job.videosAccepted = 2;

    await transcriptor(A, 'failed', 'error', 'last attempt', true);
    expect(refunded).toEqual(new Set([A]));
    await transcriptor(A, 'failed', 'retrying', 'earlier attempt', false);
    await memoryImport(B, 'completed');

    expect(rows.get(A)?.processingStatus).toBe('failed');
    expect(job).toMatchObject({ status: 'partial', videosCompleted: 1, videosFailed: 1 });
    expect(mockRefundIngest).toHaveBeenCalledTimes(1);
  });

  it('R2: a delayed progress message cannot resurrect a final failure or stall its sibling recount', async () => {
    seed([A, B], 'job-1');
    job.videosAccepted = 2;

    await transcriptor(A, 'failed', 'error', 'last attempt', true);
    await transcriptor(A, 'processing', 'download');
    await memoryImport(B, 'completed');

    expect(rows.get(A)?.processingStatus).toBe('failed');
    expect(job).toMatchObject({ status: 'partial', videosCompleted: 1, videosFailed: 1 });
    expect(mockRefundIngest).toHaveBeenCalledTimes(1);
  });

  it('a delayed interim failure cannot overwrite an imported video', async () => {
    seed([A], 'job-1');
    job.videosAccepted = 1;

    await memoryImport(A, 'completed');
    await transcriptor(A, 'failed', 'retrying', 'earlier attempt', false);

    expect(rows.get(A)?.processingStatus).toBe('completed');
    expect(job).toMatchObject({ status: 'completed', videosCompleted: 1, videosFailed: 0 });
    expect(mockRefundIngest).not.toHaveBeenCalled();
  });

  it('videos outside an ingest job keep the legacy behaviour', async () => {
    seed([LEGACY], null);

    await transcriptor(LEGACY, 'completed', 'completed');

    expect(rows.get(LEGACY)?.processingStatus).toBe('completed');
    expect(mockRefundIngest).not.toHaveBeenCalled();
  });
});

describe('an in-flight interim failure cannot overwrite a final outcome that commits after its read', () => {
  it('a final failure commits between the interim handler read and its write', async () => {
    seed([A], 'job-1');
    job.videosAccepted = 1;
    const emitted: Array<Record<string, unknown>> = [];
    const onEmit = (payload: Record<string, unknown>) => emitted.push(payload);
    subscriber.on('statusUpdate', onEmit);
    beforeNextWrite = () => transcriptor(A, 'failed', 'error', 'last attempt', true);

    await transcriptor(A, 'failed', 'retrying', 'earlier attempt', false);
    subscriber.off('statusUpdate', onEmit);

    expect(rows.get(A)?.processingStatus).toBe('failed');
    expect(job).toMatchObject({ status: 'failed', videosFailed: 1 });
    expect(mockRefundIngest).toHaveBeenCalledTimes(1);
    // the final failure's own broadcast only: no stale 'processing' one from the interim message
    expect(emitted.map(e => e.processingStatus)).toEqual(['failed']);
  });
});

describe('an in-flight transcriptor message cannot overwrite an import that commits after its read', () => {
  it.each([
    ['completed', undefined],
    ['processing', undefined],
    ['failed', 'late failure'],
  ])('%s message, import commits between the handler read and its write', async (status, error) => {
    seed([A], 'job-1');
    job.videosAccepted = 1;
    const emitted: unknown[] = [];
    const onEmit = (payload: unknown) => emitted.push(payload);
    subscriber.on('statusUpdate', onEmit);
    // The memory import completes A (and settles the job) after the transcriptor
    // handler has read the row but before its write reaches the database.
    beforeNextWrite = () => memoryImport(A, 'completed');

    await transcriptor(A, status, 'transcription_completed', error);
    subscriber.off('statusUpdate', onEmit);

    expect(rows.get(A)?.processingStatus).toBe('completed');
    expect(job.status).toBe('completed');
    expect(job.videosFailed).toBe(0);
    expect(refunded.size).toBe(0);
    expect(Number(job.creditedUsdMicros)).toBe(0);
    expect(emitted).toHaveLength(0); // no stale broadcast
  });
});

describe('issue #8: the stale sweep fails a transcribed-but-never-imported video, and a late import keeps completed', () => {
  const minutesAgo = (min: number) => new Date(Date.now() - min * 60 * 1000);

  it('a swept video is refunded once and its job settles; the late import then completes it and the refund stays', async () => {
    seed([A], 'job-1');
    job.videosAccepted = 1;
    // The Whisper path's last progress message (cloud-vm-processor.py: processing / transcription_completed / 90).
    await transcriptor(A, 'processing', 'transcription_completed');
    expect(rows.get(A)).toMatchObject({ processingStatus: 'processing', processingStage: 'transcription_completed' });
    (rows.get(A) as Row).processingLastUpdated = minutesAgo(31);

    const counts = await staleVideoSweep.runOnce();
    expect(counts).toMatchObject({ importStale: 1, stuckFailed: 0 });
    expect(rows.get(A)?.processingStatus).toBe('failed');
    expect(job).toMatchObject({ status: 'failed', videosFailed: 1 });
    expect(mockRefundIngest).toHaveBeenCalledTimes(1);
    expect(Number(job.creditedUsdMicros)).toBe(200_000);

    // A second sweep finds nothing: refunded exactly once.
    expect(await staleVideoSweep.runOnce()).toMatchObject({ importStale: 0, stuckFailed: 0 });
    expect(mockRefundIngest).toHaveBeenCalledTimes(1);

    // The import that was only slow arrives: its progress write cannot revive the row,
    // its completion goes through under the #19 R1 rule (keep completed, keep the refund, warn).
    await memoryImport(A, 'processing');
    expect(rows.get(A)?.processingStatus).toBe('failed');
    await memoryImport(A, 'completed');

    expect(rows.get(A)?.processingStatus).toBe('completed');
    expect(job).toMatchObject({ status: 'completed', videosCompleted: 1, videosFailed: 0 });
    expect(refunded).toEqual(new Set([A]));
    expect(mockRefundIngest).toHaveBeenCalledTimes(1);
    expect(Number(job.creditedUsdMicros)).toBe(200_000);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(`Late import after a final failure: video ${A}, ingest job job-1`));
  });

  it('the captions path: a video at its 90% captions message is swept at 30 minutes, one at 50% is not', async () => {
    seed([A, B], 'job-1');
    job.videosAccepted = 2;
    // cloud-vm-processor.py captions path: processing / captions / 50, then 90 after the upload.
    await (subscriber as unknown as { handleMessage(m: unknown): Promise<void> }).handleMessage({
      data: Buffer.from(JSON.stringify({ video_id: A, status: 'processing', progress_percent: 90, current_stage: 'captions' })), ack: jest.fn(),
    });
    await (subscriber as unknown as { handleMessage(m: unknown): Promise<void> }).handleMessage({
      data: Buffer.from(JSON.stringify({ video_id: B, status: 'processing', progress_percent: 50, current_stage: 'captions' })), ack: jest.fn(),
    });
    (rows.get(A) as Row).processingLastUpdated = minutesAgo(31);
    (rows.get(B) as Row).processingLastUpdated = minutesAgo(40);

    expect(await staleVideoSweep.runOnce()).toMatchObject({ importStale: 1, stuckFailed: 0 });
    expect(rows.get(A)?.processingStatus).toBe('failed');
    expect(rows.get(B)?.processingStatus).toBe('processing');
    expect(refunded).toEqual(new Set([A]));
  });

  it('a video still transcribing, or transcribed only minutes ago, is untouched', async () => {
    seed([A, B], 'job-1');
    job.videosAccepted = 2;
    await transcriptor(A, 'processing', 'transcription');
    (rows.get(A) as Row).processingLastUpdated = minutesAgo(40);
    await transcriptor(B, 'processing', 'transcription_completed');
    (rows.get(B) as Row).processingLastUpdated = minutesAgo(20);

    expect(await staleVideoSweep.runOnce()).toMatchObject({ importStale: 0, stuckFailed: 0 });
    expect(rows.get(A)?.processingStatus).toBe('processing');
    expect(rows.get(B)?.processingStatus).toBe('processing');
    expect(mockRefundIngest).not.toHaveBeenCalled();
    expect(job.status).toBe('processing');
  });
});

describe('#34 R22: which attempt a final video failure belongs to', () => {
  beforeEach(() => {
    seed([A], 'job-1');
    job.videosAccepted = 1;
  });

  it('a failure older than the video\'s ingest job (an earlier attempt) changes nothing', async () => {
    const before = new Date(job.createdAt.getTime() - 1_000).toISOString();
    await transcriptor(A, 'failed', 'error', 'old attempt', true, before);
    await memoryImport(A, 'failed', 'old import', before);
    expect(rows.get(A)?.processingStatus).toBe('processing');
    expect(mockRefundIngest).not.toHaveBeenCalled();
    expect(job.videosFailed).toBe(0);
  });

  it('a failure without a timestamp still fails the video but refunds nothing, and warns refund_unattributed', async () => {
    await transcriptor(A, 'failed', 'error', 'no stamp', true, null);
    expect(rows.get(A)?.processingStatus).toBe('failed');
    expect(job).toMatchObject({ status: 'failed', videosFailed: 1 });
    expect(mockRefundIngest).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith('refund_unattributed', expect.objectContaining({ kind: 'video', resourceId: A }));
  });

  it('the same for the memory import\'s own failure without a timestamp', async () => {
    await memoryImport(A, 'failed', 'no stamp', '');
    expect(rows.get(A)?.processingStatus).toBe('failed');
    expect(mockRefundIngest).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith('refund_unattributed', expect.objectContaining({ kind: 'video', resourceId: A }));
  });

  it('a second final failure report is a no-op: one refund', async () => {
    await transcriptor(A, 'failed', 'error', 'first', true);
    await transcriptor(A, 'failed', 'error', 'again', true);
    await memoryImport(A, 'failed', 'and again');
    expect(mockRefundIngest).toHaveBeenCalledTimes(1);
  });

  it('a completed video is never failed', async () => {
    await memoryImport(A, 'completed');
    await transcriptor(A, 'failed', 'error', 'late', true);
    await memoryImport(A, 'failed', 'late');
    expect(rows.get(A)?.processingStatus).toBe('completed');
    expect(mockRefundIngest).not.toHaveBeenCalled();
  });
});
