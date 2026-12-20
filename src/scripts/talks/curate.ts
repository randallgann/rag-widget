import type { TalkReason, TalkRow } from './csv';
import { parseSpeakers } from './speakers';
import type { TalkSource } from './sources';

/**
 * Curation for the Conference Talks collection (TC2; TALKS_COLLECTION_PLAN.md §6 Q5, §10.2).
 * Read-only YouTube Data API v3 calls through `api` (the CLI passes a fetcher holding the key;
 * this module never sees, logs or returns it). For each source it resolves the playlist, lists
 * every item, reads each video, and decides:
 *   unavailable  not returned by videos.list, or not public
 *   short        under 10 minutes
 *   keynote      a keynote (title)
 *   highlight    highlights, recap, trailer, teaser, sizzle or promo (title)
 *   below_take   eligible, but past the source's `take` when ranked by views
 * Everything is written with `selected` and `reason`, so the review can override a decision.
 */

export type DataApi = (path: string, params: Record<string, string>) => Promise<unknown>;

export const MIN_TALK_SECONDS = 600;
export const KEYNOTE = /\bkeynote\b/i;
export const HIGHLIGHT = /\b(highlights?|recap|trailer|teaser|sizzle|promo)\b/i;

interface ApiItem {
  id?: unknown;
  snippet?: { title?: string; publishedAt?: string };
  contentDetails?: { videoId?: string; duration?: string };
  statistics?: { viewCount?: string };
  status?: { privacyStatus?: string };
}
interface ApiList { items?: ApiItem[]; nextPageToken?: string }

async function* pages(api: DataApi, path: string, params: Record<string, string>): AsyncGenerator<ApiItem[]> {
  let pageToken: string | undefined;
  do {
    const body = await api(path, { ...params, maxResults: '50', ...(pageToken ? { pageToken } : {}) }) as ApiList;
    yield body.items ?? [];
    pageToken = body.nextPageToken;
  } while (pageToken);
}

/** "PT1H2M3S" → 3723. Unknown or live ("P0D") → 0. */
export function parseIsoDuration(iso: string | undefined): number {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso || '');
  if (!m) return 0;
  const [, d, h, min, s] = m.map(v => Number(v) || 0);
  return d * 86400 + h * 3600 + min * 60 + s;
}

export interface ResolvedPlaylist { playlistId: string; title: string }

/** The source's playlist: its id as given, or the one playlist of @handle whose title holds every word. */
export async function resolvePlaylist(source: TalkSource, api: DataApi): Promise<ResolvedPlaylist> {
  if (source.playlistId) {
    const body = await api('playlists', { part: 'snippet', id: source.playlistId }) as ApiList;
    const item = body.items?.[0];
    if (!item) throw new Error(`${source.conference}: playlist ${source.playlistId} not found by the Data API`);
    return { playlistId: source.playlistId, title: String(item.snippet?.title ?? '') };
  }
  const channels = await api('channels', { part: 'id', forHandle: source.channelHandle! }) as ApiList;
  const channelId = channels.items?.[0]?.id;
  if (!channelId) throw new Error(`${source.conference}: no channel for handle ${source.channelHandle}`);
  const words = source.titleContains!.map(w => w.toLowerCase());
  const matches: ResolvedPlaylist[] = [];
  const seen: string[] = [];
  for await (const items of pages(api, 'playlists', { part: 'snippet', channelId: String(channelId) })) {
    for (const item of items) {
      const title = String(item.snippet?.title ?? '');
      seen.push(title);
      if (words.every(w => title.toLowerCase().includes(w))) matches.push({ playlistId: String(item.id), title });
    }
  }
  if (matches.length !== 1) {
    const listed = (matches.length ? matches.map(m => `${m.playlistId} "${m.title}"`) : seen.map(t => `"${t}"`)).slice(0, 25).join('\n  ');
    throw new Error(`${source.conference}: ${matches.length} playlists of ${source.channelHandle} match [${source.titleContains!.join(', ')}]; fix sources.ts. ${matches.length ? 'Matches' : 'Playlists'}:\n    ${listed.split('\n  ').join('\n    ')}`);
  }
  return matches[0];
}

interface Candidate {
  youtubeId: string;
  title: string;
  publishedAt: string;
  seconds: number;
  views: number;
  available: boolean;
}

async function candidates(playlistId: string, api: DataApi): Promise<Candidate[]> {
  const ids: string[] = [];
  for await (const items of pages(api, 'playlistItems', { part: 'contentDetails', playlistId })) {
    for (const item of items) {
      const id = item.contentDetails?.videoId;
      if (typeof id === 'string' && !ids.includes(id)) ids.push(id);
    }
  }
  const byId = new Map<string, ApiItem>();
  for (let i = 0; i < ids.length; i += 50) {
    const body = await api('videos', { part: 'snippet,contentDetails,statistics,status', id: ids.slice(i, i + 50).join(',') }) as ApiList;
    for (const video of body.items ?? []) byId.set(String(video.id), video);
  }
  return ids.map(id => {
    const video = byId.get(id);
    return {
      youtubeId: id,
      title: String(video?.snippet?.title ?? ''),
      publishedAt: String(video?.snippet?.publishedAt ?? ''),
      seconds: parseIsoDuration(video?.contentDetails?.duration),
      views: Number(video?.statistics?.viewCount ?? 0),
      available: Boolean(video) && (video?.status?.privacyStatus ?? 'public') === 'public',
    };
  });
}

/** Apply §6 Q5 to one source's candidates: reasons, then the top `take` by views. */
export function select(source: TalkSource, list: Candidate[]): TalkRow[] {
  const reasonOf = (c: Candidate): TalkReason => {
    if (!c.available) return 'unavailable';
    if (c.seconds < MIN_TALK_SECONDS) return 'short';
    if (KEYNOTE.test(c.title)) return 'keynote';
    if (HIGHLIGHT.test(c.title)) return 'highlight';
    return '';
  };
  const decided = list.map(c => ({ c, reason: reasonOf(c) }));
  const eligible = decided.filter(d => d.reason === '').sort((a, b) => b.c.views - a.c.views || a.c.youtubeId.localeCompare(b.c.youtubeId));
  eligible.forEach((d, i) => { if (i >= source.take) d.reason = 'below_take'; });
  const order = [...eligible, ...decided.filter(d => d.reason !== '' && !eligible.includes(d))];
  return order.map(({ c, reason }) => ({
    youtube_id: c.youtubeId,
    selected: reason === '',
    reason,
    conference: source.conference,
    conference_slug: source.conference_slug,
    year: source.year,
    event_label: source.event_label ?? '',
    title: c.title,
    speakers: parseSpeakers(c.title, source.speakerPattern),
    url: `https://www.youtube.com/watch?v=${c.youtubeId}`,
    published_at: c.publishedAt,
    duration_seconds: c.seconds,
    views: c.views,
  }));
}

export interface CurateResult {
  rows: TalkRow[];
  resolved: Array<{ conference: string; event_label?: string; playlistId: string; title: string; candidates: number; selected: number }>;
  /** One line per source whose playlist could not be resolved (§10.9). When any, rows is empty. */
  problems: string[];
}

const labelOf = (source: TalkSource) => `${source.conference}${source.event_label ? ` (${source.event_label})` : ''}`;

/**
 * Curate every source with take > 0, in order. A video already taken by an earlier source is skipped.
 * Every playlist is resolved first, and every source that fails (an unknown id or handle, no or
 * several title matches, an API error) is reported together in `problems`, in one pass, before any
 * video is read; then no CSV rows are returned.
 */
export async function curate(sources: TalkSource[], api: DataApi): Promise<CurateResult> {
  const playlists: Array<{ source: TalkSource; playlist: ResolvedPlaylist }> = [];
  const problems: string[] = [];
  for (const source of sources.filter(s => s.take > 0)) {
    try {
      playlists.push({ source, playlist: await resolvePlaylist(source, api) });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      problems.push(message.startsWith(`${source.conference}:`) ? message : `${labelOf(source)}: ${message}`);
    }
  }
  if (problems.length) return { rows: [], resolved: [], problems };

  const rows: TalkRow[] = [];
  const resolved: CurateResult['resolved'] = [];
  const taken = new Set<string>();
  for (const { source, playlist } of playlists) {
    const sourceRows = select(source, (await candidates(playlist.playlistId, api)).filter(c => !taken.has(c.youtubeId)));
    sourceRows.forEach(r => taken.add(r.youtube_id));
    rows.push(...sourceRows);
    resolved.push({
      conference: source.conference, event_label: source.event_label, playlistId: playlist.playlistId, title: playlist.title,
      candidates: sourceRows.length, selected: sourceRows.filter(r => r.selected).length,
    });
  }
  return { rows, resolved, problems };
}
