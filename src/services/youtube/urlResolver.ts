import nodeFetch from 'node-fetch';
import { logger } from '../../config/logger';
import { parseDuration } from '../../utils/helpers';
import { fetchChannelByHandle, fetchChannelById } from './fetcher';
import {
  canProcessVideo,
  extractVideoId,
  fetchPlaylistVideos,
  fetchVideoDetails,
  getUploadsPlaylistId,
} from './videoFetcher';
import { YouTubeChannelListResponse, YouTubeVideo } from './types';

/**
 * YouTube URL resolution for the Transcription API (T1).
 *
 * parseYouTubeUrl is pure and never throws. resolveChannel / resolveVideos call the
 * YouTube Data API through the existing fetchers and touch no database, so the ingest
 * service (P2) can call them before it opens a transaction.
 */

export type ParsedYouTubeUrl =
  | { kind: 'video'; videoId: string }
  | { kind: 'channel'; channelId: string }
  | { kind: 'handle'; handle: string }
  | { kind: 'playlist'; playlistId: string }
  | { kind: 'invalid'; reason: InvalidUrlReason };

export type InvalidUrlReason =
  | 'empty'
  | 'not_a_url'
  | 'unsupported_host'
  | 'unsupported_channel_url'
  | 'invalid_video_id'
  | 'invalid_channel_id'
  | 'invalid_handle'
  | 'invalid_playlist_id'
  | 'unrecognized_url';

export type RejectionReason = 'private' | 'live' | 'upcoming' | 'too_long' | 'not_found';

export interface ResolvedVideo {
  videoId: string;
  title: string;
  durationSeconds: number;
  publishedAt: string;
  sourceChannelId: string;
  sourceChannelTitle: string;
}

export interface RejectedVideo {
  videoId: string;
  reason: RejectionReason;
}

export interface ResolvedVideos {
  videos: ResolvedVideo[];
  rejected: RejectedVideo[];
}

export interface ResolvedChannel extends ResolvedVideos {
  channelId: string;
  channelTitle: string;
}

export type FetchFn = typeof nodeFetch;

export interface ResolveOptions {
  apiKey: string;
  /** Videos longer than this are rejected as too_long. Omit for no cap. */
  maxDurationSeconds?: number;
  fetch?: FetchFn;
}

export interface ResolveChannelOptions extends ResolveOptions {
  /** Stop collecting upload ids once this many are gathered (newest first). */
  maxVideos: number;
}

export type ResolveErrorCode = 'channel_not_found' | 'youtube_unavailable' | 'unsupported_kind';

export class UrlResolveError extends Error {
  constructor(public readonly code: ResolveErrorCode, message: string) {
    super(message);
    this.name = 'UrlResolveError';
  }
}

const ALLOWED_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be']);
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
const HANDLE = /^[A-Za-z0-9._-]{3,30}$/;
const PLAYLIST_ID = /^[A-Za-z0-9_-]{10,64}$/;
const DETAILS_BATCH_SIZE = 50;
const PLAYLIST_PAGE_SIZE = 50;

function video(id: string | null | undefined): ParsedYouTubeUrl {
  return id && VIDEO_ID.test(id) ? { kind: 'video', videoId: id } : { kind: 'invalid', reason: 'invalid_video_id' };
}

function handle(raw: string): ParsedYouTubeUrl {
  const h = raw.replace(/^@/, '');
  return HANDLE.test(h) ? { kind: 'handle', handle: h } : { kind: 'invalid', reason: 'invalid_handle' };
}

function playlist(id: string): ParsedYouTubeUrl {
  return PLAYLIST_ID.test(id) ? { kind: 'playlist', playlistId: id } : { kind: 'invalid', reason: 'invalid_playlist_id' };
}

/**
 * Classify a user-supplied YouTube URL (or bare @handle). Accepts youtube.com,
 * www./m.youtube.com and youtu.be only. A watch URL carrying both v= and list= is a
 * VIDEO. /c/ and /user/ custom URLs are refused: they cannot be resolved reliably.
 */
export function parseYouTubeUrl(input: string): ParsedYouTubeUrl {
  const trimmed = (input || '').trim();
  if (!trimmed) return { kind: 'invalid', reason: 'empty' };
  if (trimmed.startsWith('@')) return handle(trimmed);

  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return { kind: 'invalid', reason: 'not_a_url' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { kind: 'invalid', reason: 'not_a_url' };

  const host = url.hostname.toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) return { kind: 'invalid', reason: 'unsupported_host' };

  const segments = url.pathname.split('/').filter(Boolean);
  const first = segments[0] || '';

  if (host === 'youtu.be') {
    return segments.length === 1 ? video(extractVideoId(url.toString())) : { kind: 'invalid', reason: 'invalid_video_id' };
  }

  if (first === 'watch') {
    if (url.searchParams.has('v')) return video(extractVideoId(url.toString()));
    const list = url.searchParams.get('list');
    return list ? playlist(list) : { kind: 'invalid', reason: 'invalid_video_id' };
  }
  if (first === 'shorts' || first === 'live') return video(segments[1]);
  if (first === 'embed' || first === 'v') return video(extractVideoId(url.toString()));
  if (first.startsWith('@')) {
    // A path like /@abc% or /@abc%FF survives new URL() but is not decodable.
    try {
      return handle(decodeURIComponent(first));
    } catch {
      return { kind: 'invalid', reason: 'invalid_handle' };
    }
  }
  if (first === 'channel') {
    const id = segments[1] || '';
    return CHANNEL_ID.test(id) ? { kind: 'channel', channelId: id } : { kind: 'invalid', reason: 'invalid_channel_id' };
  }
  if (first === 'c' || first === 'user') return { kind: 'invalid', reason: 'unsupported_channel_url' };

  const list = url.searchParams.get('list');
  if (list) return playlist(list);

  return { kind: 'invalid', reason: 'unrecognized_url' };
}

function classify(item: YouTubeVideo, maxDurationSeconds?: number): RejectionReason | ResolvedVideo {
  if (!canProcessVideo(item.status?.privacyStatus, 'public')) return 'private';
  const live = item.snippet?.liveBroadcastContent;
  if (live === 'live' || live === 'upcoming') return live;
  const durationSeconds = parseDuration(item.contentDetails?.duration);
  if (maxDurationSeconds !== undefined && durationSeconds > maxDurationSeconds) return 'too_long';
  return {
    videoId: item.id,
    title: item.snippet.title,
    durationSeconds,
    publishedAt: item.snippet.publishedAt,
    sourceChannelId: item.snippet.channelId,
    sourceChannelTitle: item.snippet.channelTitle,
  };
}

/**
 * Wrap a fetch so any failed request (network error, non-2xx, unparsable body) is
 * recorded. fetchVideoDetails swallows those per batch for its existing callers; the
 * resolver must not, or an outage would read as "video not found" and under-quote.
 */
function failureRecordingFetch(base: FetchFn): { fetch: FetchFn; failure: () => string | null } {
  let failure: string | null = null;
  const record = (reason: string) => {
    if (failure === null) failure = reason;
  };
  const wrapped = async (...args: Parameters<FetchFn>) => {
    let response: Awaited<ReturnType<FetchFn>>;
    try {
      response = await base(...args);
    } catch (error: unknown) {
      record(error instanceof Error ? error.message : 'network error');
      throw error;
    }
    if (!response.ok) {
      record(`HTTP ${response.status}`);
      return response;
    }
    const json = response.json.bind(response);
    response.json = async () => {
      try {
        return await json();
      } catch (error: unknown) {
        record(`unparsable response: ${error instanceof Error ? error.message : 'invalid JSON'}`);
        throw error;
      }
    };
    return response;
  };
  return { fetch: wrapped as FetchFn, failure: () => failure };
}

/**
 * Fetch details for explicit video ids (deduplicated, order kept) and split them into
 * accepted videos and per-video rejections. not_found means a SUCCESSFUL details
 * response omitted the id; any failed details request throws youtube_unavailable.
 */
export async function resolveVideos(videoIds: string[], opts: ResolveOptions): Promise<ResolvedVideos> {
  const ids = Array.from(new Set(videoIds));
  if (ids.length === 0) return { videos: [], rejected: [] };

  const strict = failureRecordingFetch(opts.fetch || nodeFetch);
  const details = await fetchVideoDetails(ids, opts.apiKey, strict.fetch, DETAILS_BATCH_SIZE);
  const failure = strict.failure();
  if (failure) {
    throw new UrlResolveError('youtube_unavailable', `YouTube video details request failed (${failure})`);
  }
  const byId = new Map<string, YouTubeVideo>();
  for (const item of details?.items || []) byId.set(item.id, item);

  const videos: ResolvedVideo[] = [];
  const rejected: RejectedVideo[] = [];
  for (const id of ids) {
    const item = byId.get(id);
    if (!item) {
      rejected.push({ videoId: id, reason: 'not_found' });
      continue;
    }
    const result = classify(item, opts.maxDurationSeconds);
    if (typeof result === 'string') rejected.push({ videoId: id, reason: result });
    else videos.push(result);
  }
  return { videos, rejected };
}

/**
 * Expand a channel (by handle or UC… id) into its newest uploads, up to maxVideos,
 * filtered per video. Throws UrlResolveError when the channel cannot be found or
 * YouTube cannot be reached — a silently truncated expansion would under-quote.
 */
export async function resolveChannel(parsed: ParsedYouTubeUrl, opts: ResolveChannelOptions): Promise<ResolvedChannel> {
  if (parsed.kind !== 'handle' && parsed.kind !== 'channel') {
    throw new UrlResolveError('unsupported_kind', `resolveChannel cannot expand a ${parsed.kind}`);
  }
  const response: YouTubeChannelListResponse | null = parsed.kind === 'handle'
    ? await fetchChannelByHandle(parsed.handle, opts.apiKey, opts.fetch)
    : await fetchChannelById(parsed.channelId, opts.apiKey, opts.fetch);
  const target = parsed.kind === 'handle' ? `@${parsed.handle}` : parsed.channelId;
  if (!response) throw new UrlResolveError('youtube_unavailable', `YouTube channel lookup failed for ${target}`);
  const channel = response.items?.[0];
  if (!channel) throw new UrlResolveError('channel_not_found', `No YouTube channel found for ${target}`);

  const uploads = getUploadsPlaylistId(channel.id);
  const ids: string[] = [];
  let pageToken: string | undefined;
  while (ids.length < opts.maxVideos) {
    const pageSize = Math.min(PLAYLIST_PAGE_SIZE, opts.maxVideos - ids.length);
    const page = await fetchPlaylistVideos(uploads, opts.apiKey, pageSize, pageToken, opts.fetch);
    if (!page) throw new UrlResolveError('youtube_unavailable', `Could not list uploads for ${target}`);
    for (const item of page.items || []) {
      const id = item.contentDetails?.videoId;
      if (id && !ids.includes(id)) ids.push(id);
      if (ids.length >= opts.maxVideos) break;
    }
    pageToken = page.nextPageToken;
    if (!pageToken) break;
  }

  const { videos, rejected } = await resolveVideos(ids, opts);
  logger.info(
    `[urlResolver] ${target} -> ${channel.id}: ${ids.length} upload(s) collected, ${videos.length} accepted, ${rejected.length} rejected`
  );
  return { channelId: channel.id, channelTitle: channel.snippet.title, videos, rejected };
}
