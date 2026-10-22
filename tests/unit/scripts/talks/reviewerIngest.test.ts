import { it, expect, jest } from '@jest/globals';

/**
 * The reviewer's TC2 repro (docs/review/tc2/01-reviewer-ingest.test.ts.txt): its fixture header and
 * review block, unchanged except that imports and constants only the fixture's other cases used are
 * dropped for lint (those cases are ingest.test.ts's own).
 *
 * TC2 scripts/talks/ingest.ts (TALKS_COLLECTION_PLAN.md §10.2, §10.5) against a fake /v1:
 * videos already in the collection (the TC0 pilot) are skipped; the dry run prices each
 * conference and charges nothing; --apply runs one job per conference in CSV order, each polled to
 * completion before the next, with no prompt; it stops on insufficient funds, a refused job or a
 * failed job; --conference narrows it; the API key is never printed.
 */

import { Http, Options, run } from '../../../../scripts/talks/ingest';
import { toCsv, TalkRow } from '../../../../src/scripts/talks/csv';

const COLLECTION = '4282d397-a7f1-4e9f-bd3a-cdb4fc81887f';
const id = (prefix: string, i: number) => `${prefix}${String(i).padStart(11 - prefix.length, '0')}`;
const row = (youtubeId: string, slug: string, overrides: Partial<TalkRow> = {}): TalkRow => ({
  youtube_id: youtubeId, selected: true, reason: '', conference: slug.toUpperCase(), conference_slug: slug, year: 2026, event_label: '',
  title: 't', speakers: [], url: `https://www.youtube.com/watch?v=${youtubeId}`, published_at: '', duration_seconds: 1200, views: 1, ...overrides,
});

const PILOT = id('pilot', 1);

/** A fake /v1 that records every call; jobs complete on their second poll. */
function fakeV1(opts: { funds?: (urls: string[]) => boolean; acceptStatus?: number; finalStatus?: string } = {}) {
  const calls: Array<{ method: string; path: string; body?: unknown; headers?: Record<string, string> }> = [];
  const jobs = new Map<string, { polls: number; urls: string[] }>();
  let n = 0;
  const http: Http = async (method, path, body, headers) => {
    calls.push({ method, path, body, headers });
    if (method === 'GET' && path.startsWith(`/channels/${COLLECTION}/sources`)) {
      const ingested = [PILOT, ...[...jobs.values()].flatMap(j => j.urls.map(u => u.split('v=')[1] ?? 'unknown0000'))];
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

it.each([`https://www.youtube.com/watch?v=${PILOT}`, 'https://www.youtube.com/@synthetic'])('review: pricing and ingestion use reviewed id, never CSV URL %s', async url => {
 const reviewed=id('review',1);const {http,calls}=fakeV1();
 expect(await run(options({apply:true}),http,io().io,()=>toCsv([row(reviewed,'pycon-us',{url})]))).toBe(0);
 const posts=calls.filter(c=>c.method==='POST');
 expect(posts.map(c=>(c.body as {urls:string[]}).urls)).toEqual([[`https://www.youtube.com/watch?v=${reviewed}`],[`https://www.youtube.com/watch?v=${reviewed}`]]);
});
