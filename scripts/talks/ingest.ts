/**
 * Ingest the reviewed Conference Talks CSV into the talks collection (TC2;
 * TALKS_COLLECTION_PLAN.md §10.2, §10.5). Runs on the lead's machine against the live /v1 API, like
 * TC0. DRY RUN by default.
 *
 *   npx ts-node scripts/talks/ingest.ts --csv docs/talks/2026.csv --collection <id>             # dry run
 *   npx ts-node scripts/talks/ingest.ts --csv docs/talks/2026.csv --collection <id> --apply     # every conference
 *   npx ts-node scripts/talks/ingest.ts … --apply --conference pycon-us                         # one conference (rerun / partial)
 *   options: --base https://llmexpert.io/v1  --key-file ~/llmx-pilot/.talks-key  --poll-seconds 15
 *
 * - The API key is read from --key-file, sent as X-API-Key, and NEVER printed (errors are scrubbed).
 * - Videos already in the collection (the TC0 pilot 20, any earlier batch) are skipped, so a rerun
 *   never re-ingests (a hard stop) and never pays twice.
 * - Dry run: per conference the talks, minutes, the exact quote (billed minutes, price,
 *   sufficient_funds) and the proxy estimate at the TC0 measurement (0.30 MB/min; 9.5 MB per talk
 *   as the high case), and the totals.
 * - Every priced and ingested URL is built from the row's validated youtube_id (watchUrl); the
 *   CSV's url column is never sent.
 * - --apply: one add-sources job per conference (≤500 videos each; explicit video URLs are never
 *   filtered), standard quality, in CSV (§3) order, each accepted at its quote and polled to
 *   completion before the next, with no pause or prompt between conferences (§10.5). It prints
 *   each job's counts and its captions/whisper mix. It STOPS on sufficient_funds false, a 402, or
 *   a failed job, and never retries a paid job by itself.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { parseTalksCsv, TalkRow } from '../../src/scripts/talks/csv';

export const MB_PER_MINUTE = 0.30;
export const MB_PER_TALK_HIGH = 9.5;
export const MAX_VIDEOS_PER_JOB = 500;

export interface HttpResponse { status: number; body: any } // eslint-disable-line @typescript-eslint/no-explicit-any
export type Http = (method: 'GET' | 'POST', pathAndQuery: string, body?: unknown, headers?: Record<string, string>) => Promise<HttpResponse>;

export interface Options {
  csv: string;
  collection: string;
  apply: boolean;
  conference?: string;
  base: string;
  keyFile: string;
  pollSeconds: number;
}

export const USAGE = 'usage: npx ts-node scripts/talks/ingest.ts --csv <talks.csv> --collection <id> [--apply] [--conference <slug>] [--base <url>] [--key-file <path>] [--poll-seconds <n>]';

export function parseArgs(argv: string[]): Options | null {
  const arg = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const csv = arg('--csv');
  const collection = arg('--collection');
  if (!csv || !collection) return null;
  return {
    csv,
    collection,
    apply: argv.includes('--apply'),
    conference: arg('--conference'),
    base: (arg('--base') || 'https://llmexpert.io/v1').replace(/\/$/, ''),
    keyFile: arg('--key-file') || path.join(os.homedir(), 'llmx-pilot', '.talks-key'),
    pollSeconds: Number(arg('--poll-seconds')) || 15,
  };
}

/** A /v1 client holding the key; nothing it returns or throws contains the key. */
export function v1Client(base: string, key: string, fetchImpl: typeof fetch = fetch): Http {
  return async (method, pathAndQuery, body, headers = {}) => {
    const response = await fetchImpl(`${base}${pathAndQuery}`, {
      method,
      headers: { 'X-API-Key': key, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    let parsed: unknown = null;
    try { parsed = text ? JSON.parse(text.split(key).join('[key]')) : null; } catch { parsed = { detail: text.slice(0, 300).split(key).join('[key]') }; }
    return { status: response.status, body: parsed };
  };
}

/** Every youtube id already in the collection (all pages). */
export async function existingVideoIds(http: Http, collection: string): Promise<Set<string>> {
  const ids = new Set<string>();
  let cursor: string | null = null;
  do {
    const query: string = `?type=video&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const res = await http('GET', `/channels/${collection}/sources${query}`);
    if (res.status !== 200) throw new Error(`listing the collection's sources failed: HTTP ${res.status} ${problem(res)}`);
    for (const source of res.body?.data ?? []) if (source.youtube_video_id) ids.add(source.youtube_video_id);
    cursor = res.body?.pagination?.has_more ? res.body.pagination.next_cursor : null;
  } while (cursor);
  return ids;
}

function problem(res: HttpResponse): string {
  return String(res.body?.detail || res.body?.title || res.body?.message || '').slice(0, 300);
}

export interface Batch { slug: string; conference: string; rows: TalkRow[] }

/** Selected rows not yet in the collection, grouped by conference in CSV order, ≤500 per batch. */
export function planBatches(rows: TalkRow[], existing: Set<string>, conference?: string): { batches: Batch[]; skipped: number } {
  const order: string[] = [];
  const bySlug = new Map<string, TalkRow[]>();
  let skipped = 0;
  for (const row of rows) {
    if (!row.selected || (conference && row.conference_slug !== conference)) continue;
    if (existing.has(row.youtube_id)) { skipped += 1; continue; }
    if (!bySlug.has(row.conference_slug)) { bySlug.set(row.conference_slug, []); order.push(row.conference_slug); }
    bySlug.get(row.conference_slug)!.push(row);
  }
  const batches: Batch[] = [];
  for (const slug of order) {
    const list = bySlug.get(slug)!;
    for (let i = 0; i < list.length; i += MAX_VIDEOS_PER_JOB) {
      batches.push({ slug, conference: list[0].conference, rows: list.slice(i, i + MAX_VIDEOS_PER_JOB) });
    }
  }
  return { batches, skipped };
}

/**
 * The URL that is priced and ingested for a row: always the canonical watch URL built from its
 * validated 11-character youtube_id. The CSV's `url` column is for the human review only; it is
 * never sent, so an edited or mismatched URL (another video, a channel) can't change what is paid
 * for, or slip past the already-ingested skip.
 */
export const watchUrl = (youtubeId: string) => `https://www.youtube.com/watch?v=${youtubeId}`;

const minutes = (rows: TalkRow[]) => rows.reduce((sum, r) => sum + r.duration_seconds, 0) / 60;
export const proxyMb = (rows: TalkRow[]) => ({ low: minutes(rows) * MB_PER_MINUTE, high: rows.length * MB_PER_TALK_HIGH });

async function quote(http: Http, collection: string, batch: Batch) {
  const res = await http('POST', '/quote', { urls: batch.rows.map(r => watchUrl(r.youtube_id)), collection_id: collection, quality: 'standard' });
  if (res.status !== 200) throw new Error(`${batch.slug}: quote failed: HTTP ${res.status} ${problem(res)}`);
  return res.body as { quote_id: string; videos_accepted: number; billed_minutes: number; price_usd: string; price_usd_micros: number; sufficient_funds?: boolean; wallet_usd?: string };
}

export interface Io { log: (line: string) => void; sleep: (ms: number) => Promise<void> }

/** The run. Returns the exit code: 0 done, 1 stopped (funds, refusal, failed job, error), 2 bad input. */
export async function run(options: Options, http: Http, io: Io, readFile: (p: string) => string = p => fs.readFileSync(p, 'utf8')): Promise<number> {
  let rows: TalkRow[];
  try {
    rows = parseTalksCsv(readFile(options.csv));
  } catch (error: unknown) {
    io.log(`FAILED ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
  const existing = await existingVideoIds(http, options.collection);
  const { batches, skipped } = planBatches(rows, existing, options.conference);
  io.log(`${options.apply ? 'APPLY' : 'DRY RUN'} collection ${options.collection}: ${batches.reduce((n, b) => n + b.rows.length, 0)} talks to ingest in ${batches.length} job(s); ${skipped} already in the collection, skipped`);
  if (!batches.length) return 0;

  if (!options.apply) {
    let price = 0;
    let billed = 0;
    let wallet = '';
    let short = false;
    for (const batch of batches) {
      const q = await quote(http, options.collection, batch);
      const mb = proxyMb(batch.rows);
      price += q.price_usd_micros;
      billed += q.billed_minutes;
      wallet = q.wallet_usd ?? wallet;
      if (q.sufficient_funds === false) short = true;
      io.log(`  ${batch.slug}: ${batch.rows.length} talks, ${minutes(batch.rows).toFixed(0)} min, billed ${q.billed_minutes} min, $${q.price_usd}, accepted ${q.videos_accepted}, sufficient_funds ${q.sufficient_funds}; proxy ≈${mb.low.toFixed(0)}–${mb.high.toFixed(0)} MB`);
    }
    const all = batches.flatMap(b => b.rows);
    const mb = proxyMb(all);
    io.log(`TOTAL: ${all.length} talks, ${minutes(all).toFixed(0)} min, billed ${billed} min, $${(price / 1e6).toFixed(2)}; wallet $${wallet || '?'}${wallet && Number(wallet) * 1e6 < price ? ' — SHORT for the whole run' : ''}; proxy ≈${(mb.low / 1024).toFixed(2)}–${(mb.high / 1024).toFixed(2)} GB`);
    if (short) io.log('At least one conference is short of funds on its own. Credit the wallet before --apply.');
    io.log('Nothing was charged. Add --apply to ingest.');
    return 0;
  }

  for (const batch of batches) {
    const q = await quote(http, options.collection, batch);
    if (q.sufficient_funds === false) {
      io.log(`STOPPED before ${batch.slug}: sufficient_funds is false for $${q.price_usd} (wallet $${q.wallet_usd ?? '?'}). Nothing was charged for it.`);
      return 1;
    }
    const accepted = await http('POST', `/collections/${options.collection}/sources`,
      { urls: batch.rows.map(r => watchUrl(r.youtube_id)), quality: 'standard', quote_id: q.quote_id },
      { 'Idempotency-Key': `talks-${batch.slug}-${q.quote_id}` });
    if (accepted.status !== 202) {
      io.log(`STOPPED at ${batch.slug}: the job was refused, HTTP ${accepted.status} ${problem(accepted)}`);
      return 1;
    }
    const jobId = accepted.body.job_id as string;
    io.log(`  ${batch.slug}: job ${jobId} accepted, ${batch.rows.length} talks, $${q.price_usd}`);
    let job = accepted.body;
    while (!['completed', 'partial', 'failed'].includes(job.status)) {
      await io.sleep(options.pollSeconds * 1000);
      const res = await http('GET', `/jobs/${jobId}`);
      if (res.status !== 200) {
        io.log(`STOPPED: reading job ${jobId} failed, HTTP ${res.status} ${problem(res)}. The job keeps running; check it before rerunning.`);
        return 1;
      }
      job = res.body;
    }
    const mix = await transcriptMix(http, options.collection, new Set(batch.rows.map(r => r.youtube_id)));
    io.log(`  ${batch.slug}: job ${jobId} ${job.status}: completed ${job.videos?.completed ?? '?'}, failed ${job.videos?.failed ?? '?'}, rejected ${job.videos?.rejected ?? '?'}, credited $${job.credited_usd ?? '0.00'}; transcripts captions ${mix.captions}, whisper ${mix.whisper}`);
    if (job.status === 'failed') {
      io.log(`STOPPED: job ${jobId} failed${job.error ? ` (${String(job.error).slice(0, 200)})` : ''}. Not retried.`);
      return 1;
    }
  }
  io.log('Done. Run the metadata upsert next (dist/scripts/talks-metadata.js --apply).');
  return 0;
}

async function transcriptMix(http: Http, collection: string, ids: Set<string>): Promise<{ captions: number; whisper: number }> {
  const mix = { captions: 0, whisper: 0 };
  let cursor: string | null = null;
  do {
    const query: string = `?type=video&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const res = await http('GET', `/channels/${collection}/sources${query}`);
    if (res.status !== 200) return mix;
    for (const s of res.body?.data ?? []) {
      if (ids.has(s.youtube_video_id) && (s.transcript_source === 'captions' || s.transcript_source === 'whisper')) mix[s.transcript_source as 'captions' | 'whisper'] += 1;
    }
    cursor = res.body?.pagination?.has_more ? res.body.pagination.next_cursor : null;
  } while (cursor);
  return mix;
}

export async function main(argv: string[] = process.argv): Promise<number> {
  const options = parseArgs(argv);
  if (!options) {
    console.log(USAGE);
    return 2;
  }
  let key: string;
  try {
    key = fs.readFileSync(options.keyFile, 'utf8').trim();
  } catch {
    console.log(`cannot read the API key file ${options.keyFile}`);
    return 2;
  }
  if (!key) {
    console.log(`the API key file ${options.keyFile} is empty`);
    return 2;
  }
  const io: Io = { log: line => console.log(line.split(key).join('[key]')), sleep: ms => new Promise(r => setTimeout(r, ms)) };
  try {
    return await run(options, v1Client(options.base, key), io);
  } catch (error: unknown) {
    io.log(`FAILED ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (require.main === module) {
  main().then(code => process.exit(code));
}
