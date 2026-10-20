import { describe, it, expect, jest, beforeAll, afterAll } from '@jest/globals';

jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

import {
  parseYouTubeUrl,
  resolveChannel,
  resolvePlaylist,
  resolveVideos,
  UrlResolveError,
  FetchFn,
  ParsedYouTubeUrl,
  SHORTS_MAX_SECONDS,
  EXPANSION_SCAN_FACTOR,
  EXPANSION_SCAN_MIN,
  EXPANSION_SCAN_MAX,
} from '../../../../src/services/youtube/urlResolver';

const VID = 'dQw4w9WgXcQ';
const CHAN = 'UCuAXFkgsw1L7xaCfnd5JJOw';

describe('parseYouTubeUrl', () => {
  const cases: Array<[string, ParsedYouTubeUrl]> = [
    [`https://www.youtube.com/watch?v=${VID}`, { kind: 'video', videoId: VID }],
    [`https://youtube.com/watch?v=${VID}`, { kind: 'video', videoId: VID }],
    [`https://m.youtube.com/watch?v=${VID}&feature=share`, { kind: 'video', videoId: VID }],
    [`http://www.youtube.com/watch?v=${VID}`, { kind: 'video', videoId: VID }],
    [`www.youtube.com/watch?v=${VID}`, { kind: 'video', videoId: VID }],
    [`https://youtu.be/${VID}`, { kind: 'video', videoId: VID }],
    [`https://youtu.be/${VID}?t=30`, { kind: 'video', videoId: VID }],
    [`https://www.youtube.com/shorts/${VID}`, { kind: 'video', videoId: VID }],
    [`https://www.youtube.com/live/${VID}?si=abc`, { kind: 'video', videoId: VID }],
    [`https://www.youtube.com/embed/${VID}`, { kind: 'video', videoId: VID }],
    // v= wins over list=: a watch URL inside a playlist is ONE video, not the playlist.
    [`https://www.youtube.com/watch?v=${VID}&list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf`, { kind: 'video', videoId: VID }],
    [`https://www.youtube.com/playlist?list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf`, { kind: 'playlist', playlistId: 'PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf' }],
    [`https://www.youtube.com/watch?list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf`, { kind: 'playlist', playlistId: 'PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf' }],
    ['https://www.youtube.com/@mkbhd', { kind: 'handle', handle: 'mkbhd' }],
    ['https://www.youtube.com/@mkbhd/videos', { kind: 'handle', handle: 'mkbhd' }],
    ['@Fireship', { kind: 'handle', handle: 'Fireship' }],
    ['  @fire.ship-dev_1  ', { kind: 'handle', handle: 'fire.ship-dev_1' }],
    [`https://www.youtube.com/channel/${CHAN}`, { kind: 'channel', channelId: CHAN }],
    [`https://www.youtube.com/channel/${CHAN}/videos`, { kind: 'channel', channelId: CHAN }],
    ['https://www.youtube.com/channel/UCshort', { kind: 'invalid', reason: 'invalid_channel_id' }],
    ['https://www.youtube.com/c/SomeCustomName', { kind: 'invalid', reason: 'unsupported_channel_url' }],
    ['https://www.youtube.com/user/SomeLegacyUser', { kind: 'invalid', reason: 'unsupported_channel_url' }],
    [`https://evil.com/watch?v=${VID}`, { kind: 'invalid', reason: 'unsupported_host' }],
    [`https://youtube.com.evil.com/watch?v=${VID}`, { kind: 'invalid', reason: 'unsupported_host' }],
    [`https://music.youtube.com/watch?v=${VID}`, { kind: 'invalid', reason: 'unsupported_host' }],
    [`ftp://youtube.com/watch?v=${VID}`, { kind: 'invalid', reason: 'not_a_url' }],
    [`javascript:alert(1)`, { kind: 'invalid', reason: 'not_a_url' }],
    ['not a url at all', { kind: 'invalid', reason: 'not_a_url' }],
    ['', { kind: 'invalid', reason: 'empty' }],
    ['   ', { kind: 'invalid', reason: 'empty' }],
    ['https://www.youtube.com/watch?v=dQw4w9WgXc', { kind: 'invalid', reason: 'invalid_video_id' }], // 10 chars
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQQ', { kind: 'invalid', reason: 'invalid_video_id' }], // 12 chars
    ['https://youtu.be/', { kind: 'invalid', reason: 'invalid_video_id' }],
    ['https://www.youtube.com/watch', { kind: 'invalid', reason: 'invalid_video_id' }],
    ['@ab', { kind: 'invalid', reason: 'invalid_handle' }],
    // Accepted by new URL() but not decodable: must be invalid, never a URIError.
    ['https://youtube.com/@abc%', { kind: 'invalid', reason: 'invalid_handle' }],
    ['https://youtube.com/@abc%FF', { kind: 'invalid', reason: 'invalid_handle' }],
    ['https://www.youtube.com/@abc%E0%A4%A/videos', { kind: 'invalid', reason: 'invalid_handle' }],
    ['@abc%FF', { kind: 'invalid', reason: 'invalid_handle' }],
    ['https://www.youtube.com/feed/trending', { kind: 'invalid', reason: 'unrecognized_url' }],
    ['https://www.youtube.com/', { kind: 'invalid', reason: 'unrecognized_url' }],
  ];

  it.each(cases)('%s', (input, expected) => {
    expect(parseYouTubeUrl(input)).toEqual(expected);
  });

  it('never throws, even on non-string garbage', () => {
    expect(() => parseYouTubeUrl(undefined as unknown as string)).not.toThrow();
    expect(parseYouTubeUrl(null as unknown as string)).toEqual({ kind: 'invalid', reason: 'empty' });
  });
});

// ---------------------------------------------------------------------------
// Fake YouTube Data API. Routes on the request path, like the real one.
// ---------------------------------------------------------------------------

interface FakeVideo {
  id: string;
  privacy?: 'public' | 'unlisted' | 'private';
  live?: 'live' | 'upcoming' | 'none';
  duration?: string;
}

function videoItem(v: FakeVideo) {
  return {
    id: v.id,
    snippet: {
      publishedAt: '2026-01-01T00:00:00Z',
      channelId: CHAN,
      channelTitle: 'Fake Channel',
      title: `Title ${v.id}`,
      description: '',
      thumbnails: {},
      categoryId: '28',
      liveBroadcastContent: v.live || 'none',
      localized: { title: '', description: '' },
    },
    contentDetails: { duration: v.duration || 'PT5M', dimension: '2d', definition: 'hd', caption: 'false', licensedContent: false, projection: 'rectangular' },
    statistics: { viewCount: '1', likeCount: '1', favoriteCount: '0', commentCount: '0' },
    status: { uploadStatus: 'processed', privacyStatus: v.privacy || 'public', license: 'youtube', embeddable: true, publicStatsViewable: true, madeForKids: false },
  };
}

function ok(body: unknown) {
  return { ok: true, status: 200, statusText: 'OK', json: async () => body, text: async () => JSON.stringify(body) };
}

interface FakeApi {
  fetch: FetchFn;
  calls: URL[];
}

function fakeApi(opts: {
  channelFound?: boolean;
  channelLookupFails?: boolean;
  uploads: string[];
  details: FakeVideo[];
  pageSize?: number;
  /** HTTP status every /playlistItems request answers with instead of a page. */
  playlistStatus?: number;
  /** Per /videos request (0-based): an HTTP status, 'throw' (network error) or 'badJson'. */
  detailsFailure?: (batchIndex: number) => number | 'throw' | 'badJson' | undefined;
}): FakeApi {
  let detailsBatch = 0;
  const calls: URL[] = [];
  const pageSize = opts.pageSize ?? 50;
  const detailsById = new Map(opts.details.map(v => [v.id, v]));
  const impl = async (raw: string) => {
    const url = new URL(raw);
    calls.push(url);
    if (url.pathname.endsWith('/channels')) {
      if (opts.channelLookupFails) return { ok: false, status: 500, statusText: 'Server Error', json: async () => ({}), text: async () => '' };
      const items = opts.channelFound === false ? [] : [{ id: CHAN, snippet: { title: 'Fake Channel' }, statistics: { videoCount: String(opts.uploads.length) } }];
      return ok({ items, pageInfo: { totalResults: items.length, resultsPerPage: 1 } });
    }
    if (url.pathname.endsWith('/playlistItems')) {
      if (opts.playlistStatus) {
        return { ok: false, status: opts.playlistStatus, statusText: 'Error', json: async () => ({}), text: async () => '' };
      }
      const start = Number(url.searchParams.get('pageToken') || 0);
      const size = Math.min(Number(url.searchParams.get('maxResults')), pageSize);
      const slice = opts.uploads.slice(start, start + size);
      const next = start + size < opts.uploads.length ? String(start + size) : undefined;
      return ok({
        items: slice.map(id => ({ snippet: { title: id }, contentDetails: { videoId: id, videoPublishedAt: '2026-01-01T00:00:00Z' } })),
        nextPageToken: next,
        pageInfo: { totalResults: opts.uploads.length, resultsPerPage: size },
      });
    }
    if (url.pathname.endsWith('/videos')) {
      const failure = opts.detailsFailure?.(detailsBatch++);
      if (failure === 'throw') throw new Error('ECONNRESET');
      if (failure === 'badJson') {
        return { ok: true, status: 200, statusText: 'OK', json: async () => { throw new SyntaxError('Unexpected token <'); }, text: async () => '<html>' };
      }
      if (typeof failure === 'number') {
        return { ok: false, status: failure, statusText: 'Service Unavailable', json: async () => ({}), text: async () => '' };
      }
      const ids = (url.searchParams.get('id') || '').split(',');
      const items = ids.map(id => detailsById.get(id)).filter((v): v is FakeVideo => !!v).map(videoItem);
      return ok({ items, pageInfo: { totalResults: items.length, resultsPerPage: items.length } });
    }
    throw new Error(`unexpected request ${raw}`);
  };
  return { fetch: jest.fn(impl) as unknown as FetchFn, calls };
}

const ids = (n: number, prefix = 'v') => Array.from({ length: n }, (_, i) => `${prefix}${String(i).padStart(10, '0')}`.slice(0, 11));

// The existing fetchers log every request with console.*; keep the test output readable.
let consoleSpies: Array<{ mockRestore: () => void }> = [];
beforeAll(() => {
  consoleSpies = (['log', 'warn', 'error'] as const).map(m => jest.spyOn(console, m).mockImplementation(() => undefined));
});
afterAll(() => consoleSpies.forEach(s => s.mockRestore()));

describe('resolveChannel', () => {
  it('stops at maxVideos across page boundaries (full pages, classified page by page)', async () => {
    const uploads = ids(120);
    const api = fakeApi({ uploads, details: uploads.map(id => ({ id })), pageSize: 50 });

    const result = await resolveChannel({ kind: 'handle', handle: 'fake' }, { apiKey: 'k', maxVideos: 73, fetch: api.fetch });

    expect(result.channelId).toBe(CHAN);
    expect(result.channelTitle).toBe('Fake Channel');
    expect(result.videos.map(v => v.videoId)).toEqual(uploads.slice(0, 73));
    expect(result.rejected).toEqual([]);

    const pages = api.calls.filter(u => u.pathname.endsWith('/playlistItems'));
    // issue #27: pages are listed whole (bounded by the scan limit, 73 x 4) and classified as they
    // come, since a rejected video no longer uses a cap slot; accepted ones past 73 are dropped.
    expect(pages.map(u => u.searchParams.get('maxResults'))).toEqual(['50', '50']);
    expect(pages[0].searchParams.get('playlistId')).toBe('UU' + CHAN.substring(2));
  });

  it('batches video details by 50', async () => {
    const uploads = ids(60);
    const api = fakeApi({ uploads, details: uploads.map(id => ({ id })) });

    await resolveChannel({ kind: 'channel', channelId: CHAN }, { apiKey: 'k', maxVideos: 60, fetch: api.fetch });

    const batches = api.calls.filter(u => u.pathname.endsWith('/videos')).map(u => (u.searchParams.get('id') || '').split(',').length);
    expect(batches).toEqual([50, 10]);
    const channelCall = api.calls.find(u => u.pathname.endsWith('/channels'));
    expect(channelCall?.searchParams.get('id')).toBe(CHAN);
  });

  it('stops when the uploads playlist runs out before maxVideos', async () => {
    const uploads = ids(7);
    const api = fakeApi({ uploads, details: uploads.map(id => ({ id })) });

    const result = await resolveChannel({ kind: 'handle', handle: 'fake' }, { apiKey: 'k', maxVideos: 500, fetch: api.fetch });

    expect(result.videos).toHaveLength(7);
    expect(api.calls.filter(u => u.pathname.endsWith('/playlistItems'))).toHaveLength(1);
  });

  it('rejects private, live, upcoming, too-long and missing videos with the right reason', async () => {
    const uploads = ['okVideo0001', 'private0001', 'liveVideo01', 'upcoming001', 'longVideo01', 'unlisted001', 'missing0001'];
    const api = fakeApi({
      uploads,
      details: [
        { id: 'okVideo0001', duration: 'PT59M59S' },
        { id: 'private0001', privacy: 'private' },
        { id: 'liveVideo01', live: 'live', duration: 'P0D' },
        { id: 'upcoming001', live: 'upcoming', duration: 'P0D' },
        { id: 'longVideo01', duration: 'PT1H0M1S' },
        { id: 'unlisted001', privacy: 'unlisted' },
      ],
    });

    const result = await resolveChannel(
      { kind: 'handle', handle: 'fake' },
      { apiKey: 'k', maxVideos: 10, maxDurationSeconds: 3600, fetch: api.fetch }
    );

    expect(result.videos.map(v => v.videoId)).toEqual(['okVideo0001', 'unlisted001']);
    expect(result.videos[0]).toEqual({
      videoId: 'okVideo0001',
      title: 'Title okVideo0001',
      durationSeconds: 3599,
      publishedAt: '2026-01-01T00:00:00Z',
      sourceChannelId: CHAN,
      sourceChannelTitle: 'Fake Channel',
    });
    expect(result.rejected).toEqual([
      { videoId: 'private0001', reason: 'private' },
      { videoId: 'liveVideo01', reason: 'live' },
      { videoId: 'upcoming001', reason: 'upcoming' },
      { videoId: 'longVideo01', reason: 'too_long' },
      { videoId: 'missing0001', reason: 'not_found' },
    ]);
  });

  it('throws channel_not_found when the handle resolves to nothing', async () => {
    const api = fakeApi({ channelFound: false, uploads: [], details: [] });

    await expect(
      resolveChannel({ kind: 'handle', handle: 'nobody' }, { apiKey: 'k', maxVideos: 5, fetch: api.fetch })
    ).rejects.toMatchObject({ name: 'UrlResolveError', code: 'channel_not_found' });
    expect(api.calls.filter(u => u.pathname.endsWith('/playlistItems'))).toHaveLength(0);
  });

  it('throws youtube_unavailable when the channel lookup itself fails', async () => {
    const api = fakeApi({ channelLookupFails: true, uploads: [], details: [] });

    await expect(
      resolveChannel({ kind: 'channel', channelId: CHAN }, { apiKey: 'k', maxVideos: 5, fetch: api.fetch })
    ).rejects.toMatchObject({ code: 'youtube_unavailable' });
  });

  it('throws youtube_unavailable when uploads list but details return 503 (no truncated result)', async () => {
    const api = fakeApi({ uploads: [VID], details: [{ id: VID }], detailsFailure: () => 503 });
    await expect(
      resolveChannel({ kind: 'channel', channelId: CHAN }, { apiKey: 'k', maxVideos: 5, fetch: api.fetch })
    ).rejects.toMatchObject({ code: 'youtube_unavailable' });
  });

  it('refuses to expand anything that is not a channel or handle', async () => {
    const api = fakeApi({ uploads: [], details: [] });

    await expect(
      resolveChannel({ kind: 'video', videoId: VID }, { apiKey: 'k', maxVideos: 5, fetch: api.fetch })
    ).rejects.toBeInstanceOf(UrlResolveError);
    expect(api.calls).toHaveLength(0);
  });
});

describe('resolveVideos', () => {
  it('deduplicates ids, keeps order, and applies the same per-video filter', async () => {
    const api = fakeApi({ uploads: [], details: [{ id: 'aaaaaaaaaaa' }, { id: 'bbbbbbbbbbb', live: 'upcoming' }] });

    const result = await resolveVideos(['aaaaaaaaaaa', 'bbbbbbbbbbb', 'aaaaaaaaaaa', 'ccccccccccc'], { apiKey: 'k', fetch: api.fetch });

    expect(result.videos.map(v => v.videoId)).toEqual(['aaaaaaaaaaa']);
    expect(result.rejected).toEqual([
      { videoId: 'bbbbbbbbbbb', reason: 'upcoming' },
      { videoId: 'ccccccccccc', reason: 'not_found' },
    ]);
    const requested = api.calls.filter(u => u.pathname.endsWith('/videos')).map(u => u.searchParams.get('id'));
    expect(requested).toEqual(['aaaaaaaaaaa,bbbbbbbbbbb,ccccccccccc']);
  });

  it('makes no request for an empty list', async () => {
    const api = fakeApi({ uploads: [], details: [] });
    expect(await resolveVideos([], { apiKey: 'k', fetch: api.fetch })).toEqual({ videos: [], rejected: [] });
    expect(api.calls).toHaveLength(0);
  });

  it('keeps not_found for an id a SUCCESSFUL details response omits', async () => {
    const api = fakeApi({ uploads: [], details: [{ id: 'aaaaaaaaaaa' }] });
    const result = await resolveVideos(['aaaaaaaaaaa', 'omitted0001'], { apiKey: 'k', fetch: api.fetch });
    expect(result.videos.map(v => v.videoId)).toEqual(['aaaaaaaaaaa']);
    expect(result.rejected).toEqual([{ videoId: 'omitted0001', reason: 'not_found' }]);
  });

  it('throws youtube_unavailable when every details batch fails (never a not_found)', async () => {
    const api = fakeApi({ uploads: [], details: [{ id: 'aaaaaaaaaaa' }], detailsFailure: () => 503 });
    await expect(resolveVideos(['aaaaaaaaaaa'], { apiKey: 'k', fetch: api.fetch }))
      .rejects.toMatchObject({ name: 'UrlResolveError', code: 'youtube_unavailable' });
  });

  it('throws youtube_unavailable when ONE batch of a >50-id request fails', async () => {
    const all = ids(60);
    const api = fakeApi({ uploads: [], details: all.map(id => ({ id })), detailsFailure: i => (i === 1 ? 503 : undefined) });
    await expect(resolveVideos(all, { apiKey: 'k', fetch: api.fetch }))
      .rejects.toMatchObject({ code: 'youtube_unavailable', message: expect.stringContaining('HTTP 503') });
    expect(api.calls.filter(u => u.pathname.endsWith('/videos'))).toHaveLength(2);
  });

  it('throws youtube_unavailable on a network error', async () => {
    const api = fakeApi({ uploads: [], details: [], detailsFailure: () => 'throw' });
    await expect(resolveVideos(['aaaaaaaaaaa'], { apiKey: 'k', fetch: api.fetch }))
      .rejects.toMatchObject({ code: 'youtube_unavailable', message: expect.stringContaining('ECONNRESET') });
  });

  it('throws youtube_unavailable on an unparsable 200 body', async () => {
    const api = fakeApi({ uploads: [], details: [], detailsFailure: () => 'badJson' });
    await expect(resolveVideos(['aaaaaaaaaaa'], { apiKey: 'k', fetch: api.fetch }))
      .rejects.toMatchObject({ code: 'youtube_unavailable', message: expect.stringContaining('unparsable') });
  });

  it('applies no duration cap when maxDurationSeconds is omitted', async () => {
    const api = fakeApi({ uploads: [], details: [{ id: 'ddddddddddd', duration: 'PT10H' }] });
    const result = await resolveVideos(['ddddddddddd'], { apiKey: 'k', fetch: api.fetch });
    expect(result.videos.map(v => v.durationSeconds)).toEqual([36000]);
  });
});

describe('resolvePlaylist', () => {
  const PL = 'PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf';

  it('pages the given playlist to maxVideos and applies the per-video filter', async () => {
    const items = ids(80, 'p');
    const api = fakeApi({
      uploads: items,
      details: items.map((id, i) => ({ id, privacy: i === 0 ? 'private' as const : 'public' as const })),
    });

    const result = await resolvePlaylist({ kind: 'playlist', playlistId: PL }, { apiKey: 'k', maxVideos: 60, fetch: api.fetch });

    const pages = api.calls.filter(u => u.pathname.endsWith('/playlistItems'));
    expect(pages.every(u => u.searchParams.get('playlistId') === PL)).toBe(true);
    expect(pages.map(u => u.searchParams.get('maxResults'))).toEqual(['50', '50']);
    // issue #27: the private first item no longer uses a cap slot, so 60 eligible videos are accepted.
    expect(result.videos.map(v => v.videoId)).toEqual(items.slice(1, 61));
    expect(result.rejected).toEqual([{ videoId: items[0], reason: 'private' }]);
    // Each video keeps its own channel as source (a playlist can mix channels).
    expect(result.videos[0].sourceChannelId).toBe(CHAN);
    expect(api.calls.some(u => u.pathname.endsWith('/channels'))).toBe(false);
  });

  it('throws playlist_not_found when YouTube answers 404 for the playlist', async () => {
    const api = fakeApi({ uploads: [], details: [], playlistStatus: 404 });
    await expect(resolvePlaylist({ kind: 'playlist', playlistId: PL }, { apiKey: 'k', maxVideos: 5, fetch: api.fetch }))
      .rejects.toMatchObject({ code: 'playlist_not_found' });
  });

  it('throws youtube_unavailable when the playlist listing fails otherwise', async () => {
    const api = fakeApi({ uploads: [], details: [], playlistStatus: 500 });
    await expect(resolvePlaylist({ kind: 'playlist', playlistId: PL }, { apiKey: 'k', maxVideos: 5, fetch: api.fetch }))
      .rejects.toMatchObject({ code: 'youtube_unavailable' });
  });

  it('refuses anything that is not a playlist', async () => {
    const api = fakeApi({ uploads: [], details: [] });
    await expect(resolvePlaylist({ kind: 'video', videoId: VID }, { apiKey: 'k', maxVideos: 5, fetch: api.fetch }))
      .rejects.toMatchObject({ code: 'unsupported_kind' });
  });

  it('a channel whose uploads list 404s resolves to no videos, not an error', async () => {
    const api = fakeApi({ uploads: [], details: [], playlistStatus: 404 });
    const result = await resolveChannel({ kind: 'channel', channelId: CHAN }, { apiKey: 'k', maxVideos: 5, fetch: api.fetch });
    expect(result).toEqual({ channelId: CHAN, channelTitle: 'Fake Channel', videos: [], rejected: [] });
  });
});

describe('issue #27: Shorts and the eligible-video cap', () => {
  const short = (id: string) => ({ id, duration: 'PT45S' });
  const long = (id: string) => ({ id, duration: 'PT12M' });
  const opts = (fetch: FetchFn, o: Record<string, unknown> = {}) => ({ apiKey: 'k', maxVideos: 3, excludeShorts: true, fetch, ...o });

  it('the constants are the planned values', () => {
    expect([SHORTS_MAX_SECONDS, EXPANSION_SCAN_FACTOR, EXPANSION_SCAN_MIN, EXPANSION_SCAN_MAX]).toEqual([180, 4, 50, 1000]);
  });

  it('newest 10 Shorts then 5 long videos, cap 3: the 3 newest long videos, every scanned Short reported', async () => {
    const shorts = ids(10, 's');
    const longs = ids(5, 'L');
    const api = fakeApi({ uploads: [...shorts, ...longs], details: [...shorts.map(short), ...longs.map(long)] });
    const result = await resolveChannel({ kind: 'handle', handle: 'fake' }, opts(api.fetch));
    expect(result.videos.map(v => v.videoId)).toEqual(longs.slice(0, 3));
    expect(result.rejected).toEqual(shorts.map(videoId => ({ videoId, reason: 'short' })));
  });

  it('exclude_shorts false: Shorts are accepted and counted by the cap', async () => {
    const shorts = ids(8, 's');
    const api = fakeApi({ uploads: [...shorts, ...ids(5, 'L')], details: [...shorts.map(short), ...ids(5, 'L').map(long)] });
    const result = await resolveChannel({ kind: 'handle', handle: 'fake' }, opts(api.fetch, { excludeShorts: false }));
    expect(result.videos.map(v => v.videoId)).toEqual(shorts.slice(0, 3));
    expect(result.rejected).toEqual([]);
  });

  it('180 s is a Short, 181 s is not; min_duration_seconds 600 rejects shorter ones below_min_duration, a Short stays short (order)', async () => {
    const api = fakeApi({
      uploads: ['exactly0180', 'over0000181', 'ninety00090', 'tenMinutes0'],
      details: [{ id: 'exactly0180', duration: 'PT3M' }, { id: 'over0000181', duration: 'PT3M1S' }, { id: 'ninety00090', duration: 'PT1M30S' }, { id: 'tenMinutes0', duration: 'PT10M' }],
    });
    const result = await resolveChannel({ kind: 'handle', handle: 'fake' }, opts(api.fetch, { maxVideos: 10, minDurationSeconds: 600 }));
    expect(result.videos.map(v => v.videoId)).toEqual(['tenMinutes0']);
    expect(result.rejected).toEqual([
      { videoId: 'exactly0180', reason: 'short' },
      { videoId: 'over0000181', reason: 'below_min_duration' },
      { videoId: 'ninety00090', reason: 'short' },
    ]);
  });

  it('an upcoming placeholder no longer takes a cap slot', async () => {
    const api = fakeApi({
      uploads: ['upcoming001', 'longVideo01', 'longVideo02', 'longVideo03', 'longVideo04'],
      details: [{ id: 'upcoming001', live: 'upcoming', duration: 'P0D' }, ...['longVideo01', 'longVideo02', 'longVideo03', 'longVideo04'].map(long)],
    });
    const result = await resolveChannel({ kind: 'handle', handle: 'fake' }, opts(api.fetch));
    expect(result.videos.map(v => v.videoId)).toEqual(['longVideo01', 'longVideo02', 'longVideo03']);
    expect(result.rejected).toEqual([{ videoId: 'upcoming001', reason: 'upcoming' }]);
  });

  it('60 Shorts then a long video at cap 3: the scan stops at the 50-id floor, 0 accepted, 50 short rejections', async () => {
    const shorts = ids(60, 's');
    const api = fakeApi({ uploads: [...shorts, 'longVideo01'], details: [...shorts.map(short), long('longVideo01')] });
    const result = await resolveChannel({ kind: 'handle', handle: 'fake' }, opts(api.fetch));
    expect(result.videos).toEqual([]);
    expect(result.rejected).toEqual(shorts.slice(0, 50).map(videoId => ({ videoId, reason: 'short' })));
    const pages = api.calls.filter(u => u.pathname.endsWith('/playlistItems'));
    expect(pages.map(u => u.searchParams.get('maxResults'))).toEqual(['50']);
  });

  it('a larger cap: maxVideos x 4 governs (cap 20 -> 80 ids scanned)', async () => {
    const shorts = ids(100, 's');
    const api = fakeApi({ uploads: shorts, details: shorts.map(short) });
    const result = await resolveChannel({ kind: 'handle', handle: 'fake' }, opts(api.fetch, { maxVideos: 20 }));
    expect(result.rejected).toHaveLength(80);
    const pages = api.calls.filter(u => u.pathname.endsWith('/playlistItems'));
    expect(pages.map(u => u.searchParams.get('maxResults'))).toEqual(['50', '30']);
  });

  it('the scan limit is capped at EXPANSION_SCAN_MAX ids, in pages of 50', async () => {
    const shorts = ids(1100, 's');
    const api = fakeApi({ uploads: shorts, details: shorts.map(short) });
    const result = await resolveChannel({ kind: 'handle', handle: 'fake' }, opts(api.fetch, { maxVideos: 300 }));
    expect(result.rejected).toHaveLength(1000);
    expect(api.calls.filter(u => u.pathname.endsWith('/playlistItems'))).toHaveLength(20);
  });

  it('a playlist follows the same rules', async () => {
    const api = fakeApi({ uploads: ['shortVid001', 'longVideo01'], details: [short('shortVid001'), long('longVideo01')] });
    const result = await resolvePlaylist({ kind: 'playlist', playlistId: 'PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf' }, opts(api.fetch));
    expect(result).toEqual({ videos: [expect.objectContaining({ videoId: 'longVideo01' })], rejected: [{ videoId: 'shortVid001', reason: 'short' }] });
  });

  it('explicit videos without the options are never filtered: a 30-second video is accepted', async () => {
    const api = fakeApi({ uploads: [], details: [{ id: VID, duration: 'PT30S' }] });
    const result = await resolveVideos([VID], { apiKey: 'k', maxDurationSeconds: 14400, fetch: api.fetch });
    expect(result.videos.map(v => v.videoId)).toEqual([VID]);
    expect(result.rejected).toEqual([]);
  });
});

describe('issue #27 R3: the scan limit counts inspected entries, duplicates included', () => {
  it("the reviewer's case: 150 entries mostly repeating one Short, cap 20 -> limit 80 requested as [50, 30]", async () => {
    const unique = ids(4);
    const uploads = unique.slice(1).flatMap(id => [...Array(49).fill(unique[0]), id]);
    const api = fakeApi({ uploads, details: unique.map(id => ({ id, duration: 'PT30S' })) });
    const result = await resolvePlaylist(
      { kind: 'playlist', playlistId: 'PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf' },
      { apiKey: 'k', maxVideos: 20, excludeShorts: true, fetch: api.fetch }
    );
    const pages = api.calls.filter(u => u.pathname.endsWith('/playlistItems'));
    expect(pages.map(u => Number(u.searchParams.get('maxResults')))).toEqual([50, 30]);
    // the 30 entries of the second page all repeat the first video; each distinct video is classified once
    expect(result.rejected).toEqual([{ videoId: unique[0], reason: 'short' }, { videoId: unique[1], reason: 'short' }]);
    expect(result.videos).toEqual([]);
  });
});
