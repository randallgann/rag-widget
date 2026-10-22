import { describe, it, expect, jest } from '@jest/globals';

/**
 * TC2 scripts/talks/ingest.ts (TALKS_COLLECTION_PLAN.md §10.2, §10.5) against a fake /v1:
 * videos already in the collection (the TC0 pilot) are skipped; the dry run prices each
 * conference and charges nothing; --apply runs one job per conference in CSV order, each polled to
 * completion before the next, with no prompt; it stops on insufficient funds, a refused job or a
 * failed job; --conference narrows it; the API key is never printed.
 */

import { Http, MAX_VIDEOS_PER_JOB, Options, parseArgs, planBatches, run, v1Client } from '../../../../scripts/talks/ingest';
import { toCsv, TalkRow } from '../../../../src/scripts/talks/csv';

const COLLECTION = '4282d397-a7f1-4e9f-bd3a-cdb4fc81887f';
const KEY = 'llmx_live_SECRETSECRETSECRET';
const id = (prefix: string, i: number) => `${prefix}${String(i).padStart(11 - prefix.length, '0')}`;
const row = (youtubeId: string, slug: string, overrides: Partial<TalkRow> = {}): TalkRow => ({
  youtube_id: youtubeId, selected: true, reason: '', conference: slug.toUpperCase(), conference_slug: slug, year: 2026, event_label: '',
  title: 't', speakers: [], url: `https://www.youtube.com/watch?v=${youtubeId}`, published_at: '', duration_seconds: 1200, views: 1, ...overrides,
});

// 2 pycon (one already ingested by the pilot), 2 kubecon, 1 not selected.
const PILOT = id('pilot', 1);
const ROWS = [
  row(PILOT, 'pycon-us'), row(id('py', 2), 'pycon-us'),
  row(id('kube', 1), 'kubecon-eu'), row(id('kube', 2), 'kubecon-eu'),
  row(id('skip', 1), 'kubecon-eu', { selected: false, reason: 'below_take' }),
];
const CSV = toCsv(ROWS);

/** A fake /v1 that records every call; jobs complete on their second poll. */
function fakeV1(opts: { funds?: (urls: string[]) => boolean; acceptStatus?: number; finalStatus?: string } = {}) {
  const calls: Array<{ method: string; path: string; body?: unknown; headers?: Record<string, string> }> = [];
  const jobs = new Map<string, { polls: number; urls: string[] }>();
  let n = 0;
  const http: Http = async (method, path, body, headers) => {
    calls.push({ method, path, body, headers });
    if (method === 'GET' && path.startsWith(`/channels/${COLLECTION}/sources`)) {
      const ingested = [PILOT, ...[...jobs.values()].flatMap(j => j.urls.map(u => u.split('v=')[1]))];
      return { status: 200, body: { data: ingested.map(v => ({ youtube_video_id: v, transcript_source: v.startsWith('kube') ? 'whisper' : 'captions' })), pagination: { has_more: false, next_cursor: null } } };
    }
    if (method === 'POST' && path === '/quote') {
      const urls = (body as { urls: string[] }).urls;
      return { status: 200, body: { quote_id: `q${++n}`, videos_accepted: urls.length, billed_minutes: urls.length * 20, price_usd: (urls.length * 0.2).toFixed(2), price_usd_micros: urls.length * 200_000, sufficient_funds: opts.funds ? opts.funds(urls) : true, wallet_usd: '10.00' } };
    }
    if (method === 'POST' && path === `/collections/${COLLECTION}/sources`) {
      if (opts.acceptStatus && opts.acceptStatus !== 202) return { status: opts.acceptStatus, body: { title: 'Payment required', detail: 'Insufficient balance' } };
      const jobId = `job-${jobs.size + 1}`;
      jobs.set(jobId, { polls: 0, urls: (body as { urls: string[] }).urls });
      return { status: 202, body: { job_id: jobId, status: 'queued' } };
    }
    if (method === 'GET' && path.startsWith('/jobs/')) {
      const job = jobs.get(path.split('/')[2])!;
      job.polls += 1;
      const done = job.polls >= 2;
      return { status: 200, body: { status: done ? (opts.finalStatus ?? 'completed') : 'processing', videos: { completed: done ? job.urls.length : 0, failed: 0, rejected: 0 }, credited_usd: '0.00', error: opts.finalStatus === 'failed' ? 'worker crashed' : null } };
    }
    return { status: 404, body: { title: 'Not found' } };
  };
  return { http, calls, jobs };
}

const options = (overrides: Partial<Options> = {}): Options => ({
  csv: 'talks.csv', collection: COLLECTION, apply: false, base: 'https://example.invalid/v1', keyFile: '/unused', pollSeconds: 0, ...overrides,
});
const io = () => {
  const lines: string[] = [];
  return { lines, io: { log: (l: string) => { lines.push(l); }, sleep: jest.fn(async () => undefined) } };
};

describe('planBatches', () => {
  it('skips what the collection already has and unselected rows; one batch per conference in CSV order', () => {
    const { batches, skipped } = planBatches(ROWS, new Set([PILOT]));
    expect(skipped).toBe(1);
    expect(batches.map(b => [b.slug, b.rows.map(r => r.youtube_id)])).toEqual([
      ['pycon-us', [id('py', 2)]],
      ['kubecon-eu', [id('kube', 1), id('kube', 2)]],
    ]);
  });

  it('--conference narrows to one source; a source over 500 talks is split into jobs of at most 500', () => {
    expect(planBatches(ROWS, new Set(), 'kubecon-eu').batches.map(b => b.slug)).toEqual(['kubecon-eu']);
    const many = Array.from({ length: MAX_VIDEOS_PER_JOB + 3 }, (_, i) => row(id('m', i), 'big'));
    expect(planBatches(many, new Set()).batches.map(b => b.rows.length)).toEqual([500, 3]);
  });
});

describe('the dry run', () => {
  it('prices each conference and the total, with the proxy estimate, and charges nothing', async () => {
    const { http, calls } = fakeV1();
    const out = io();
    expect(await run(options(), http, out.io, () => CSV)).toBe(0);
    expect(out.lines[0]).toMatch(/^DRY RUN collection .*: 3 talks to ingest in 2 job\(s\); 1 already in the collection, skipped$/);
    expect(out.lines.find(l => l.includes('pycon-us:'))).toMatch(/1 talks, 20 min, billed 20 min, \$0\.20, .* proxy ≈6–10 MB/);
    expect(out.lines.find(l => l.startsWith('TOTAL'))).toMatch(/3 talks, 60 min, billed 60 min, \$0\.60; wallet \$10\.00; proxy ≈0\.02–0\.03 GB/);
    expect(calls.some(c => c.path === `/collections/${COLLECTION}/sources`)).toBe(false);
    expect(out.lines).toContain('Nothing was charged. Add --apply to ingest.');
  });

  it('a rerun after everything is in the collection has nothing to do', async () => {
    const { http, calls } = fakeV1();
    const out = io();
    await run(options({ apply: true }), http, out.io, () => CSV);
    calls.length = 0;
    const again = io();
    expect(await run(options({ apply: true }), http, again.io, () => CSV)).toBe(0);
    expect(again.lines[0]).toMatch(/0 talks to ingest in 0 job\(s\); 4 already in the collection, skipped/);
    expect(calls.filter(c => c.method === 'POST')).toEqual([]);
  });
});

describe('--apply', () => {
  it('runs one job per conference in order, each accepted at its quote and polled to completion before the next', async () => {
    const { http, calls, jobs } = fakeV1();
    const out = io();
    expect(await run(options({ apply: true }), http, out.io, () => CSV)).toBe(0);
    const posts = calls.filter(c => c.method === 'POST' && c.path.endsWith('/sources'));
    expect(posts.map(p => (p.body as { urls: string[] }).urls.length)).toEqual([1, 2]);
    expect(posts[0].body).toMatchObject({ quality: 'standard', quote_id: 'q1' });
    expect(posts[0].headers).toEqual({ 'Idempotency-Key': 'talks-pycon-us-q1' });
    // the second job is accepted only after the first finished polling
    const order = calls.map(c => `${c.method} ${c.path}`);
    expect(order.indexOf(`POST /collections/${COLLECTION}/sources`, order.indexOf('GET /jobs/job-1') + 1)).toBeGreaterThan(order.lastIndexOf('GET /jobs/job-1'));
    expect(jobs.size).toBe(2);
    expect(out.lines.find(l => /pycon-us: job job-1 completed/.test(l))).toMatch(/transcripts captions 1, whisper 0/);
    expect(out.lines.find(l => /kubecon-eu: job job-2 completed/.test(l))).toMatch(/transcripts captions 0, whisper 2/);
    expect(out.lines.at(-1)).toMatch(/^Done\./);
  });

  it('stops before a conference whose quote is short of funds; nothing is accepted for it', async () => {
    const { http, calls } = fakeV1({ funds: urls => urls.length < 2 });
    const out = io();
    expect(await run(options({ apply: true }), http, out.io, () => CSV)).toBe(1);
    expect(calls.filter(c => c.method === 'POST' && c.path.endsWith('/sources'))).toHaveLength(1);
    expect(out.lines.at(-1)).toMatch(/^STOPPED before kubecon-eu: sufficient_funds is false/);
  });

  it('stops when a job is refused (402), and when a job fails; never retries', async () => {
    const refused = io();
    expect(await run(options({ apply: true }), fakeV1({ acceptStatus: 402 }).http, refused.io, () => CSV)).toBe(1);
    expect(refused.lines.at(-1)).toMatch(/^STOPPED at pycon-us: the job was refused, HTTP 402 Insufficient balance/);

    const failing = fakeV1({ finalStatus: 'failed' });
    const failed = io();
    expect(await run(options({ apply: true }), failing.http, failed.io, () => CSV)).toBe(1);
    expect(failed.lines.at(-1)).toMatch(/^STOPPED: job job-1 failed \(worker crashed\)\. Not retried\./);
    expect(failing.jobs.size).toBe(1);
  });

  it('--conference runs only that source', async () => {
    const { http, jobs } = fakeV1();
    expect(await run(options({ apply: true, conference: 'kubecon-eu' }), http, io().io, () => CSV)).toBe(0);
    expect([...jobs.values()].map(j => j.urls.length)).toEqual([2]);
  });
});

describe('args and the key', () => {
  it('parses the options, with the documented defaults', () => {
    expect(parseArgs(['node', 'x'])).toBeNull();
    expect(parseArgs(['node', 'x', '--csv', 'a.csv', '--collection', COLLECTION])).toMatchObject({
      apply: false, base: 'https://llmexpert.io/v1', pollSeconds: 15, keyFile: expect.stringMatching(/llmx-pilot\/\.talks-key$/),
    });
  });

  it('the key is sent as X-API-Key and scrubbed from anything the server echoes back', async () => {
    const fetchImpl = jest.fn<typeof fetch>(async () => new Response(JSON.stringify({ detail: `bad key ${KEY}` }), { status: 401 }));
    const res = await v1Client('https://example.invalid/v1', KEY, fetchImpl)('GET', '/usage');
    expect((fetchImpl.mock.calls[0][1] as RequestInit).headers).toMatchObject({ 'X-API-Key': KEY });
    expect(JSON.stringify(res.body)).not.toContain(KEY);
    expect(res.body.detail).toBe('bad key [key]');
  });
});

describe('what is priced and ingested (review MF1)', () => {
  it('the dry-run quote also uses the canonical watch URL of the validated id, never the CSV url', async () => {
    const reviewed = id('review', 2);
    const { http, calls } = fakeV1();
    await run(options(), http, io().io, () => toCsv([row(reviewed, 'pycon-us', { url: 'https://www.youtube.com/playlist?list=PLnotreviewed' })]));
    const quotes = calls.filter(c => c.path === '/quote');
    expect(quotes.map(c => (c.body as { urls: string[] }).urls)).toEqual([[`https://www.youtube.com/watch?v=${reviewed}`]]);
  });
});
