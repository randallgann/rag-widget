import { describe, it, expect, jest } from '@jest/globals';
import fs from 'fs';
import path from 'path';

/**
 * TALKS_INGEST_AGENT P2 (§1.3 steps 1-2, §1.7a) and OPENRIG_COLLECTION R1/R2: scripts/talks/discover.ts and the
 * seeds.yml v2 parser, against a fake yt-dlp (no network). The search and per-video shapes are pinned by fixtures
 * trimmed from real yt-dlp 2026.10.26 output (tests/fixtures/talks-discover/).
 */
import {
  CANDIDATE_COLUMNS, datedVideo, discover, flatEntries, main, MainDeps, reasonOf, searchUrl, Source, sourcesOf,
  toCandidateCsv, YtDlp,
} from '../../../../scripts/talks/discover';
import { parseQueries, parseSeeds, playlistIdOf, SeedCollection, seedCollection } from '../../../../scripts/talks/seeds';
import { parseCsvRecords, TALK_CSV_COLUMNS } from '../../../../src/scripts/talks/csv';

const FIXTURES = path.resolve(__dirname, '../../../fixtures/talks-discover');
const fixture = (name: string) => JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8'));

const TALKS_ID = '4282d397-a7f1-4e9f-bd3a-cdb4fc81887f';
const OPENRIG_ID = 'b0290acf-cfec-4ff6-af2f-a1dfac0e61f3';
const SEEDS = `
version: 2
collections:
  talks:
    id: ${TALKS_ID}
    policy: curated
    window_days: 60
    playlists:
      - source_row: 10
        slug: langchain-interrupt
        year: 2026
        label: "LangChain Interrupt 2026"
        url: https://www.youtube.com/playlist?list=PLfaIDFEXuae2uJrYpdMZz_HbFfCfYIlVR
        rating: A
        active: true
      - slug: qcon-ai
        year: 2026
        label: "QCon AI Boston"
        url: https://www.youtube.com/playlist?list=PLAbpqky-bKtc
        active: true
        verify: true
      - slug: retired-source
        label: "Retired"
        url: https://youtube.com/playlist?list=PL_lsbAsL_o2DOrjInFJM13UlgR1yaMVdc
        active: false
  openrig:
    id: ${OPENRIG_ID}
    policy: all
    window_days: 30
    channels:
      - channel_id: UCtVTmZdo7U1RzUWm4F0WWBQ
        url: https://www.youtube.com/@openrig
        label: OpenRig
        active: true
`;

const NOW = Date.parse('2026-12-20T12:00:00Z');
const daysAgo = (n: number) => Math.floor((NOW - n * 86_400_000) / 1000);
const ymd = (n: number) => new Date(NOW - n * 86_400_000).toISOString().slice(0, 10).replace(/-/g, '');

interface Fake { channel?: string; channelId?: string; id: string; title?: string; duration?: number; views?: number; approxDays?: number | null; uploadedDays?: number; fails?: boolean; transient?: string; availability?: string; live?: string }

/** A fake yt-dlp: listings by URL, and per-video reads by watch URL. Records every call. */
function fakeYtdlp(listings: Record<string, Fake[] | 'fail'>) {
  const calls: string[][] = [];
  const videos = new Map<string, Fake>();
  for (const list of Object.values(listings)) if (Array.isArray(list)) for (const v of list) videos.set(v.id, v);
  const run: YtDlp = async args => {
    calls.push(args);
    const url = args[args.length - 1];
    if (args.includes('--flat-playlist')) {
      const list = listings[url];
      if (list === undefined || list === 'fail') throw new Error('ERROR: [youtube:tab] The playlist does not exist');
      return {
        _type: 'playlist',
        entries: list.map(v => ({
          _type: 'url', ie_key: 'Youtube', id: v.id, url: `https://www.youtube.com/watch?v=${v.id}`, title: v.title ?? `Talk ${v.id}`,
          duration: v.duration ?? 1800, view_count: v.views ?? 1000, timestamp: v.approxDays === null ? null : daysAgo(v.approxDays ?? v.uploadedDays ?? 10),
        })),
      };
    }
    const id = /v=([\w-]{11})/.exec(url)?.[1] ?? '';
    const v = videos.get(id);
    if (v?.transient) throw new Error(v.transient);
    if (!v || v.fails) throw new Error('ERROR: [youtube] Video unavailable');
    return {
      id, upload_date: ymd(v.uploadedDays ?? 10), timestamp: daysAgo(v.uploadedDays ?? 10), duration: v.duration ?? 1800,
      view_count: v.views ?? 1000, availability: v.availability ?? 'public', live_status: v.live ?? 'not_live',
      ...(v.channel ? { channel: v.channel, channel_id: v.channelId } : {}),
    };
  };
  return { run, calls, dated: () => calls.filter(a => !a.includes('--flat-playlist')).length };
}

const id11 = (n: number) => `vid${String(n).padStart(8, '0')}`;
const LC = 'https://www.youtube.com/playlist?list=PLfaIDFEXuae2uJrYpdMZz_HbFfCfYIlVR';
const QCON = 'https://www.youtube.com/playlist?list=PLAbpqky-bKtc';

const talks = () => seedCollection(parseSeeds(SEEDS), 'talks');
const openrig = () => seedCollection(parseSeeds(SEEDS), 'openrig');
const run = (collection: SeedCollection, sources: Source[], ytdlp: YtDlp, known = new Set<string>()) =>
  discover(collection, sources, collection.windowDays, { ytdlp, known, now: NOW, log: () => undefined });

describe('seeds.yml v2 (OPENRIG_COLLECTION R1)', () => {
  it('parses the collections map: talks curated with playlists, openrig policy all with a channel row', () => {
    const [t, o] = parseSeeds(SEEDS);
    expect(t).toMatchObject({ name: 'talks', id: TALKS_ID, policy: 'curated', windowDays: 60, channels: [] });
    expect(t.playlists.map(p => [p.playlistId, p.slug, p.year, p.active, p.verify])).toEqual([
      ['PLfaIDFEXuae2uJrYpdMZz_HbFfCfYIlVR', 'langchain-interrupt', 2026, true, false],
      ['PLAbpqky-bKtc', 'qcon-ai', 2026, true, true],
      ['PL_lsbAsL_o2DOrjInFJM13UlgR1yaMVdc', 'retired-source', null, false, false],
    ]);
    expect(o).toMatchObject({ name: 'openrig', id: OPENRIG_ID, policy: 'all', windowDays: 30, playlists: [] });
    expect(o.channels).toEqual([{ kind: 'channel', channelId: 'UCtVTmZdo7U1RzUWm4F0WWBQ', url: 'https://www.youtube.com/@openrig', label: 'OpenRig', active: true, verify: false }]);
  });

  it('reports every problem at once', () => {
    const bad = `
version: 1
collections:
  talks:
    id: not-a-uuid
    policy: some
    window_days: 0
    playlists:
      - url: https://example.com/x
        active: yes
    channels:
      - channel_id: notachannel
        url: http://youtube.com/x
`;
    let message = '';
    try { parseSeeds(bad); } catch (e) { message = (e as Error).message; }
    for (const part of ['version must be 2', 'id: must be a collection UUID', 'policy: must be curated or all', 'window_days: must be a positive integer',
      'playlists[0].url', 'playlists[0].label', 'playlists[0].active: must be true or false', 'channels[0].channel_id', 'channels[0].url', 'channels[0].active: required']) {
      expect(message).toContain(part);
    }
  });

  it('a v1 file (top-level playlists) is refused; an unknown collection names the known ones', () => {
    expect(() => parseSeeds('version: 1\nwindow_days: 60\nplaylists: []\n')).toThrow('collections');
    expect(() => seedCollection(parseSeeds(SEEDS), 'nope')).toThrow('have: talks, openrig');
  });

  it('a curated playlist needs a slug; a policy-all one does not', () => {
    const row = '      - label: X\n        url: https://www.youtube.com/playlist?list=PLfaIDFEXuae2uJrYpdMZz_HbFfCfYIlVR\n        active: true\n';
    const doc = (policy: string) => `version: 2\ncollections:\n  c:\n    id: ${TALKS_ID}\n    policy: ${policy}\n    window_days: 30\n    playlists:\n${row}`;
    expect(() => parseSeeds(doc('curated'))).toThrow('slug');
    expect(parseSeeds(doc('all'))[0].playlists[0].slug).toBe('');
  });

  it('playlist ids come from the list= parameter of any youtube.com host form', () => {
    expect(playlistIdOf('https://youtube.com/playlist?list=PL_lsbAsL_o2DOrjInFJM13UlgR1yaMVdc')).toBe('PL_lsbAsL_o2DOrjInFJM13UlgR1yaMVdc');
    expect(playlistIdOf('https://www.youtube.com/@openrig')).toBeNull();
    expect(playlistIdOf('https://evil.example/playlist?list=PLaaaaaaaaaa')).toBeNull();
  });

  it('queries.yml: a list of non-empty strings', () => {
    expect(parseQueries('queries:\n  - " agents in production talk "\n  - vLLM talk\n')).toEqual(['agents in production talk', 'vLLM talk']);
    expect(() => parseQueries('queries:\n  - ""\n')).toThrow('queries[0]');
    expect(() => parseQueries('q: []\n')).toThrow('queries:');
  });
});

describe('pinned yt-dlp shapes (§1.7a)', () => {
  it('the "videos, uploaded this month" search (sp=EgQIBBAB): url entries with id, title, duration, views and an approximate timestamp', () => {
    const listing = fixture('search-this-month.json');
    expect(listing.webpage_url).toBe('https://www.youtube.com/results?search_query=agents+in+production+conference+talk&sp=EgQIBBAB');
    for (const e of listing.entries) {
      expect(e).toMatchObject({ _type: 'url', ie_key: 'Youtube' });
      expect(e.id).toMatch(/^[\w-]{11}$/);
      expect(typeof e.duration).toBe('number');
      expect(typeof e.view_count).toBe('number');
      expect(typeof e.timestamp).toBe('number'); // only with --extractor-args youtubetab:approximate_date
      expect(e.upload_date).toBeUndefined();
    }
    expect(flatEntries(listing)[0]).toEqual({
      id: 'KEQRow9OyPs', title: 'İlkcan Keleş - Evaluating GenAI Agents in Production: Lessons from Booking.com', duration: 1331, views: 217, approx: 1796601600,
    });
    expect(searchUrl('agents in production conference talk')).toBe('https://www.youtube.com/results?search_query=agents%20in%20production%20conference%20talk&sp=EgQIBBAB');
  });

  it('a per-video read carries the exact upload date; the approximate one was two days late', () => {
    const video = datedVideo(fixture('video-KEQRow9OyPs.json'));
    expect(video).toEqual({ publishedAt: '2026-12-04T22:50:08Z', duration: 1331, views: 217, available: true,
      channel: 'LatentShiftAI Conference', channelId: 'UCC5taa85VwdWKfpGTYOAHXQ' });
    const approx = fixture('search-this-month.json').entries[0].timestamp * 1000;
    expect(Math.round((approx - Date.parse(video.publishedAt)) / 86_400_000)).toBe(2);
  });

  it('playlist and channel shelves in a listing are skipped; a listing without entries is an error', () => {
    const listing = { entries: [{ _type: 'url', ie_key: 'YoutubeTab', id: 'PLAbpqky-bKtc', url: 'https://www.youtube.com/playlist?list=PLAbpqky-bKtc' },
      { _type: 'url', ie_key: 'Youtube', id: 'KEQRow9OyPs', title: 't', duration: 1331, view_count: 1, timestamp: 1 }] };
    expect(flatEntries(listing).map(e => e.id)).toEqual(['KEQRow9OyPs']);
    expect(() => flatEntries({})).toThrow('no entries');
  });

  it('a live, upcoming or private video is unavailable', () => {
    expect(datedVideo({ upload_date: '20261201', live_status: 'is_upcoming' }).available).toBe(false);
    expect(datedVideo({ upload_date: '20261201', availability: 'private' }).available).toBe(false);
    expect(datedVideo({ upload_date: '20261201', availability: 'unlisted' }).available).toBe(true);
    expect(datedVideo({}).available).toBe(false);
  });
});

describe('discover: window', () => {
  it('drops an approximate date over a month before the window with no dated call; confirms the rest with one call each', async () => {
    const yt = fakeYtdlp({ [LC]: [
      { id: id11(1), uploadedDays: 10 },
      { id: id11(2), approxDays: 400, uploadedDays: 400 },
      { id: id11(3), approxDays: 75, uploadedDays: 75 }, // within the slack: dated, then out
      { id: id11(4), approxDays: 61, uploadedDays: 59 }, // approximate says out, the dated call says in
      { id: id11(5), approxDays: null, uploadedDays: 5 }, // no approximate date: dated
    ] });
    const result = await run(talks(), sourcesOf(talks(), []).slice(0, 1), yt.run);
    expect(result.rows.map(r => r.youtube_id)).toEqual([id11(1), id11(4), id11(5)]);
    expect(result.counts[0]).toMatchObject({ found: 5, known: 0, outApprox: 1, dated: 4, outDated: 1, filtered: 0, candidates: 3 });
    expect(yt.dated()).toBe(4);
  });

  it('--window-days overrides the collection\'s window', async () => {
    const yt = fakeYtdlp({ [LC]: [{ id: id11(1), uploadedDays: 10 }, { id: id11(2), uploadedDays: 40 }] });
    const result = await discover(talks(), sourcesOf(talks(), []).slice(0, 1), 30, { ytdlp: yt.run, known: new Set(), now: NOW, log: () => undefined });
    expect(result.rows.map(r => r.youtube_id)).toEqual([id11(1)]);
  });
});

describe('discover: a dated call that fails (review, §1.3)', () => {
  it.each([
    ['a bot check', "ERROR: [youtube] KEQRow9OyPs: Sign in to confirm you're not a bot"],
    ['a network error', 'ERROR: Unable to download API page: HTTP Error 503: Service Unavailable'],
    ['no JSON', 'yt-dlp printed no JSON'],
  ])('%s never marks the candidate unavailable: kept with date_confirmed no and its approximate date, counted (1.7b)', async (_label, message) => {
    const yt = fakeYtdlp({ [LC]: [{ id: id11(1), transient: message, approxDays: 5, duration: 1800 }, { id: id11(2) }] });
    const result = await run(talks(), sourcesOf(talks(), []).slice(0, 1), yt.run);
    expect(result.rows.map(r => [r.youtube_id, r.reason, r.date_confirmed])).toEqual([[id11(1), '', 'no'], [id11(2), '', 'yes']]);
    expect(result.rows[0].published_at).toBe(new Date(daysAgo(5) * 1000).toISOString().replace('.000Z', 'Z'));
    expect(result.counts[0]).toMatchObject({ dated: 2, datedFailed: 1, candidates: 2 });
    expect(result.unconfirmed).toBe(1);
    expect(result.problems).toEqual([expect.stringContaining(`the dated call for ${id11(1)} failed`)]);
  });

  it.each(['ERROR: [youtube] x: Video unavailable', 'ERROR: [youtube] x: Private video. Sign in if you\'ve been granted access', 'ERROR: [youtube] x: Join this channel to get access to members-only content'])(
    "YouTube's own unavailable answer (%s) is an unavailable row, and the run stays complete", async message => {
      const yt = fakeYtdlp({ [LC]: [{ id: id11(1), transient: message }] });
      const result = await run(talks(), sourcesOf(talks(), []).slice(0, 1), yt.run);
      expect(result.rows.map(r => [r.youtube_id, r.reason, r.date_confirmed])).toEqual([[id11(1), 'unavailable', '']]);
      expect(result.counts[0].datedFailed).toBe(0);
      expect(result.incomplete).toBe(false);
      expect(result.unconfirmed).toBe(0);
    });
});

describe('discover: uploader columns (1.7c)', () => {
  it('channel and channel_id come from the dated call; empty when the call failed transiently or the video is unavailable', async () => {
    const yt = fakeYtdlp({ [LC]: [
      { id: id11(1), channel: 'AI Engineer', channelId: 'UCLKPca3kwwd-B59HNr-_lvA' },
      { id: id11(2), transient: 'ERROR: HTTP Error 429: Too Many Requests', approxDays: 3 },
      { id: id11(3), fails: true },
    ] });
    const result = await run(talks(), sourcesOf(talks(), []).slice(0, 1), yt.run);
    const by = new Map(result.rows.map(r => [r.youtube_id, [r.channel, r.channel_id]]));
    expect(by.get(id11(1))).toEqual(['AI Engineer', 'UCLKPca3kwwd-B59HNr-_lvA']);
    expect(by.get(id11(2))).toEqual(['', '']);
    expect(by.get(id11(3))).toEqual(['', '']);
    const [header, ...records] = parseCsvRecords(toCandidateCsv(result.rows));
    const row = records.find(r => r[0] === id11(1)) ?? [];
    expect([row[header.indexOf('channel')], row[header.indexOf('channel_id')]]).toEqual(['AI Engineer', 'UCLKPca3kwwd-B59HNr-_lvA']);
  });
});

describe('discover: dedupe', () => {
  it('skips ids in the collection or the CSVs, and ids an earlier source already listed, before any dated call', async () => {
    const q = 'vLLM talk';
    const yt = fakeYtdlp({ [LC]: [{ id: id11(1) }, { id: id11(2) }, { id: id11(3) }], [searchUrl(q)]: [{ id: id11(3) }, { id: id11(4) }] });
    const result = await run(talks(), sourcesOf(talks(), [q]).filter(s => s.kind !== 'playlist' || s.id !== 'PLAbpqky-bKtc'), yt.run, new Set([id11(1), id11(2)]));
    expect(result.rows.map(r => [r.youtube_id, r.source.id])).toEqual([[id11(3), 'PLfaIDFEXuae2uJrYpdMZz_HbFfCfYIlVR'], [id11(4), q]]);
    expect(result.counts.map(c => c.known)).toEqual([2, 1]);
    expect(yt.dated()).toBe(2);
  });
});

describe('discover: filters', () => {
  it.each([
    ['unavailable', { fails: true }, 'unavailable'],
    ['short (under 10 min)', { duration: 599 }, 'short'],
    ['keynote', { title: 'Opening Keynote: The Agent Era' }, 'keynote'],
    ['highlight', { title: 'Interrupt 2026 Highlights' }, 'highlight'],
    ['band: 10-15 min', { duration: 899 }, 'band'],
    ['band: over an hour', { duration: 3601 }, 'band'],
    ['in band', { duration: 900 }, ''],
  ])('curated: %s', async (_label, video, reason) => {
    const yt = fakeYtdlp({ [LC]: [{ id: id11(1), ...video }] });
    const [row] = (await run(talks(), sourcesOf(talks(), []).slice(0, 1), yt.run)).rows;
    expect(row.reason).toBe(reason);
    expect(row.selected).toBe(reason ? 'false' : '');
  });

  it('policy all keeps shorts, keynotes, highlights and any length; only unavailable is filtered', async () => {
    expect(['short', 'keynote', 'highlight', 'band'].map((_, i) => reasonOf('all', ['Keynote', 'Highlights', 'x', 'y'][i], [60, 1800, 1800, 7200][i], true))).toEqual(['', '', '', '']);
    expect(reasonOf('all', 'x', 1800, false)).toBe('unavailable');
  });
});

describe('discover: channels, verify rows and queries', () => {
  it('a channel row lists https://www.youtube.com/channel/<id>/videos; policy all keeps a short upload', async () => {
    const url = 'https://www.youtube.com/channel/UCtVTmZdo7U1RzUWm4F0WWBQ/videos';
    const yt = fakeYtdlp({ [url]: [{ id: id11(1), duration: 120, uploadedDays: 3 }, { id: id11(2), uploadedDays: 45 }] });
    const result = await run(openrig(), sourcesOf(openrig(), []), yt.run);
    expect(yt.calls[0]).toEqual(['--flat-playlist', '-J', '--extractor-args', 'youtubetab:approximate_date', url]);
    expect(result.rows.map(r => [r.youtube_id, r.reason, r.source.id])).toEqual([[id11(1), '', 'UCtVTmZdo7U1RzUWm4F0WWBQ']]);
  });

  it('a failing verify row is reported and never fatal; a failing ordinary row makes the run incomplete', async () => {
    const sources = sourcesOf(talks(), []);
    expect(sources.map(s => s.id)).toEqual(['PLfaIDFEXuae2uJrYpdMZz_HbFfCfYIlVR', 'PLAbpqky-bKtc']); // the inactive row is not listed
    const verifyFails = await run(talks(), sources, fakeYtdlp({ [LC]: [{ id: id11(1) }], [QCON]: 'fail' }).run);
    expect(verifyFails.incomplete).toBe(false);
    expect(verifyFails.problems).toEqual([expect.stringMatching(/^verify QCon AI Boston \(PLAbpqky-bKtc\): not listed .*never fatal$/)]);
    expect(verifyFails.rows).toHaveLength(1);
    const ordinaryFails = await run(talks(), sources, fakeYtdlp({ [LC]: 'fail', [QCON]: [{ id: id11(2) }] }).run);
    expect(ordinaryFails.incomplete).toBe(true);
    expect(ordinaryFails.rows.map(r => r.youtube_id)).toEqual([id11(2)]);
  });

  it('a query runs as the this-month search, first 50; 0 found across every query makes the run incomplete (1.7a)', async () => {
    const qs = ['agent memory talk', 'vLLM talk'];
    const sources = sourcesOf(talks(), qs).filter(s => s.kind === 'query');
    const some = fakeYtdlp({ [searchUrl(qs[0])]: [], [searchUrl(qs[1])]: [{ id: id11(1) }] });
    const ok = await run(talks(), sources, some.run);
    expect(some.calls[0]).toEqual(['--flat-playlist', '-J', '--extractor-args', 'youtubetab:approximate_date', '--playlist-end', '50', searchUrl(qs[0])]);
    expect(ok.incomplete).toBe(false);
    const none = await run(talks(), sources, fakeYtdlp({ [searchUrl(qs[0])]: [], [searchUrl(qs[1])]: [] }).run);
    expect(none.incomplete).toBe(true);
    expect(none.problems).toEqual([expect.stringContaining('queries found 0 videos across 2 queries')]);
  });
});

describe('the candidate CSV', () => {
  it('has the 2026.csv columns, then source and views_per_day; candidates first by views per day; conference columns from the seed row', async () => {
    const q = 'vLLM talk';
    const yt = fakeYtdlp({
      [LC]: [{ id: id11(1), views: 100, uploadedDays: 10 }, { id: id11(2), duration: 300 }],
      [searchUrl(q)]: [{ id: id11(3), title: 'A "quoted", title', views: 5000, uploadedDays: 5 }],
    });
    const result = await run(talks(), sourcesOf(talks(), [q]).filter(s => s.id !== 'PLAbpqky-bKtc'), yt.run);
    const [header, ...records] = parseCsvRecords(toCandidateCsv(result.rows));
    expect(header).toEqual([...TALK_CSV_COLUMNS, 'source', 'views_per_day', 'date_confirmed', 'channel', 'channel_id']);
    expect(CANDIDATE_COLUMNS).toHaveLength(18);
    const col = (r: string[], c: string) => r[header.indexOf(c)];
    expect(records.map(r => [col(r, 'youtube_id'), col(r, 'selected'), col(r, 'reason'), col(r, 'views_per_day')])).toEqual([
      [id11(3), '', '', '1000'], [id11(1), '', '', '10'], [id11(2), 'false', 'short', '100'],
    ]);
    const lc = records[1];
    expect([col(lc, 'conference'), col(lc, 'conference_slug'), col(lc, 'year'), col(lc, 'source'), col(lc, 'url')])
      .toEqual(['LangChain Interrupt 2026', 'langchain-interrupt', '2026', 'PLfaIDFEXuae2uJrYpdMZz_HbFfCfYIlVR', `https://www.youtube.com/watch?v=${id11(1)}`]);
    expect([col(records[0], 'conference'), col(records[0], 'year'), col(records[0], 'title'), col(records[0], 'source')]).toEqual(['', '', 'A "quoted", title', q]);
    expect(col(lc, 'published_at')).toMatch(/^2026-12-10T\d\d:\d\d:\d\dZ$/);
  });
});

describe('main', () => {
  const deps = (over: Partial<MainDeps> = {}): MainDeps & { lines: string[]; written: Record<string, string> } => {
    const lines: string[] = [];
    const written: Record<string, string> = {};
    return {
      lines, written,
      ytdlp: fakeYtdlp({ [LC]: [{ id: id11(1) }, { id: id11(9) }], [QCON]: 'fail' }).run,
      readFile: p => (p.endsWith('queries.yml') ? 'queries: []\n' : SEEDS),
      writeFile: (p, text) => { written[p] = text; },
      collectionIds: async () => new Set([id11(9)]),
      csvIds: () => new Set<string>(),
      now: () => NOW,
      log: line => lines.push(line),
      ...over,
    };
  };
  const argv = (...extra: string[]) => ['node', 'discover.ts', '--seeds', 'seeds.yml', '--collection', 'talks', '--out', 'out.csv', ...extra];

  it('prints the usage without the required flags, or with a bad --window-days', async () => {
    for (const a of [['node', 'discover.ts'], argv('--window-days', 'x')]) {
      const d = deps();
      expect(await main(a, d)).toBe(2);
      expect(d.lines[0]).toMatch(/^usage:/);
    }
  });

  it('writes the CSV, prints counts per source and the totals, and exits 0 when only a verify row failed', async () => {
    const d = deps();
    expect(await main(argv(), d)).toBe(0);
    expect(d.lines[0]).toBe('collection talks (curated): 1 videos in the collection, 0 ids in docs/talks/*.csv; window 60 days');
    expect(d.lines).toContainEqual(expect.stringMatching(/^playlist LangChain Interrupt 2026: found 2, known 1, outside the window 0 .*1 dated calls, 0 unconfirmed\), filtered 0, candidates 1$/));
    expect(d.lines).toContainEqual(expect.stringMatching(/^TOTAL 2 sources \(1 failed\): found 2, known 1, .*candidates 1$/));
    expect(d.lines[d.lines.length - 1]).toBe('DONE: wrote 1 rows to out.csv');
    expect(d.written['out.csv'].split('\n')[1]).toMatch(new RegExp(`^${id11(1)},,,`));
  });

  it('the talks CSVs dedupe a curated collection only: an id there but not in openrig is kept for openrig (OPENRIG R2)', async () => {
    const channel = 'https://www.youtube.com/channel/UCtVTmZdo7U1RzUWm4F0WWBQ/videos';
    const inTalksCsv = id11(7);
    const listings = { [LC]: [{ id: inTalksCsv }, { id: id11(1) }], [QCON]: [], [channel]: [{ id: inTalksCsv, uploadedDays: 3 }] };
    const csvIds = jest.fn(() => new Set([inTalksCsv]));
    const talksRun = deps({ ytdlp: fakeYtdlp(listings).run, collectionIds: async () => new Set<string>(), csvIds });
    expect(await main(argv(), talksRun)).toBe(0);
    expect(talksRun.written['out.csv']).not.toContain(inTalksCsv);
    expect(talksRun.lines[0]).toContain('1 ids in docs/talks/*.csv');
    const openrigRun = deps({ ytdlp: fakeYtdlp(listings).run, collectionIds: async () => new Set<string>(), csvIds });
    const openrigArgv = ['node', 'discover.ts', '--seeds', 'seeds.yml', '--collection', 'openrig', '--out', 'out.csv'];
    expect(await main(openrigArgv, openrigRun)).toBe(0);
    expect(openrigRun.written['out.csv']).toContain(inTalksCsv);
    expect(openrigRun.lines[0]).toContain('the docs/talks/*.csv ids not used (policy all)');
    expect(csvIds).toHaveBeenCalledTimes(1);
  });

  it('openrig still dedupes against its own collection', async () => {
    const channel = 'https://www.youtube.com/channel/UCtVTmZdo7U1RzUWm4F0WWBQ/videos';
    const d = deps({ ytdlp: fakeYtdlp({ [channel]: [{ id: id11(7) }, { id: id11(8) }] }).run, collectionIds: async () => new Set([id11(7)]) });
    expect(await main(['node', 'discover.ts', '--seeds', 'seeds.yml', '--collection', 'openrig', '--out', 'out.csv'], d)).toBe(0);
    expect(d.written['out.csv']).not.toContain(id11(7));
    expect(d.written['out.csv']).toContain(id11(8));
  });

  it('a bad seeds file or an unreadable collection is exit 2 with nothing written', async () => {
    const bad = deps({ readFile: () => 'version: 2\ncollections: {}\n' });
    expect(await main(argv(), bad)).toBe(2);
    expect(bad.written).toEqual({});
    const noKey = deps({ collectionIds: async () => { throw new Error('cannot read the API key file'); } });
    expect(await main(argv(), noKey)).toBe(2);
    expect(noKey.lines).toContain('FAILED dedupe: cannot read the API key file');
    expect(noKey.written).toEqual({});
  });

  it('queries that find nothing: INCOMPLETE, exit 1, the CSV still written', async () => {
    const d = deps({ readFile: p => (p.endsWith('queries.yml') ? 'queries:\n  - vLLM talk\n' : SEEDS), ytdlp: fakeYtdlp({ [LC]: [{ id: id11(1) }], [QCON]: [], [searchUrl('vLLM talk')]: [] }).run });
    expect(await main(argv('--queries', 'queries.yml'), d)).toBe(1);
    expect(d.lines.slice(-2)).toEqual(['wrote 1 rows to out.csv', 'INCOMPLETE: 0 unconfirmed, 1 other problem(s)']);
    expect(d.lines.some(l => l.startsWith('DONE'))).toBe(false);
    expect(d.written['out.csv']).toBeDefined();
  });

  it('unconfirmed rows: written with date_confirmed no, the last line INCOMPLETE: N unconfirmed, exit 1, never DONE (1.7b)', async () => {
    const d = deps({ ytdlp: fakeYtdlp({ [LC]: [{ id: id11(1), transient: 'ERROR: HTTP Error 429: Too Many Requests' }, { id: id11(2) }], [QCON]: [] }).run });
    expect(await main(argv(), d)).toBe(1);
    expect(d.lines[d.lines.length - 1]).toBe('INCOMPLETE: 1 unconfirmed');
    expect(d.lines.some(l => l.startsWith('DONE'))).toBe(false);
    const [header, ...records] = parseCsvRecords(d.written['out.csv']);
    const at = header.indexOf('date_confirmed');
    expect(records.map(r => [r[0], r[at]]).sort()).toEqual([[id11(1), 'no'], [id11(2), 'yes']]);
  });
});
