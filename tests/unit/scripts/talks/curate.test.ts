import { describe, it, expect, jest } from '@jest/globals';

/**
 * TC2 talks-curate (TALKS_COLLECTION_PLAN.md §6 Q5, §10.2): the Data API is mocked. Every
 * candidate is written with selected and a reason; the top `take` by views are selected; a
 * handle-resolved playlist must be the only match; the key never appears in any output.
 */

import { curate, DataApi, parseIsoDuration, resolvePlaylist, select } from '../../../../src/scripts/talks/curate';
import { TalkSource } from '../../../../src/scripts/talks/sources';
import { dataApi, main } from '../../../../src/scripts/talks-curate';
import { parseTalksCsv } from '../../../../src/scripts/talks/csv';

const KEY = 'AIzaSyTESTKEY000000000000000000000000';
const source = (overrides: Partial<TalkSource> = {}): TalkSource => ({
  conference: 'PyCon US', conference_slug: 'pycon-us', year: 2026, take: 2, speakerPattern: 'dash-suffix',
  playlistId: `PL${'p'.repeat(32)}`, ...overrides,
});
const cand = (youtubeId: string, title: string, seconds: number, views: number, available = true) =>
  ({ youtubeId, title, publishedAt: '2026-05-20T10:00:00Z', seconds, views, available });

describe('parseIsoDuration', () => {
  it.each([['PT1H2M3S', 3723], ['PT45M', 2700], ['PT9M59S', 599], ['P0D', 0], ['P1DT1S', 86401], ['', 0], ['junk', 0]])('%s → %p', (iso, seconds) => {
    expect(parseIsoDuration(iso)).toBe(seconds);
  });
});

describe('select (§6 Q5)', () => {
  const list = [
    cand('aaaaaaaaaa1', 'Fast APIs - Ada Lovelace', 1800, 900),
    cand('aaaaaaaaaa2', 'Typing at Scale - Grace Hopper', 2400, 5000),
    cand('aaaaaaaaaa3', 'Lightning talk', 300, 99999),
    cand('aaaaaaaaaa4', 'Opening Keynote', 3600, 50000),
    cand('aaaaaaaaaa5', 'PyCon US 2026 Highlights', 900 + 600, 40000),
    cand('aaaaaaaaaa6', 'Private video', 0, 0, false),
    cand('aaaaaaaaaa7', 'Async Everything - Alan Turing', 2000, 3000),
  ];
  const rows = select(source(), list);
  const byId = Object.fromEntries(rows.map(r => [r.youtube_id, r]));

  it('drops short, keynote, highlight and unavailable, each with its reason', () => {
    expect(byId.aaaaaaaaaa3).toMatchObject({ selected: false, reason: 'short' });
    expect(byId.aaaaaaaaaa4).toMatchObject({ selected: false, reason: 'keynote' });
    expect(byId.aaaaaaaaaa5).toMatchObject({ selected: false, reason: 'highlight' });
    expect(byId.aaaaaaaaaa6).toMatchObject({ selected: false, reason: 'unavailable' });
  });

  it('selects the top `take` eligible talks by views; the rest are below_take', () => {
    expect(rows.filter(r => r.selected).map(r => r.youtube_id)).toEqual(['aaaaaaaaaa2', 'aaaaaaaaaa7']);
    expect(byId.aaaaaaaaaa1).toMatchObject({ selected: false, reason: 'below_take' });
  });

  it('every candidate is written, with the source\'s conference fields, a watch URL and parsed speakers', () => {
    expect(rows).toHaveLength(list.length);
    expect(byId.aaaaaaaaaa2).toMatchObject({
      conference: 'PyCon US', conference_slug: 'pycon-us', year: 2026, event_label: '', duration_seconds: 2400, views: 5000,
      url: 'https://www.youtube.com/watch?v=aaaaaaaaaa2', speakers: ['Grace Hopper'],
    });
  });

  it('take 0 selects nothing', () => {
    expect(select(source({ take: 0 }), list).some(r => r.selected)).toBe(false);
  });
});

/** A fake Data API: channels by handle, playlists by channel (two pages), items, videos. */
function fakeApi(playlistTitles: string[]): jest.Mock<DataApi> {
  return jest.fn<DataApi>(async (path, params) => {
    if (path === 'channels') return params.forHandle === '@aiDotEngineer' ? { items: [{ id: 'UCaie' }] } : { items: [] };
    if (path === 'playlists' && params.channelId) {
      const items = playlistTitles.map((title, i) => ({ id: `PL${String(i).padStart(32, 'x')}`, snippet: { title } }));
      return params.pageToken ? { items: items.slice(1) } : { items: items.slice(0, 1), nextPageToken: items.length > 1 ? 'p2' : undefined };
    }
    if (path === 'playlists') return { items: [{ id: params.id, snippet: { title: 'PyCon US 2026' } }] };
    if (path === 'playlistItems') {
      return params.pageToken
        ? { items: [{ contentDetails: { videoId: 'bbbbbbbbbb3' } }] }
        : { items: [{ contentDetails: { videoId: 'bbbbbbbbbb1' } }, { contentDetails: { videoId: 'bbbbbbbbbb2' } }], nextPageToken: 'n2' };
    }
    if (path === 'videos') {
      return { items: params.id.split(',').filter(id => id !== 'bbbbbbbbbb3').map((id, i) => ({
        id, snippet: { title: `Talk ${i} - Ada Lovelace`, publishedAt: '2026-05-20T10:00:00Z' },
        contentDetails: { duration: 'PT30M' }, statistics: { viewCount: String(100 * (i + 1)) }, status: { privacyStatus: 'public' },
      })) };
    }
    throw new Error(`unexpected ${path}`);
  });
}

describe('resolvePlaylist', () => {
  const byHandle = source({ playlistId: undefined, channelHandle: '@aiDotEngineer', titleContains: ["World's Fair", '2026'] });

  it('a handle + words resolve to the one matching playlist (across pages)', async () => {
    const api = fakeApi(['AI Engineer Summit 2025', "AI Engineer World's Fair 2026", "World's Fair 2025"]);
    expect(await resolvePlaylist(byHandle, api)).toEqual({ playlistId: `PL${'1'.padStart(32, 'x')}`, title: "AI Engineer World's Fair 2026" });
  });

  it('no match or several matches stop the run with the candidates listed', async () => {
    await expect(resolvePlaylist(byHandle, fakeApi(['Something else']))).rejects.toThrow(/0 playlists of @aiDotEngineer match[\s\S]*"Something else"/);
    await expect(resolvePlaylist(byHandle, fakeApi(["World's Fair 2026 day 1", "World's Fair 2026 day 2"]))).rejects.toThrow(/2 playlists of @aiDotEngineer match/);
  });

  it('an unknown handle stops the run', async () => {
    await expect(resolvePlaylist({ ...byHandle, channelHandle: '@nobody' }, fakeApi([]))).rejects.toThrow(/no channel for handle @nobody/);
  });
});

describe('curate', () => {
  it('pages through the playlist, reads every video, marks a missing one unavailable, and reports the resolved playlist', async () => {
    const result = await curate([source({ take: 1 }), source({ conference_slug: 'zero', take: 0 })], fakeApi([]));
    expect(result.rows.map(r => [r.youtube_id, r.selected, r.reason])).toEqual([
      ['bbbbbbbbbb2', true, ''], ['bbbbbbbbbb1', false, 'below_take'], ['bbbbbbbbbb3', false, 'unavailable'],
    ]);
    expect(result.resolved).toEqual([expect.objectContaining({ title: 'PyCon US 2026', candidates: 3, selected: 1 })]);
  });
});

const ARGV = ['node', 'talks-curate.js'];

describe('the CLI and the key', () => {
  const fetchOk = (body: unknown, status = 200) => jest.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));

  it('the key goes only into the request URL; a Data API error names the path, never the URL or key', async () => {
    const fetchImpl = fetchOk({ error: { message: `API key not valid: ${KEY}` } }, 400);
    await expect(dataApi(KEY, fetchImpl)('videos', { id: 'x' })).rejects.toThrow('YouTube Data API videos: HTTP 400 (API key not valid: [key])');
    expect(String(fetchImpl.mock.calls[0][0])).toContain(`key=${KEY}`);
  });

  it('main writes the CSV to stdout and nothing with the key anywhere', async () => {
    let out = '';
    let err = '';
    const fetchImpl = jest.fn<typeof fetch>(async (url) => {
      const u = new URL(String(url));
      const params = Object.fromEntries(u.searchParams);
      const api = fakeApi(["AI Engineer World's Fair 2026", 'DevDay 2026', 'Next 26']);
      const path = u.pathname.split('/').pop()!;
      const handled = path === 'channels' ? { items: [{ id: 'UC1' }] } : await api(path, params);
      return new Response(JSON.stringify(handled), { status: 200 });
    });
    const code = await main({ YOUTUBE_API_KEY: KEY }, t => { out += t; }, t => { err += t; }, fetchImpl, ARGV);
    expect(code).toBe(0);
    expect(() => parseTalksCsv(out)).not.toThrow();
    expect(err).toMatch(/playlist .* candidates, .* selected/);
    expect(out + err).not.toContain(KEY);
  });

  it('a failure is reported without the key, and a missing key is a usage error', async () => {
    let err = '';
    const code = await main({ YOUTUBE_API_KEY: KEY }, () => undefined, t => { err += t; }, fetchOk({ error: { message: `bad ${KEY}` } }, 403), ARGV);
    expect(code).toBe(1);
    expect(err).toMatch(/^FAILED /);
    expect(err).not.toContain(KEY);
    expect(await main({}, () => undefined, () => undefined, fetchOk({}), ARGV)).toBe(2);
  });
});

describe('every source problem in one pass (§10.9)', () => {
  /** fakeApi, except that the playlist ids in `unknown` are not found. */
  const withUnknownIds = (unknown: string[], titles: string[]) => {
    const api = fakeApi(titles);
    return jest.fn<DataApi>(async (path, params) =>
      path === 'playlists' && unknown.includes(params.id) ? { items: [] } : api(path, params));
  };

  it('every failing source is reported together and no video is read; then no rows', async () => {
    const api = withUnknownIds([`PL${'u'.repeat(11)}`], ["World's Fair 2026 day 1", "World's Fair 2026 day 2"]);
    const result = await curate([
      source({ conference: 'Unknown Id', playlistId: `PL${'u'.repeat(11)}` }),
      source({ conference: 'Fine', take: 1 }),
      source({ conference: 'Ambiguous', playlistId: undefined, channelHandle: '@aiDotEngineer', titleContains: ["World's Fair", '2026'] }),
      source({ conference: 'No Channel', event_label: 'London', playlistId: undefined, channelHandle: '@nobody', titleContains: ['x'] }),
    ], api);
    expect(result.problems).toEqual([
      expect.stringMatching(/^Unknown Id: playlist PLu{11} not found by the Data API$/),
      expect.stringMatching(/^Ambiguous: 2 playlists of @aiDotEngineer match/),
      expect.stringMatching(/^No Channel: no channel for handle @nobody$/),
    ]);
    expect(result.rows).toEqual([]);
    expect(api.mock.calls.some(([path]) => path === 'playlistItems' || path === 'videos')).toBe(false);
  });

  it('an API error on one source is reported with its source and the others still resolve', async () => {
    const api = fakeApi([]);
    const failing = jest.fn<DataApi>(async (path, params) => {
      if (path === 'playlists' && params.id === `PL${'e'.repeat(11)}`) throw new Error('YouTube Data API playlists: HTTP 500');
      return api(path, params);
    });
    const result = await curate([
      source({ conference: 'Code with Claude', event_label: 'London', playlistId: `PL${'e'.repeat(11)}` }),
      source({ conference: 'Fine', playlistId: `PL${'f'.repeat(11)}` }),
    ], failing);
    expect(result.problems).toEqual(['Code with Claude (London): YouTube Data API playlists: HTTP 500']);
    expect(failing.mock.calls.filter(([path]) => path === 'playlists')).toHaveLength(2);
  });

  it('main prints every problem, writes no CSV and exits 1, with no key anywhere', async () => {
    let out = '';
    let err = '';
    // Every pinned id is unknown to this fake, so all eleven sources with take > 0 fail.
    const fetchImpl = jest.fn<typeof fetch>(async () => new Response(JSON.stringify({ items: [] }), { status: 200 }));
    expect(await main({ YOUTUBE_API_KEY: KEY }, t => { out += t; }, t => { err += t; }, fetchImpl, ARGV)).toBe(1);
    expect(out).toBe('');
    expect(err).toMatch(/^FAILED 11 source problem\(s\); no CSV written/);
    expect(err.split('\n').filter(l => l.startsWith('  - '))).toHaveLength(11);
    expect(err).toContain("  - AI Engineer World's Fair: playlist PLDyBmFH9HlVc not found by the Data API");
    expect(err).not.toContain(KEY);
  });
});

describe('--help (§10.9)', () => {
  it('prints the usage and runs nothing: no key needed, no Data API call', async () => {
    for (const flag of ['--help', '-h']) {
      let out = '';
      const fetchImpl = jest.fn<typeof fetch>();
      expect(await main({}, t => { out += t; }, () => undefined, fetchImpl, [...ARGV, flag])).toBe(0);
      expect(out).toMatch(/^usage: node dist\/scripts\/talks-curate\.js/);
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  });

  it('any other argument is a usage error and runs nothing', async () => {
    let err = '';
    const fetchImpl = jest.fn<typeof fetch>();
    expect(await main({ YOUTUBE_API_KEY: KEY }, () => undefined, t => { err += t; }, fetchImpl, [...ARGV, '--apply'])).toBe(2);
    expect(err).toMatch(/^unknown argument --apply\nusage:/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
