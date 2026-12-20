/**
 * select.ts: the weekly loop's select step (TALKS_INGEST_AGENT §1.3 steps 4-5, P3; rulings 1.7b, 1.7c). Laptop-only:
 * no key, no money, no ingest.
 *
 *   npx ts-node scripts/talks/select.ts --seeds docs/talks/seeds.yml --collection talks \
 *     --candidates <judged.csv> --out <selection.csv> --digest <digest.txt> --month-used-gb <owner's reading> \
 *     [--max-talks 40] [--max-gb 0.5] [--month-stop-gb 8] [--mb-per-min 0.45] [--usd-per-min 0.01] \
 *     [--floor 3] [--per-source-cap 15] [--allow-unconfirmed] [--meta-url <url>]
 *
 * Input: discover.ts's candidate CSV. For a curated collection the loop appends the judge's `score` (0-10) and
 * `judge_reason` (one sentence); `reason` stays the 2026.csv enum (1.7c). A policy-all collection has no judge columns.
 *
 * Curated: rows discover kept (selected '') are eligible unless the date is unconfirmed (1.7b, --allow-unconfirmed),
 * no conference can be named (1.7c), or the judge scored 0 (a hard zero). They are ranked by score, then views per day,
 * then youtube_id. A first pass takes up to --floor per conference (conferences in the order of their best talk), a
 * second the rest by rank; any one source gives at most --per-source-cap. The selection stops at the first cap
 * reached: --max-talks, the weekly GB estimate (--max-gb), or the month stop (--month-used-gb + estimate stays at or
 * under --month-stop-gb). Everything after a stop carries that cap as its skip reason.
 *
 * Policy all (OPENRIG R2/R3): no judge, oldest first, capped by the seeds row's weekly_cap {videos, minutes} (else
 * --max-talks) and the same GB caps; the output is the one-column ids CSV `ingest.ts --ids` reads.
 *
 * Conferences: a playlist candidate carries its seeds slug; its conference label becomes the live label when the
 * slug is known. A channel or query candidate is named by a live conference label in its title, else by the seeds
 * `events` entries (title regex and/or uploader channel_id); otherwise it is skipped "no event named", and the digest
 * groups those by uploader channel as seeds suggestions. A slug not in the live list is a new slug: flagged in the
 * review CSV and the digest, and under D1 it waits for the owner's word.
 *
 * Outputs: --out, the selection in exactly the 2026.csv columns (selected=true, reason ''), which parseTalksCsv reads
 * and which appends to 2026.csv as is; <out stem>-review.csv, one row per candidate with its outcome, score,
 * judge_reason, new_slug and uploader; --digest, the §1.7 digest text in its order.
 *
 * Exit codes: 0 written; 2 bad input (usage, seeds, a missing column or score), nothing written.
 */
import fs from 'fs';
import path from 'path';
import { parseCsvRecords, TalkRow, toCsv } from '../../src/scripts/talks/csv';
import { CANDIDATE_COLUMNS } from './discover';
import { parseSeeds, SeedCollection, seedCollection } from './seeds';

export const DEFAULTS = {
  maxTalks: 40, maxGb: 0.5, monthStopGb: 8, mbPerMin: 0.45, usdPerMin: 0.01, floor: 3, perSourceCap: 15,
  metaUrl: 'https://llmexpert.io/api/public/search/talks/meta',
};

/** A live conference: slug and display label (GET /api/public/search/talks/meta `conferences`). */
export interface Conference { slug: string; label: string }

export type Outcome = 'selected' | 'filtered' | 'unconfirmed date' | 'no event named' | 'judged 0' | 'per-source cap'
  | 'weekly talk cap' | 'weekly minutes cap' | 'weekly GB cap' | 'month GB stop';

export interface Judged {
  id: string;
  /** The candidate row as discover wrote it, by column name. */
  row: Record<string, string>;
  title: string;
  source: string;
  channel: string;
  channelId: string;
  publishedAt: string;
  minutes: number;
  viewsPerDay: number;
  confirmed: boolean;
  score: number | null;
  judgeReason: string;
  conference: string;
  slug: string;
  year: string;
  newSlug: boolean;
  outcome: Outcome | null;
}

export interface Caps {
  maxTalks: number;
  maxMinutes: number | null;
  maxGb: number;
  monthUsedGb: number;
  monthStopGb: number;
  mbPerMin: number;
  usdPerMin: number;
  floor: number;
  perSourceCap: number;
  allowUnconfirmed: boolean;
}

/** Billed minutes: whole minutes, rounded up per video. */
export const minutesOf = (seconds: number) => Math.ceil(Math.max(0, seconds) / 60);
export const gbOf = (minutes: number, mbPerMin: number) => (minutes * mbPerMin) / 1000;

const norm = (s: string) => ` ${s.normalize('NFKD').replace(/[\u2018\u2019`]/g, "'").toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
const yearIn = (title: string) => /\b(20\d\d)\b/.exec(title)?.[1] ?? '';

/**
 * The conference of a channel or query candidate: a live label in the title (longest first), else the first seeds
 * `events` entry that matches; null when nothing names one.
 */
export function resolveEvent(
  title: string, channelId: string, publishedAt: string, live: Conference[], events: SeedCollection['events'],
): { conference: string; slug: string; year: string } | null {
  const year = yearIn(title) || publishedAt.slice(0, 4);
  const t = norm(title);
  const byLength = [...live].sort((a, b) => norm(b.label).length - norm(a.label).length || a.slug.localeCompare(b.slug));
  const label = byLength.find(c => norm(c.label).trim() && t.includes(norm(c.label)));
  if (label) return { conference: label.label, slug: label.slug, year };
  const event = events.find(e => (!e.title || e.title.test(title)) && (!e.channelId || e.channelId === channelId));
  return event ? { conference: event.conference, slug: event.slug, year } : null;
}

/** Reads the candidate CSV; throws on a missing column or (curated) a missing or bad score. */
export function parseCandidates(text: string, collection: SeedCollection): Judged[] {
  const [header, ...records] = parseCsvRecords(text.replace(/^\uFEFF/, ''));
  if (!header) throw new Error('candidates: empty file');
  const need: string[] = [...CANDIDATE_COLUMNS.filter(c => c !== 'channel' && c !== 'channel_id')];
  if (collection.policy === 'curated') need.push('score', 'judge_reason');
  const missing = need.filter(c => !header.includes(c));
  if (missing.length) throw new Error(`candidates: missing column(s) ${missing.join(', ')}${missing.includes('score') ? ' (the loop appends the judge\'s score and judge_reason)' : ''}`);
  const problems: string[] = [];
  const out = records.filter(r => r.some(v => v.trim())).map((record, i): Judged => {
    const row: Record<string, string> = {};
    header.forEach((h, j) => { row[h] = (record[j] ?? '').trim(); });
    const filtered = row.selected === 'false';
    let score: number | null = null;
    if (collection.policy === 'curated' && !filtered) {
      score = row.score === '' ? NaN : Number(row.score);
      if (!Number.isFinite(score) || score < 0 || score > 10) problems.push(`line ${i + 2} (${row.youtube_id}): score must be 0-10, found "${row.score}"`);
    }
    return {
      id: row.youtube_id, row, title: row.title, source: row.source, channel: row.channel ?? '', channelId: row.channel_id ?? '',
      publishedAt: row.published_at, minutes: minutesOf(Number(row.duration_seconds) || 0), viewsPerDay: Number(row.views_per_day) || 0,
      confirmed: row.date_confirmed !== 'no', score, judgeReason: row.judge_reason ?? '',
      conference: row.conference, slug: row.conference_slug, year: row.year, newSlug: false, outcome: filtered ? 'filtered' : null,
    };
  });
  if (problems.length) throw new Error(`candidates: ${problems.length} bad score(s):\n${problems.join('\n')}`);
  return out;
}

export interface Selection { rows: Judged[]; picked: Judged[]; minutes: number; gb: number; usd: number; gbLimit: number }

/** Applies the rules in the header comment, setting each row's outcome; returns the picks in rank order. */
export function select(collection: SeedCollection, rows: Judged[], caps: Caps, live: Conference[]): Selection {
  const known = new Map(live.map(c => [c.slug, c.label]));
  const eligible: Judged[] = [];
  for (const r of rows) {
    if (r.outcome === 'filtered') continue;
    if (!r.confirmed && !caps.allowUnconfirmed) { r.outcome = 'unconfirmed date'; continue; }
    if (collection.policy === 'curated') {
      if (r.slug) {
        if (known.has(r.slug)) r.conference = known.get(r.slug) ?? r.conference;
      } else {
        const event = resolveEvent(r.title, r.channelId, r.publishedAt, live, collection.events);
        if (!event) { r.outcome = 'no event named'; continue; }
        Object.assign(r, { conference: event.conference, slug: event.slug, year: r.year || event.year });
      }
      if (!r.year) r.year = yearIn(r.title) || r.publishedAt.slice(0, 4);
      r.newSlug = !known.has(r.slug);
      if (r.score === 0) { r.outcome = 'judged 0'; continue; }
    }
    eligible.push(r);
  }
  const ranked = collection.policy === 'curated'
    ? eligible.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || b.viewsPerDay - a.viewsPerDay || a.id.localeCompare(b.id))
    : eligible.sort((a, b) => a.publishedAt.localeCompare(b.publishedAt) || a.id.localeCompare(b.id));
  const monthRoom = caps.monthStopGb - caps.monthUsedGb;
  const gbLimit = Math.min(caps.maxGb, monthRoom);
  const maxTalks = collection.policy === 'all' && collection.weeklyCap ? collection.weeklyCap.videos : caps.maxTalks;
  const maxMinutes = collection.policy === 'all' && collection.weeklyCap ? collection.weeklyCap.minutes : caps.maxMinutes;
  const perSourceCap = collection.policy === 'curated' ? caps.perSourceCap : Infinity;
  const picked = new Set<Judged>();
  const perSource = new Map<string, number>();
  let minutes = 0;
  let stop: Outcome | null = null;
  const take = (r: Judged): void => {
    if (stop || r.outcome) return;
    // Per-source first: a row its source cap already rules out must never stop the selection for rows that fit.
    if ((perSource.get(r.source) ?? 0) >= perSourceCap) { r.outcome = 'per-source cap'; return; }
    if (picked.size >= maxTalks) { stop = 'weekly talk cap'; return; }
    if (maxMinutes !== null && minutes + r.minutes > maxMinutes) { stop = 'weekly minutes cap'; return; }
    if (gbOf(minutes + r.minutes, caps.mbPerMin) > gbLimit + 1e-9) { stop = monthRoom < caps.maxGb ? 'month GB stop' : 'weekly GB cap'; return; }
    picked.add(r);
    r.outcome = 'selected';
    minutes += r.minutes;
    perSource.set(r.source, (perSource.get(r.source) ?? 0) + 1);
  };
  if (collection.policy === 'curated' && caps.floor > 0) {
    const conferences = [...new Set(ranked.map(r => r.slug))];
    for (const slug of conferences) {
      let n = 0;
      for (const r of ranked) {
        if (n >= caps.floor || stop) break;
        if (r.slug !== slug) continue;
        take(r);
        if (r.outcome === 'selected') n += 1;
      }
    }
  }
  for (const r of ranked) take(r);
  for (const r of ranked) if (!r.outcome) r.outcome = stop ?? 'weekly talk cap';
  const inOrder = ranked.filter(r => picked.has(r));
  return { rows, picked: inOrder, minutes, gb: gbOf(minutes, caps.mbPerMin), usd: minutes * caps.usdPerMin, gbLimit };
}

/** The selection in exactly the 2026.csv shape. */
export function toSelectionCsv(picked: Judged[]): string {
  const rows: TalkRow[] = picked.map((r): TalkRow => ({
    youtube_id: r.id, selected: true, reason: '', conference: r.conference, conference_slug: r.slug,
    year: Number(r.year) || Number(r.publishedAt.slice(0, 4)), event_label: r.row.event_label ?? '', title: r.title,
    speakers: r.row.speakers ? r.row.speakers.split(';').map(s => s.trim()).filter(Boolean) : [],
    url: r.row.url || `https://www.youtube.com/watch?v=${r.id}`, published_at: r.publishedAt,
    duration_seconds: Number(r.row.duration_seconds) || 0, views: Number(r.row.views) || 0,
  }));
  return toCsv(rows);
}

/** OPENRIG R2: the one-column ids CSV `ingest.ts --ids` reads. */
export const toIdsCsv = (picked: Judged[]) => `${['youtube_id', ...picked.map(r => r.id)].join('\n')}\n`;

export const REVIEW_COLUMNS = ['youtube_id', 'outcome', 'score', 'judge_reason', 'conference_slug', 'new_slug', 'source',
  'channel', 'channel_id', 'views_per_day', 'date_confirmed', 'minutes', 'title'] as const;

const field = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** One row per candidate: picks first in rank order, then the rest by outcome. */
export function toReviewCsv(sel: Selection): string {
  const rest = sel.rows.filter(r => r.outcome !== 'selected').sort((a, b) => String(a.outcome).localeCompare(String(b.outcome)) || a.id.localeCompare(b.id));
  const lines = [REVIEW_COLUMNS.join(',')];
  for (const r of [...sel.picked, ...rest]) {
    const v: Record<typeof REVIEW_COLUMNS[number], string> = {
      youtube_id: r.id, outcome: r.outcome === 'filtered' ? `filtered: ${r.row.reason}` : String(r.outcome),
      score: r.score === null ? '' : String(r.score), judge_reason: r.judgeReason, conference_slug: r.slug, new_slug: r.newSlug ? 'yes' : '',
      source: r.source, channel: r.channel, channel_id: r.channelId, views_per_day: String(r.viewsPerDay),
      date_confirmed: r.confirmed ? (r.row.date_confirmed ?? '') : 'no', minutes: String(r.minutes), title: r.title,
    };
    lines.push(REVIEW_COLUMNS.map(c => field(v[c])).join(','));
  }
  return `${lines.join('\n')}\n`;
}

const count = <T>(items: T[], key: (t: T) => string) => {
  const m = new Map<string, number>();
  for (const i of items) m.set(key(i), (m.get(key(i)) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
};
const list = (pairs: Array<[string, number]>) => (pairs.length ? pairs.map(([k, n]) => `${k} ${n}`).join(', ') : 'none');
const gb = (n: number) => n.toFixed(2);

/** The digest, in §1.7's order: found / filtered / judged / selected / charged / GB / skipped / new slugs / suggested channels / wallet after. */
export function digest(collection: SeedCollection, sel: Selection, caps: Caps, notes: string[]): string {
  const rows = sel.rows;
  const filtered = rows.filter(r => r.outcome === 'filtered');
  const judged = rows.filter(r => r.score !== null);
  const skipped = rows.filter(r => r.outcome !== 'selected' && r.outcome !== 'filtered');
  const noEvent = rows.filter(r => r.outcome === 'no event named');
  const newSlugs = sel.picked.filter(r => r.newSlug);
  const lines = [
    `${collection.name} (${collection.policy}) selection`,
    `found: ${rows.length} new in the window (${rows.length - filtered.length} candidates)`,
    `filtered: ${filtered.length} (${list(count(filtered, r => r.row.reason || 'other'))})`,
    collection.policy === 'curated'
      ? `judged: ${judged.length} (score 0: ${judged.filter(r => r.score === 0).length})`
      : 'judged: none (policy all)',
    `selected: ${sel.picked.length} talks, ${sel.minutes} min (${collection.policy === 'curated' ? list(count(sel.picked, r => r.slug)) : 'oldest first'})`,
    `charged estimate: $${sel.usd.toFixed(2)} (${sel.minutes} min x $${caps.usdPerMin}/min)`,
    `GB estimate: ${gb(sel.gb)} GB at ${caps.mbPerMin} MB/min (weekly cap ${caps.maxGb} GB; month: reading ${caps.monthUsedGb} + ${gb(sel.gb)} = ${gb(caps.monthUsedGb + sel.gb)} of ${caps.monthStopGb} GB)`,
    `skipped: ${skipped.length} (${list(count(skipped, r => String(r.outcome)))})`,
    `new slugs: ${newSlugs.length ? list(count(newSlugs, r => `${r.slug} (${r.conference})`)) : 'none'}${newSlugs.length ? '; under D1 these wait for the owner\'s word' : ''}`,
    `suggested channels (no event named, by uploader): ${list(count(noEvent, r => r.channel ? `${r.channel} [${r.channelId}]` : '(unknown channel)'))}`,
    'wallet after: (after ingest; the loop adds it)',
  ];
  return `${[...lines, ...notes.map(n => `note: ${n}`)].join('\n')}\n`;
}

export interface Options {
  seeds: string;
  collection: string;
  candidates: string;
  out: string;
  digest: string;
  caps: Caps;
  metaUrl: string;
}

export const USAGE = 'usage: npx ts-node scripts/talks/select.ts --seeds <seeds.yml> --collection <name> --candidates <judged.csv> '
  + '--out <selection.csv> --digest <digest.txt> --month-used-gb <n> [--max-talks 40] [--max-gb 0.5] [--month-stop-gb 8] '
  + '[--mb-per-min 0.45] [--usd-per-min 0.01] [--floor 3] [--per-source-cap 15] [--allow-unconfirmed] [--meta-url <url>]';

/** The options, or an error message. */
export function parseArgs(argv: string[]): Options | string {
  const args = argv.slice(2);
  const v: Record<string, string> = {};
  let allowUnconfirmed = false;
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--allow-unconfirmed') { allowUnconfirmed = true; continue; }
    if (!a.startsWith('--') || args[i + 1] === undefined || args[i + 1].startsWith('--')) return `bad argument "${a}"`;
    v[a.slice(2)] = args[(i += 1)];
  }
  const known = ['seeds', 'collection', 'candidates', 'out', 'digest', 'month-used-gb', 'max-talks', 'max-gb', 'month-stop-gb',
    'mb-per-min', 'usd-per-min', 'floor', 'per-source-cap', 'meta-url'];
  const unknown = Object.keys(v).filter(k => !known.includes(k));
  if (unknown.length) return `unknown flag(s) --${unknown.join(', --')}`;
  for (const k of ['seeds', 'collection', 'candidates', 'out', 'digest', 'month-used-gb']) if (!v[k]) return `--${k} is required`;
  const n = (k: string, dflt: number, integer: boolean): number | string => {
    if (v[k] === undefined) return dflt;
    const x = Number(v[k]);
    return Number.isFinite(x) && x >= 0 && (!integer || Number.isInteger(x)) ? x : `--${k} must be a ${integer ? 'whole' : ''} number >= 0`;
  };
  const caps = {
    maxTalks: n('max-talks', DEFAULTS.maxTalks, true), maxGb: n('max-gb', DEFAULTS.maxGb, false),
    monthUsedGb: n('month-used-gb', 0, false), monthStopGb: n('month-stop-gb', DEFAULTS.monthStopGb, false),
    mbPerMin: n('mb-per-min', DEFAULTS.mbPerMin, false), usdPerMin: n('usd-per-min', DEFAULTS.usdPerMin, false),
    floor: n('floor', DEFAULTS.floor, true), perSourceCap: n('per-source-cap', DEFAULTS.perSourceCap, true),
  };
  const bad = Object.values(caps).find(x => typeof x === 'string');
  if (bad) return bad as string;
  return {
    seeds: v.seeds, collection: v.collection, candidates: v.candidates, out: v.out, digest: v.digest,
    metaUrl: v['meta-url'] ?? DEFAULTS.metaUrl,
    caps: { ...(caps as Record<keyof typeof caps, number>), maxMinutes: null, allowUnconfirmed },
  };
}

export interface MainDeps {
  readFile: (p: string) => string;
  writeFile: (p: string, text: string) => void;
  /** The live conference list; throws when it cannot be read. */
  fetchConferences: (url: string) => Promise<Conference[]>;
  log: (line: string) => void;
}

export const realDeps: MainDeps = {
  readFile: p => fs.readFileSync(p, 'utf8'),
  writeFile: (p, text) => fs.writeFileSync(p, text),
  fetchConferences: async url => {
    const res = await fetch(url, { headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`${url} answered ${res.status}`);
    const body = await res.json() as { conferences?: Array<{ slug?: unknown; label?: unknown }> };
    if (!Array.isArray(body.conferences)) throw new Error(`${url}: no conferences list`);
    return body.conferences.filter(c => typeof c.slug === 'string').map(c => ({ slug: String(c.slug), label: String(c.label ?? c.slug) }));
  },
  log: line => process.stdout.write(`${line}\n`),
};

/** <dir>/<stem>-review.csv beside the selection CSV. */
export const reviewPath = (out: string) => path.join(path.dirname(out), `${path.basename(out, path.extname(out))}-review.csv`);

export async function main(argv: string[] = process.argv, deps: MainDeps = realDeps): Promise<number> {
  const options = parseArgs(argv);
  if (typeof options === 'string') { deps.log(`${options}\n${USAGE}`); return 2; }
  let collection: SeedCollection;
  let rows: Judged[];
  try {
    collection = seedCollection(parseSeeds(deps.readFile(options.seeds)), options.collection);
    rows = parseCandidates(deps.readFile(options.candidates), collection);
  } catch (error: unknown) {
    deps.log(`select: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
  const notes: string[] = [];
  let live: Conference[] = [];
  if (collection.policy === 'curated') {
    try {
      live = await deps.fetchConferences(options.metaUrl);
    } catch (error: unknown) {
      notes.push(`the live conference list could not be read (${error instanceof Error ? error.message : String(error)}); every slug is flagged new`);
    }
  }
  const sel = select(collection, rows, options.caps, live);
  const unconfirmed = rows.filter(r => r.outcome === 'unconfirmed date').length;
  if (unconfirmed) notes.push(`${unconfirmed} row(s) with an unconfirmed date skipped (rerun discover, or --allow-unconfirmed)`);
  if (options.caps.allowUnconfirmed && rows.some(r => !r.confirmed && r.outcome === 'selected')) notes.push('--allow-unconfirmed: unconfirmed rows were eligible');
  deps.writeFile(options.out, collection.policy === 'curated' ? toSelectionCsv(sel.picked) : toIdsCsv(sel.picked));
  deps.writeFile(reviewPath(options.out), toReviewCsv(sel));
  const text = digest(collection, sel, options.caps, notes);
  deps.writeFile(options.digest, text);
  for (const line of text.trimEnd().split('\n')) deps.log(line);
  deps.log(`wrote ${sel.picked.length} rows to ${options.out}, ${reviewPath(options.out)} and ${options.digest}`);
  return 0;
}

if (require.main === module) {
  main().then(code => { process.exitCode = code; }, (error: unknown) => {
    process.stderr.write(`select: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  });
}

