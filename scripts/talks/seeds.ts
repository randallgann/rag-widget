/**
 * docs/talks/seeds.yml, version 2 (TALKS_INGEST_AGENT D3; OPENRIG_COLLECTION R1/R2): the sources the weekly
 * loop discovers from, per collection. The loop reads this file and never writes it.
 *
 *   version: 2
 *   collections:
 *     <name>:
 *       id: <collection uuid>          # public
 *       policy: curated | all          # curated: judge + caps + the §6 Q5 and length filters; all: every new upload
 *       window_days: 60
 *       playlists: [{ url, label, slug?, year?, active, verify? , …notes }]
 *       channels:  [{ channel_id: UC…, url, label, active, verify? }]
 *       weekly_cap: { videos, minutes }   # optional (OPENRIG R3); without it select.ts uses the default caps
 *       events:    [{ slug, conference, title?: <regex>, channel_id?: UC… }]   # optional, lead-owned (1.7c)
 *
 * `events` names the conference of a channel or query candidate (TALKS_INGEST_AGENT 1.7c): an entry matches when its
 * `title` regex (case-insensitive) matches the video title and, when it names a `channel_id`, the uploader is that
 * channel. An entry with only `channel_id` maps every upload of that channel to one conference. The year is a 20xx
 * in the title, else the published year. The lead adds entries by commit, from the digest's suggested channels.
 */
import { load } from 'js-yaml';

export type SeedPolicy = 'curated' | 'all';

export interface SeedPlaylist {
  kind: 'playlist';
  playlistId: string;
  url: string;
  label: string;
  slug: string;
  year: number | null;
  active: boolean;
  verify: boolean;
}

export interface SeedChannel {
  kind: 'channel';
  channelId: string;
  url: string;
  label: string;
  active: boolean;
  verify: boolean;
}

export interface SeedEvent {
  slug: string;
  conference: string;
  title: RegExp | null;
  channelId: string | null;
}

export interface SeedCollection {
  name: string;
  id: string;
  policy: SeedPolicy;
  windowDays: number;
  playlists: SeedPlaylist[];
  channels: SeedChannel[];
  /** OPENRIG R3: this collection's own weekly cap, or null for the default caps. */
  weeklyCap: { videos: number; minutes: number } | null;
  events: SeedEvent[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The playlist id of a YouTube playlist URL (any host form), or null. */
export function playlistIdOf(url: string): string | null {
  try {
    const u = new URL(url);
    if (!/(^|\.)youtube\.com$/.test(u.hostname)) return null;
    const id = u.searchParams.get('list');
    return id && /^[A-Za-z0-9_-]{10,}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** Parse and validate seeds.yml v2. Throws with every problem found. */
export function parseSeeds(text: string): SeedCollection[] {
  const doc = load(text);
  const problems: string[] = [];
  if (!isObj(doc)) throw new Error('seeds: not a YAML mapping');
  if (doc.version !== 2) problems.push(`seeds: version must be 2 (found ${JSON.stringify(doc.version)})`);
  if (!isObj(doc.collections) || !Object.keys(doc.collections).length) {
    throw new Error([...problems, 'seeds: a non-empty `collections:` map is required'].join('\n'));
  }
  const out: SeedCollection[] = [];
  for (const [name, raw] of Object.entries(doc.collections)) {
    const at = `collections.${name}`;
    if (!isObj(raw)) { problems.push(`${at}: must be a mapping`); continue; }
    if (typeof raw.id !== 'string' || !UUID.test(raw.id)) problems.push(`${at}.id: must be a collection UUID`);
    if (raw.policy !== 'curated' && raw.policy !== 'all') problems.push(`${at}.policy: must be curated or all`);
    if (!Number.isInteger(raw.window_days) || (raw.window_days as number) < 1) problems.push(`${at}.window_days: must be a positive integer`);
    const list = (key: 'playlists' | 'channels'): Obj[] => {
      const v = raw[key];
      if (v === undefined || v === null) return [];
      if (!Array.isArray(v)) { problems.push(`${at}.${key}: must be a list`); return []; }
      return v.map((row, i) => { if (!isObj(row)) problems.push(`${at}.${key}[${i}]: must be a mapping`); return isObj(row) ? row : {}; });
    };
    const flag = (row: Obj, key: 'active' | 'verify', where: string, dflt: boolean): boolean => {
      if (row[key] === undefined) return dflt;
      if (typeof row[key] !== 'boolean') problems.push(`${where}.${key}: must be true or false`);
      return row[key] === true;
    };
    const playlists = list('playlists').map((row, i): SeedPlaylist => {
      const where = `${at}.playlists[${i}]`;
      const url = typeof row.url === 'string' ? row.url : '';
      const playlistId = playlistIdOf(url);
      if (!playlistId) problems.push(`${where}.url: must be a YouTube playlist URL`);
      if (typeof row.label !== 'string' || !row.label.trim()) problems.push(`${where}.label: required`);
      if (raw.policy === 'curated' && (typeof row.slug !== 'string' || !SLUG.test(row.slug))) problems.push(`${where}.slug: a lower-case conference slug is required for a curated collection`);
      if (row.year !== undefined && (!Number.isInteger(row.year) || (row.year as number) < 2000 || (row.year as number) > 2100)) problems.push(`${where}.year: must be a four-digit year`);
      if (row.active === undefined) problems.push(`${where}.active: required (true or false)`);
      return {
        kind: 'playlist', playlistId: playlistId ?? '', url, label: String(row.label ?? ''), slug: String(row.slug ?? ''),
        year: Number.isInteger(row.year) ? (row.year as number) : null,
        active: flag(row, 'active', where, false), verify: flag(row, 'verify', where, false),
      };
    });
    const channels = list('channels').map((row, i): SeedChannel => {
      const where = `${at}.channels[${i}]`;
      if (typeof row.channel_id !== 'string' || !CHANNEL_ID.test(row.channel_id)) problems.push(`${where}.channel_id: must be a UC… channel id`);
      if (typeof row.url !== 'string' || !/^https:\/\/(www\.)?youtube\.com\//.test(row.url)) problems.push(`${where}.url: must be a youtube.com URL`);
      if (typeof row.label !== 'string' || !row.label.trim()) problems.push(`${where}.label: required`);
      if (row.active === undefined) problems.push(`${where}.active: required (true or false)`);
      return {
        kind: 'channel', channelId: String(row.channel_id ?? ''), url: String(row.url ?? ''), label: String(row.label ?? ''),
        active: flag(row, 'active', where, false), verify: flag(row, 'verify', where, false),
      };
    });
    let weeklyCap: SeedCollection['weeklyCap'] = null;
    if (raw.weekly_cap !== undefined) {
      const cap = raw.weekly_cap;
      const positive = (v: unknown) => Number.isInteger(v) && (v as number) > 0;
      if (!isObj(cap) || !positive(cap.videos) || !positive(cap.minutes)) problems.push(`${at}.weekly_cap: must be { videos: <n>, minutes: <n> }, positive integers`);
      else weeklyCap = { videos: cap.videos as number, minutes: cap.minutes as number };
    }
    const events = (raw.events === undefined ? [] : Array.isArray(raw.events) ? raw.events : (problems.push(`${at}.events: must be a list`), []))
      .map((row: unknown, i: number): SeedEvent | null => {
        const where = `${at}.events[${i}]`;
        if (!isObj(row)) { problems.push(`${where}: must be a mapping`); return null; }
        if (typeof row.slug !== 'string' || !SLUG.test(row.slug)) problems.push(`${where}.slug: a lower-case conference slug is required`);
        if (typeof row.conference !== 'string' || !row.conference.trim()) problems.push(`${where}.conference: required`);
        if (row.title === undefined && row.channel_id === undefined) problems.push(`${where}: needs a title regex, a channel_id, or both`);
        if (row.channel_id !== undefined && (typeof row.channel_id !== 'string' || !CHANNEL_ID.test(row.channel_id))) problems.push(`${where}.channel_id: must be a UC… channel id`);
        let title: RegExp | null = null;
        if (row.title !== undefined) {
          try { title = new RegExp(String(row.title), 'i'); } catch { problems.push(`${where}.title: not a valid regex`); }
        }
        return { slug: String(row.slug ?? ''), conference: String(row.conference ?? '').trim(), title, channelId: typeof row.channel_id === 'string' ? row.channel_id : null };
      })
      .filter((e: SeedEvent | null): e is SeedEvent => e !== null);
    out.push({ name, id: String(raw.id ?? ''), policy: raw.policy as SeedPolicy, windowDays: raw.window_days as number, playlists, channels, weeklyCap, events });
  }
  if (problems.length) throw new Error(problems.join('\n'));
  return out;
}

/** The named collection, or an error naming the ones there are. */
export function seedCollection(collections: SeedCollection[], name: string): SeedCollection {
  const found = collections.find(c => c.name === name);
  if (!found) throw new Error(`seeds: no collection "${name}" (have: ${collections.map(c => c.name).join(', ')})`);
  return found;
}

/** The query file (docs/talks/queries.yml): `queries:` a list of non-empty strings. */
export function parseQueries(text: string): string[] {
  const doc = load(text);
  if (!isObj(doc) || !Array.isArray(doc.queries)) throw new Error('queries: a `queries:` list is required');
  const bad = doc.queries.findIndex(q => typeof q !== 'string' || !q.trim());
  if (bad >= 0) throw new Error(`queries[${bad}]: must be a non-empty string`);
  return (doc.queries as string[]).map(q => q.trim());
}
