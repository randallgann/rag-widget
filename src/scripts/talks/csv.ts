/**
 * The talks CSV (TC2; TALKS_COLLECTION_PLAN.md §10.2): written by talks-curate, reviewed by hand,
 * committed as docs/talks/2026.csv in llmexpert-platform, then read by the ingest and metadata
 * scripts. RFC 4180: fields with a comma, quote or line break are quoted, quotes doubled.
 * `speakers` is one field, the names separated by "; ". `selected` is "true" or "false".
 */

export const TALK_CSV_COLUMNS = [
  'youtube_id', 'selected', 'reason', 'conference', 'conference_slug', 'year', 'event_label', 'title',
  'speakers', 'url', 'published_at', 'duration_seconds', 'views',
] as const;

export type TalkReason = '' | 'short' | 'keynote' | 'highlight' | 'below_take' | 'unavailable';

export interface TalkRow {
  youtube_id: string;
  selected: boolean;
  reason: TalkReason;
  conference: string;
  conference_slug: string;
  year: number;
  event_label: string;
  title: string;
  speakers: string[];
  url: string;
  published_at: string;
  duration_seconds: number;
  views: number;
}

const REASONS: TalkReason[] = ['', 'short', 'keynote', 'highlight', 'below_take', 'unavailable'];

function field(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function toCsv(rows: TalkRow[]): string {
  const lines = [TALK_CSV_COLUMNS.join(',')];
  for (const row of rows) {
    lines.push(TALK_CSV_COLUMNS.map(column => {
      const value = row[column];
      if (column === 'speakers') return field((value as string[]).join('; '));
      return field(String(value ?? ''));
    }).join(','));
  }
  return `${lines.join('\n')}\n`;
}

/** RFC 4180 records (quoted fields may hold commas, quotes and line breaks). */
export function parseCsvRecords(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let value = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { value += '"'; i++; }
      else if (c === '"') quoted = false;
      else value += c;
    } else if (c === '"' && value === '') {
      quoted = true;
    } else if (c === ',') {
      record.push(value); value = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      record.push(value); value = '';
      if (record.some(v => v !== '')) records.push(record);
      record = [];
    } else {
      value += c;
    }
  }
  if (value !== '' || record.length) {
    record.push(value);
    if (record.some(v => v !== '')) records.push(record);
  }
  return records;
}

/** Parse and validate the talks CSV. Throws with every problem found (line numbers 1-based). */
export function parseTalksCsv(text: string): TalkRow[] {
  const [header, ...records] = parseCsvRecords(text.replace(/^\uFEFF/, ''));
  if (!header || header.join(',') !== TALK_CSV_COLUMNS.join(',')) {
    throw new Error(`talks CSV header must be exactly: ${TALK_CSV_COLUMNS.join(',')}`);
  }
  const problems: string[] = [];
  const seen = new Set<string>();
  const rows = records.map((record, i) => {
    const line = i + 2;
    const get = (column: typeof TALK_CSV_COLUMNS[number]) => (record[TALK_CSV_COLUMNS.indexOf(column)] ?? '').trim();
    if (record.length !== TALK_CSV_COLUMNS.length) problems.push(`line ${line}: ${record.length} fields, expected ${TALK_CSV_COLUMNS.length}`);
    const youtubeId = get('youtube_id');
    if (!/^[A-Za-z0-9_-]{11}$/.test(youtubeId)) problems.push(`line ${line}: youtube_id "${youtubeId}" is not an 11-character video id`);
    else if (seen.has(youtubeId)) problems.push(`line ${line}: youtube_id ${youtubeId} appears twice`);
    seen.add(youtubeId);
    const selected = get('selected');
    if (selected !== 'true' && selected !== 'false') problems.push(`line ${line}: selected must be true or false`);
    const reason = get('reason') as TalkReason;
    if (!REASONS.includes(reason)) problems.push(`line ${line}: unknown reason "${reason}"`);
    const year = Number(get('year'));
    if (!Number.isInteger(year) || year < 2000 || year > 2100) problems.push(`line ${line}: year must be a four-digit year`);
    if (!get('conference') || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(get('conference_slug'))) problems.push(`line ${line}: conference and conference_slug are required`);
    return {
      youtube_id: youtubeId,
      selected: selected === 'true',
      reason,
      conference: get('conference'),
      conference_slug: get('conference_slug'),
      year,
      event_label: get('event_label'),
      title: get('title'),
      speakers: get('speakers').split(';').map(s => s.trim()).filter(Boolean),
      url: get('url'),
      published_at: get('published_at'),
      duration_seconds: Number(get('duration_seconds')) || 0,
      views: Number(get('views')) || 0,
    };
  });
  if (problems.length) throw new Error(`talks CSV has ${problems.length} problem(s):\n${problems.join('\n')}`);
  return rows;
}
