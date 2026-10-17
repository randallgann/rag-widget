import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { Op } from 'sequelize';

/**
 * T2-P3 claim(): hit / wait / create against an in-memory transcript_cache whose fake
 * findOne evaluates the real WHERE (IN arrays, Op.or) and ORDER, and whose fake INSERT
 * ... ON CONFLICT and guarded UPDATE behave like Postgres.
 */

type Row = { id: string; youtubeId: string; quality: string; language: string; status: string; source: string | null;
  error: string | null; updatedAt: Date };
let rows: Row[] = [];
let nextId = 1;
let updateHook: ((where: Record<string, unknown>) => number | undefined) | null = null;

type Where = Record<string | symbol, unknown>;
function matches(row: Record<string, unknown>, where: Where): boolean {
  for (const key of Reflect.ownKeys(where)) {
    const cond = where[key as string];
    if (key === Op.or) {
      if (!(cond as Where[]).some(w => matches(row, w))) return false;
    } else if (Array.isArray(cond)) {
      if (!cond.includes(row[key as string])) return false;
    } else if (row[key as string] !== cond) {
      return false;
    }
  }
  return true;
}

const mockQuery = jest.fn((_sql: unknown, opts: unknown) => {
  const r = (opts as { replacements: { youtubeId: string; quality: string; language: string } }).replacements;
  if (rows.some(x => x.youtubeId === r.youtubeId && x.quality === r.quality && x.language === r.language)) return Promise.resolve([]);
  const row = { id: `row-${nextId++}`, ...r, status: 'processing', source: null, error: null, updatedAt: new Date(1000 + nextId) };
  rows.push(row);
  return Promise.resolve([{ id: row.id }]);
});
const mockTransaction = jest.fn((fn: unknown) => (fn as (t: string) => Promise<unknown>)('tx'));
jest.mock('../../../../src/config/db', () => ({
  __esModule: true,
  default: { query: (...a: unknown[]) => mockQuery(a[0], a[1]), transaction: (fn: unknown) => mockTransaction(fn) },
}));
jest.mock('../../../../src/config/environment', () => ({ __esModule: true, config: { gcp: { projectId: 'p' } } }));
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@google-cloud/storage', () => ({ Storage: jest.fn() }));
jest.mock('../../../../src/services/transcription/cacheImportQueue', () => ({ __esModule: true, cacheImportQueue: { enqueue: jest.fn() } }));
jest.mock('../../../../src/db/models/Video', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/db/models/IngestJob', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/db/models/TranscriptCache', () => ({
  __esModule: true,
  default: {
    findOne: (opts: { where: Where; order?: [string, string][] }) => {
      const hit = rows.filter(r => matches(r as unknown as Record<string, unknown>, opts.where));
      hit.sort((a, b) => (b.quality.localeCompare(a.quality)) || (b.updatedAt.getTime() - a.updatedAt.getTime()));
      if (opts.order) expect(opts.order).toEqual([['quality', 'DESC'], ['updatedAt', 'DESC']]);
      return Promise.resolve(hit[0] ? { ...hit[0] } : null);
    },
    update: (values: Partial<Row>, opts: { where: Where }) => {
      const forced = updateHook?.(opts.where);
      if (forced !== undefined) return Promise.resolve([forced]);
      const hit = rows.filter(r => matches(r as unknown as Record<string, unknown>, opts.where));
      hit.forEach(r => Object.assign(r, values));
      return Promise.resolve([hit.length]);
    },
  },
}));

import { transcriptCacheService } from '../../../../src/services/transcription/transcriptCacheService';
import type Video from '../../../../src/db/models/Video';

const YT = 'dQw4w9WgXcQ';
const video = { id: 'vid-1', youtubeId: YT } as unknown as Video;
const seed = (quality: string, status: string, over: Partial<Row> = {}) => {
  const row = { id: `${quality}-${status}`, youtubeId: YT, quality, language: 'en', status, source: null, error: null,
                updatedAt: new Date(500), ...over };
  rows.push(row);
  return row;
};
const claim = (quality: 'standard' | 'whisper', language = 'en') => transcriptCacheService.claim(video, quality, language);

beforeEach(() => {
  rows = [];
  nextId = 1;
  updateHook = null;
  jest.clearAllMocks();
});

describe('claim: hit / wait / create', () => {
  type Case = ['standard' | 'whisper', Array<[string, string, Partial<Row>?]>, string, string];
  it.each<Case>([
    // [request, seeded rows, expected kind, expected row id]
    ['standard', [], 'create', 'row-1'],
    ['standard', [['standard', 'completed']], 'hit', 'standard-completed'],
    ['standard', [['whisper', 'completed']], 'hit', 'whisper-completed'],
    ['standard', [['standard', 'completed'], ['whisper', 'completed']], 'hit', 'whisper-completed'],
    ['standard', [['standard', 'processing']], 'wait', 'standard-processing'],
    ['standard', [['whisper', 'processing']], 'wait', 'whisper-processing'],
    ['standard', [['standard', 'processing'], ['whisper', 'completed']], 'hit', 'whisper-completed'],
    ['whisper', [], 'create', 'row-1'],
    ['whisper', [['whisper', 'completed']], 'hit', 'whisper-completed'],
    ['whisper', [['standard', 'completed', { source: 'captions' }]], 'create', 'row-1'],
    ['whisper', [['standard', 'completed', { source: 'whisper' }]], 'hit', 'standard-completed'],
    ['whisper', [['standard', 'completed', { source: null }]], 'create', 'row-1'],
    ['whisper', [['whisper', 'processing']], 'wait', 'whisper-processing'],
    ['whisper', [['standard', 'processing']], 'create', 'row-1'],
    ['standard', [['standard', 'failed']], 'create', 'standard-failed'],
    ['whisper', [['whisper', 'failed'], ['standard', 'processing']], 'create', 'whisper-failed'],
  ])('%s with %j -> %s %s', async (quality, seeded, kind, rowId) => {
    for (const [q, st, over] of seeded) seed(q, st, over);
    const result = await claim(quality);
    expect(result.kind).toBe(kind);
    expect(result.row.id).toBe(rowId);
    if (kind === 'create') {
      expect(rows.find(r => r.id === rowId)?.status).toBe('processing');
    }
  });

  it('runs in one transaction', async () => {
    await claim('standard');
    expect(mockTransaction).toHaveBeenCalledTimes(1);
    expect(mockQuery.mock.calls[0][1]).toMatchObject({ transaction: 'tx' });
  });

  it('other languages and other videos never match', async () => {
    seed('standard', 'completed', { language: 'es' });
    seed('whisper', 'completed', { youtubeId: 'other-video' });
    expect((await claim('standard')).kind).toBe('create');
  });

  it('normalises the requested language through the one function', async () => {
    seed('standard', 'completed', { language: 'en-us' });
    expect((await claim('standard', ' EN-US ')).kind).toBe('hit');
    expect((await claim('whisper', 'not a language')).row.language).toBe('en');
  });

  it('a failed row is reset (error cleared) and claimed once; the second claimant waits', async () => {
    seed('standard', 'failed', { error: 'boom' });
    const first = await claim('standard');
    const second = await claim('standard');
    expect([first.kind, second.kind]).toEqual(['create', 'wait']);
    expect(rows[0]).toMatchObject({ status: 'processing', error: null });
  });

  it('losing the failed-row reset to a concurrent claim re-resolves to wait', async () => {
    const row = seed('standard', 'failed');
    updateHook = where => {
      if (where.status === 'failed') {
        row.status = 'processing';  // the other claimant's reset committed first
        updateHook = null;
        return 0;
      }
      return undefined;
    };
    const result = await claim('standard');
    expect(result).toMatchObject({ kind: 'wait', row: { id: row.id } });
  });

  it('losing the insert race to a creator that already completed resolves to hit', async () => {
    let first = true;
    mockQuery.mockImplementationOnce(() => {
      // Our INSERT conflicted: the winner's row exists and has just completed.
      if (first) { first = false; rows.push({ id: 'winner', youtubeId: YT, quality: 'standard', language: 'en', status: 'completed', source: 'captions', error: null, updatedAt: new Date() }); }
      return Promise.resolve([]);
    });
    expect(await claim('standard')).toMatchObject({ kind: 'hit', row: { id: 'winner' } });
  });

  it('gives up after repeated lost races instead of looping forever', async () => {
    seed('standard', 'failed');
    updateHook = () => 0;  // every reset is lost, and the row never changes
    await expect(claim('standard')).rejects.toThrow(/Could not claim/);
  });
});
