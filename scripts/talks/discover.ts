/**
 * The weekly talks loop's discovery step (TALKS_INGEST_AGENT §1.3 steps 1-2, P2; OPENRIG_COLLECTION R1/R2).
 * Laptop-only, read-only, no money: yt-dlp over public listings, and one read of the collection's /v1 sources.
 *
 *   npx ts-node scripts/talks/discover.ts --seeds docs/talks/seeds.yml --collection talks --out <candidates.csv>
 *     [--queries docs/talks/queries.yml] [--window-days N] [--key-file ~/llmx-pilot/.talks-key] [--base <url>]
 *     [--csv-dir docs/talks]
 *
 * For each active source of the collection:
 *   - playlist: `yt-dlp --flat-playlist -J <url>`;
 *   - channel:  the same over https://www.youtube.com/channel/<id>/videos;
 *   - query:    the same over a YouTube results URL with the "videos, uploaded this month" filter (sp=EgQIBBAB), first 50.
 *     yt-dlp has no `ytsearchdate:` any more and YouTube no longer sorts results by date (TALKS_INGEST_AGENT 1.7a).
 * A `verify: true` source that fails is reported and never fatal; any other source that fails makes the run INCOMPLETE
 * (exit 1, the CSV is still written). For a collection with queries, finding 0 videos across all queries is also
 * INCOMPLETE: a silent change to YouTube's search parameter must be seen, not swallowed (1.7a).
 *
 * Window: flat entries carry no upload_date. `youtubetab:approximate_date` gives a coarse one ("1 year ago"); an entry
 * whose approximate date is more than a month before the window is dropped on it, and every other entry is confirmed
 * with one dated per-video call (`yt-dlp -J --no-playlist <watch url>`), counted separately.
 * Dedupe: ids already in the collection (/v1 sources, as ingest.ts reads them), or found by an earlier source of this
 * run; for a curated collection also any id in docs/talks/*.csv (OPENRIG R2: policy all uses its own sources only).
 * Ids are dropped before any dated call, so known talks cost nothing. A dated call that fails with YouTube's own
 * "unavailable" answer writes an unavailable row; any other failure keeps the row with date_confirmed no and ends the
 * run "INCOMPLETE: N unconfirmed" (exit 1; 1.7b).
 * Filters: curated: unavailable, short (<10 min), keynote, highlight (§6 Q5), and band (outside 15-60 min, §1.4);
 * all: unavailable only. Filtered rows are written with selected=false and the reason, so a review can override.
 */
import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { HIGHLIGHT, KEYNOTE, MIN_TALK_SECONDS } from '../../src/scripts/talks/curate';
import { parseCsvRecords, TALK_CSV_COLUMNS } from '../../src/scripts/talks/csv';
import { existingVideoIds, v1Client } from './ingest';
import { parseQueries, parseSeeds, SeedCollection, seedCollection } from './seeds';

export const BAND_MIN_SECONDS = 15 * 60;
export const BAND_MAX_SECONDS = 60 * 60;
export const QUERY_RESULTS = 50;
/** YouTube's search filter "Type: Video, Upload date: This month". */
export const SEARCH_FILTER_THIS_MONTH_VIDEOS = 'EgQIBBAB';
/**
 * YouTube's own answer that a video cannot be watched: such a dated call is a real `unavailable` row. Any other
 * failure (network, timeout, a bot check, no JSON) is a transient step failure: no row, and the run is INCOMPLETE
 * (TALKS_INGEST_AGENT §1.3: a failed step parks the row).
 */
export const YOUTUBE_UNAVAILABLE = /Video unavailable|Private video|has been removed|members[- ]only|Join this channel|age[- ]restricted|confirm your age|not available in your country/i;

/** How far before the window an approximate date still earns a dated call ("1 month ago" is coarse). */
export const APPROX_SLACK_DAYS = 31;
const DAY = 86_400_000;

export const CANDIDATE_COLUMNS = [...TALK_CSV_COLUMNS, 'source', 'views_per_day', 'date_confirmed', 'channel', 'channel_id'] as const;
export type Reason = '' | 'unavailable' | 'short' | 'keynote' | 'highlight' | 'band';

/** Runs yt-dlp with these arguments and returns its parsed JSON (-J). Throws on failure. */
export type YtDlp = (args: string[]) => Promise<unknown>;

export const searchUrl = (query: string) =>
  `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=${SEARCH_FILTER_THIS_MONTH_VIDEOS}`;
export const channelVideosUrl = (channelId: string) => `https://www.youtube.com/channel/${channelId}/videos`;
export const watchUrl = (id: string) => `https://www.youtube.com/watch?v=${id}`;

export interface Source {
  kind: 'playlist' | 'channel' | 'query';
  /** The playlist id, channel id, or query text: the `source` column. */
  id: string;
  label: string;
  url: string;
  verify: boolean;
  conference: string;
  conference_slug: string;
  year: number | null;
}

export function sourcesOf(collection: SeedCollection, queries: string[]): Source[] {
  return [
    ...collection.playlists.filter(p => p.active).map((p): Source => ({
      kind: 'playlist', id: p.playlistId, label: p.label, url: p.url, verify: p.verify,
      conference: p.label, conference_slug: p.slug, year: p.year,
    })),
    ...collection.channels.filter(c => c.active).map((c): Source => ({
      kind: 'channel', id: c.channelId, label: c.label, url: channelVideosUrl(c.channelId), verify: c.verify,
      conference: '', conference_slug: '', year: null,
    })),
    ...queries.map((q): Source => ({
      kind: 'query', id: q, label: `query "${q}"`, url: searchUrl(q), verify: false, conference: '', conference_slug: '', year: null,
    })),
  ];
}

export interface FlatEntry { id: string; title: string; duration: number | null; views: number | null; approx: number | null }

type Obj = Record<string, unknown>;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The video entries of a flat listing (playlists, channels and shelves in a search result are skipped). */
export function flatEntries(listing: unknown): FlatEntry[] {
  const entries = (listing as Obj | null)?.entries;
  if (!Array.isArray(entries)) throw new Error('yt-dlp returned no entries list');
  const out: FlatEntry[] = [];
  for (const raw of entries) {
    const e = (raw ?? {}) as Obj;
    const id = typeof e.id === 'string' ? e.id : '';
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) continue;
    if (typeof e.ie_key === 'string' && e.ie_key !== 'Youtube') continue; // a playlist or channel shelf in a search
    out.push({ id, title: String(e.title ?? ''), duration: num(e.duration), views: num(e.view_count), approx: num(e.timestamp) });
  }
  return out;
}

export interface DatedVideo { publishedAt: string; duration: number | null; views: number | null; available: boolean; channel: string; channelId: string }

/** The facts of one video from a full `yt-dlp -J` read. */
export function datedVideo(info: unknown): DatedVideo {
  const i = (info ?? {}) as Obj;
  const d = typeof i.upload_date === 'string' && /^\d{8}$/.test(i.upload_date) ? i.upload_date : '';
  const ts = num(i.timestamp);
  const publishedAt = ts !== null ? new Date(ts * 1000).toISOString().replace('.000Z', 'Z')
    : d ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T00:00:00Z` : '';
  const availability = typeof i.availability === 'string' ? i.availability : 'public';
  const live = typeof i.live_status === 'string' ? i.live_status : 'not_live';
  return {
    publishedAt,
    duration: num(i.duration),
    views: num(i.view_count),
    available: Boolean(publishedAt) && ['public', 'unlisted'].includes(availability) && !['is_live', 'is_upcoming'].includes(live),
    channel: typeof i.channel === 'string' ? i.channel : typeof i.uploader === 'string' ? i.uploader : '',
    channelId: typeof i.channel_id === 'string' ? i.channel_id : '',
  };
}

export interface Candidate {
  youtube_id: string;
  selected: '' | 'false';
  reason: Reason;
  title: string;
  published_at: string;
  duration_seconds: number;
  views: number;
  views_per_day: number;
  /** yes: the dated call gave the date; no: it failed transiently (1.7b), the date is approximate or unknown; '': unavailable. */
  date_confirmed: 'yes' | 'no' | '';
  /** The uploader, from the dated call (TALKS_INGEST_AGENT 1.7c); empty when that call did not answer. */
  channel: string;
  channel_id: string;
  source: Source;
}

export function reasonOf(policy: SeedCollection['policy'], title: string, seconds: number, available: boolean): Reason {
  if (!available) return 'unavailable';
  if (policy === 'all') return '';
  if (seconds < MIN_TALK_SECONDS) return 'short';
  if (KEYNOTE.test(title)) return 'keynote';
  if (HIGHLIGHT.test(title)) return 'highlight';
  if (seconds < BAND_MIN_SECONDS || seconds > BAND_MAX_SECONDS) return 'band';
  return '';
}

export interface SourceCount {
  source: Source;
  found: number;
  known: number;
  outApprox: number;
  dated: number;
  /** Dated calls that failed for any reason other than YouTube's "unavailable": kept with date_confirmed no (1.7b). */
  datedFailed: number;
  outDated: number;
  filtered: number;
  candidates: number;
  error?: string;
}

export interface DiscoverResult { rows: Candidate[]; counts: SourceCount[]; problems: string[]; incomplete: boolean; unconfirmed: number }

export interface DiscoverDeps {
  ytdlp: YtDlp;
  known: Set<string>;
  now: number;
  log: (line: string) => void;
}

/**
 * Discover the collection's candidates. `known` holds every id to skip (the collection's sources and the CSVs);
 * ids found here are added to it, so the first source to list a video owns it.
 */
export async function discover(collection: SeedCollection, sources: Source[], windowDays: number, deps: DiscoverDeps): Promise<DiscoverResult> {
  const cutoff = deps.now - windowDays * DAY;
  const approxCutoff = cutoff - APPROX_SLACK_DAYS * DAY;
  const rows: Candidate[] = [];
  const counts: SourceCount[] = [];
  const problems: string[] = [];
  let incomplete = false;

  for (const source of sources) {
    const count: SourceCount = { source, found: 0, known: 0, outApprox: 0, dated: 0, datedFailed: 0, outDated: 0, filtered: 0, candidates: 0 };
    counts.push(count);
    let entries: FlatEntry[];
    try {
      const args = ['--flat-playlist', '-J', '--extractor-args', 'youtubetab:approximate_date'];
      if (source.kind === 'query') args.push('--playlist-end', String(QUERY_RESULTS));
      entries = flatEntries(await deps.ytdlp([...args, source.url]));
    } catch (error: unknown) {
      count.error = error instanceof Error ? error.message.split('\n')[0].slice(0, 200) : String(error);
      if (source.verify) {
        problems.push(`verify ${source.label} (${source.id}): not listed (${count.error}); a verify row is never fatal`);
      } else {
        problems.push(`${source.label} (${source.id}): not listed (${count.error})`);
        incomplete = true;
      }
      continue;
    }
    count.found = entries.length;
    for (const entry of entries) {
      if (deps.known.has(entry.id)) { count.known += 1; continue; }
      deps.known.add(entry.id);
      if (entry.approx !== null && entry.approx * 1000 < approxCutoff) { count.outApprox += 1; continue; }
      let video: DatedVideo;
      let confirmed: Candidate['date_confirmed'] = 'yes';
      count.dated += 1;
      try {
        video = datedVideo(await deps.ytdlp(['-J', '--skip-download', '--no-playlist', '--no-warnings', watchUrl(entry.id)]));
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        if (YOUTUBE_UNAVAILABLE.test(message)) {
          confirmed = '';
          video = { publishedAt: '', duration: entry.duration, views: entry.views, available: false, channel: '', channelId: '' };
        } else {
          // Transient (network, 429, timeout, an extractor error): never "unavailable". Kept, from the listing, with
          // the approximate date, and date_confirmed no; the run ends "INCOMPLETE: N unconfirmed" (1.7b).
          count.datedFailed += 1;
          confirmed = 'no';
          problems.push(`${source.label}: the dated call for ${entry.id} failed (${message.split('\n')[0].slice(0, 160)}); kept unconfirmed`);
          const approx = entry.approx !== null ? new Date(entry.approx * 1000).toISOString().replace('.000Z', 'Z') : '';
          video = { publishedAt: approx, duration: entry.duration, views: entry.views, available: true, channel: '', channelId: '' };
        }
      }
      if (confirmed === 'yes' && video.available && Date.parse(video.publishedAt) < cutoff) { count.outDated += 1; continue; }
      const seconds = video.duration ?? entry.duration ?? 0;
      const views = video.views ?? entry.views ?? 0;
      const reason = reasonOf(collection.policy, entry.title, seconds, video.available);
      const days = video.publishedAt ? Math.max(1, (deps.now - Date.parse(video.publishedAt)) / DAY) : 1;
      rows.push({
        youtube_id: entry.id, selected: reason ? 'false' : '', reason, title: entry.title, published_at: video.publishedAt,
        duration_seconds: Math.round(seconds), views, views_per_day: Math.round((views / days) * 10) / 10, date_confirmed: confirmed,
        channel: video.channel, channel_id: video.channelId, source,
      });
      if (reason) count.filtered += 1; else count.candidates += 1;
    }
    deps.log(countLine(count));
  }

  const queryCounts = counts.filter(c => c.source.kind === 'query');
  if (queryCounts.length && queryCounts.every(c => c.found === 0)) {
    problems.push(`queries found 0 videos across ${queryCounts.length} queries: YouTube's search parameter (sp=${SEARCH_FILTER_THIS_MONTH_VIDEOS}) may have changed; park the run`);
    incomplete = true;
  }
  return { rows, counts, problems, incomplete, unconfirmed: counts.reduce((n, c) => n + c.datedFailed, 0) };
}

export function countLine(c: SourceCount): string {
  const head = `${c.source.kind} ${c.source.label}`;
  if (c.error) return `${head}: FAILED ${c.error}`;
  return `${head}: found ${c.found}, known ${c.known}, outside the window ${c.outApprox + c.outDated} ` +
    `(${c.outApprox} by approximate date, ${c.outDated} after a dated call; ${c.dated} dated calls, ${c.datedFailed} unconfirmed), filtered ${c.filtered}, candidates ${c.candidates}`;
}

export function totalsLine(counts: SourceCount[]): string {
  const sum = (k: 'found' | 'known' | 'outApprox' | 'outDated' | 'dated' | 'datedFailed' | 'filtered' | 'candidates') => counts.reduce((n, c) => n + c[k], 0);
  return `TOTAL ${counts.length} sources (${counts.filter(c => c.error).length} failed): found ${sum('found')}, known ${sum('known')}, ` +
    `outside the window ${sum('outApprox') + sum('outDated')} (${sum('outApprox')} approximate, ${sum('outDated')} dated), ` +
    `dated calls ${sum('dated')} (${sum('datedFailed')} unconfirmed), filtered ${sum('filtered')}, candidates ${sum('candidates')}`;
}

const field = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** The candidate CSV: the 2026.csv columns, then `source`, `views_per_day`, `date_confirmed`, `channel` and `channel_id`. Candidates first, by views per day. */
export function toCandidateCsv(rows: Candidate[]): string {
  const ordered = [...rows].sort((a, b) => Number(Boolean(a.reason)) - Number(Boolean(b.reason)) || b.views_per_day - a.views_per_day || a.youtube_id.localeCompare(b.youtube_id));
  const lines = [CANDIDATE_COLUMNS.join(',')];
  for (const r of ordered) {
    const values: Record<typeof CANDIDATE_COLUMNS[number], string> = {
      youtube_id: r.youtube_id, selected: r.selected, reason: r.reason,
      conference: r.source.conference, conference_slug: r.source.conference_slug, year: r.source.year === null ? '' : String(r.source.year),
      event_label: '', title: r.title, speakers: '', url: watchUrl(r.youtube_id), published_at: r.published_at,
      duration_seconds: String(r.duration_seconds), views: String(r.views), source: r.source.id, views_per_day: String(r.views_per_day), date_confirmed: r.date_confirmed,
      channel: r.channel, channel_id: r.channel_id,
    };
    lines.push(CANDIDATE_COLUMNS.map(c => field(values[c])).join(','));
  }
  return `${lines.join('\n')}\n`;
}

/** Every youtube_id in the CSVs of a directory (any file with a youtube_id column). */
export function csvVideoIds(dir: string, readDir: (d: string) => string[] = d => fs.readdirSync(d), readFile: (p: string) => string = p => fs.readFileSync(p, 'utf8')): Set<string> {
  const ids = new Set<string>();
  for (const name of readDir(dir).filter(n => n.endsWith('.csv')).sort()) {
    const [header, ...records] = parseCsvRecords(readFile(path.join(dir, name)).replace(/^\uFEFF/, ''));
    const col = header?.indexOf('youtube_id') ?? -1;
    if (col < 0) continue;
    for (const r of records) if (r[col]) ids.add(r[col].trim());
  }
  return ids;
}

export interface Options {
  seeds: string;
  collection: string;
  out: string;
  queries?: string;
  windowDays?: number;
  keyFile: string;
  base: string;
  csvDir: string;
}

export const USAGE = 'usage: npx ts-node scripts/talks/discover.ts --seeds <seeds.yml> --collection <name> --out <candidates.csv> ' +
  '[--queries <queries.yml>] [--window-days <n>] [--key-file <path>] [--base <url>] [--csv-dir <dir>]';

export function parseArgs(argv: string[]): Options | null {
  const arg = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const seeds = arg('--seeds');
  const collection = arg('--collection');
  const out = arg('--out');
  if (!seeds || !collection || !out) return null;
  const wd = arg('--window-days');
  if (wd !== undefined && !(Number.isInteger(Number(wd)) && Number(wd) > 0)) return null;
  return {
    seeds, collection, out,
    queries: arg('--queries'),
    windowDays: wd === undefined ? undefined : Number(wd),
    keyFile: arg('--key-file') || path.join(os.homedir(), 'llmx-pilot', '.talks-key'),
    base: (arg('--base') || 'https://llmexpert.io/v1').replace(/\/$/, ''),
    csvDir: arg('--csv-dir') || 'docs/talks',
  };
}

/** The real yt-dlp: JSON on stdout; a non-zero exit is an error carrying its last stderr line. */
export const ytdlpProcess: YtDlp = args => new Promise((resolve, reject) => {
  execFile('yt-dlp', ['--no-progress', '--ignore-no-formats-error', ...args], { maxBuffer: 256 * 1024 * 1024, timeout: 300_000 }, (error, stdout, stderr) => {
    if (error) {
      const last = String(stderr).trim().split('\n').filter(l => /ERROR/.test(l)).pop() || error.message;
      reject(new Error(last.slice(0, 300)));
      return;
    }
    try { resolve(JSON.parse(stdout)); } catch { reject(new Error('yt-dlp printed no JSON')); }
  });
});

export interface MainDeps {
  ytdlp: YtDlp;
  readFile: (p: string) => string;
  writeFile: (p: string, text: string) => void;
  /** The collection's /v1 youtube ids, read with the key file; the key never leaves this function. */
  collectionIds: (options: Options, collectionId: string) => Promise<Set<string>>;
  csvIds: (dir: string) => Set<string>;
  now: () => number;
  log: (line: string) => void;
}

const realDeps: MainDeps = {
  ytdlp: ytdlpProcess,
  readFile: p => fs.readFileSync(p, 'utf8'),
  writeFile: (p, text) => fs.writeFileSync(p, text),
  collectionIds: async (options, collectionId) => {
    const key = fs.readFileSync(options.keyFile, 'utf8').trim();
    if (!key) throw new Error(`the API key file ${options.keyFile} is empty`);
    try {
      return await existingVideoIds(v1Client(options.base, key), collectionId);
    } catch (error: unknown) {
      throw new Error((error instanceof Error ? error.message : String(error)).split(key).join('[key]'));
    }
  },
  csvIds: dir => csvVideoIds(dir),
  now: () => Date.now(),
  log: line => console.log(line),
};

/**
 * Exit codes: 0 DONE; 1 INCOMPLETE (the CSV is written; the last line is "INCOMPLETE: N unconfirmed[, M other
 * problem(s)]"): a non-verify source failed, queries found nothing, or N candidates are unconfirmed by a transient
 * dated-call failure (1.7b); 2 bad input. An incomplete run never prints DONE.
 */
export async function main(argv: string[] = process.argv, deps: MainDeps = realDeps): Promise<number> {
  const options = parseArgs(argv);
  if (!options) { deps.log(USAGE); return 2; }
  let collection: SeedCollection;
  let queries: string[] = [];
  try {
    collection = seedCollection(parseSeeds(deps.readFile(options.seeds)), options.collection);
    if (options.queries) queries = parseQueries(deps.readFile(options.queries));
  } catch (error: unknown) {
    deps.log(`FAILED ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
  const windowDays = options.windowDays ?? collection.windowDays;
  let known: Set<string>;
  try {
    const fromCollection = await deps.collectionIds(options, collection.id);
    // Dedupe per collection (1.7b; OPENRIG_COLLECTION R2): the talks CSVs are the curated collection's record, so they
    // count only for policy curated. A policy-all collection dedupes against its own /v1 sources alone: a talk in the
    // talks CSVs can still be a new upload there.
    const fromCsv = collection.policy === 'curated' ? deps.csvIds(options.csvDir) : new Set<string>();
    const csvNote = collection.policy === 'curated' ? `${fromCsv.size} ids in ${options.csvDir}/*.csv` : `the ${options.csvDir}/*.csv ids not used (policy all)`;
    deps.log(`collection ${collection.name} (${collection.policy}): ${fromCollection.size} videos in the collection, ${csvNote}; window ${windowDays} days`);
    known = new Set([...fromCollection, ...fromCsv]);
  } catch (error: unknown) {
    deps.log(`FAILED dedupe: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
  const sources = sourcesOf(collection, queries);
  const result = await discover(collection, sources, windowDays, { ytdlp: deps.ytdlp, known, now: deps.now(), log: deps.log });
  deps.writeFile(options.out, toCandidateCsv(result.rows));
  deps.log(totalsLine(result.counts));
  for (const p of result.problems) deps.log(`PROBLEM ${p}`);
  if (!result.incomplete && !result.unconfirmed) {
    deps.log(`DONE: wrote ${result.rows.length} rows to ${options.out}`);
    return 0;
  }
  deps.log(`wrote ${result.rows.length} rows to ${options.out}`);
  deps.log(`INCOMPLETE: ${result.unconfirmed} unconfirmed${result.incomplete ? `, ${result.problems.filter(p => !/kept unconfirmed$/.test(p)).length} other problem(s)` : ''}`);
  return 1;
}

if (require.main === module) {
  main().then(code => process.exit(code));
}
