import { describe, it, expect } from '@jest/globals';
import { CANDIDATE_COLUMNS } from '../../../../scripts/talks/discover';
import { parseSeeds, SeedCollection } from '../../../../scripts/talks/seeds';
import {
  Caps, Conference, DEFAULTS, digest, gbOf, main, MainDeps, minutesOf, parseArgs, parseCandidates, resolveEvent, reviewPath,
  REVIEW_COLUMNS, select, toIdsCsv, toSelectionCsv,
} from '../../../../scripts/talks/select';
import { parseCsvRecords, parseTalksCsv, TALK_CSV_COLUMNS } from '../../../../src/scripts/talks/csv';

const TALKS_ID = '4282d397-a7f1-4e9f-bd3a-cdb4fc81887f';
const OPENRIG_ID = '0b6f0b1e-2a3c-4d5e-8f90-123456789abc';
const AIE = 'UCLKPca3kwwd-B59HNr-_lvA';
const OTHER = 'UCC5taa85VwdWKfpGTYOAHXQ';

const SEEDS = `
version: 2
collections:
  talks:
    id: ${TALKS_ID}
    policy: curated
    window_days: 60
    playlists:
      - { url: "https://www.youtube.com/playlist?list=PLfaIDFEXuae2uJrYpdMZz_HbFfCfYIlVR", label: "LangChain Interrupt 2026", slug: langchain-interrupt, year: 2026, active: true }
    events:
      - { slug: ai-engineer-code-summit, conference: "AI Engineer Code Summit", channel_id: ${AIE} }
      - { slug: ray-summit, conference: "Ray Summit", title: "\\\\bRay Summit\\\\b" }
  openrig:
    id: ${OPENRIG_ID}
    policy: all
    window_days: 60
    weekly_cap: { videos: 3, minutes: 50 }
    channels:
      - { channel_id: ${OTHER}, url: "https://www.youtube.com/channel/${OTHER}/videos", label: "OpenRig", active: true }
`;
const [TALKS, OPENRIG] = parseSeeds(SEEDS);
const LIVE: Conference[] = [
  { slug: 'langchain-interrupt', label: 'LangChain Interrupt' },
  { slug: 'ai-engineer-worlds-fair', label: "AI Engineer World's Fair" },
  { slug: 'ai-engineer-europe', label: 'AI Engineer Europe' },
  { slug: 'openai-devday', label: 'OpenAI DevDay' },
];

const caps = (over: Partial<Caps> = {}): Caps => ({
  maxTalks: DEFAULTS.maxTalks, maxMinutes: null, maxGb: DEFAULTS.maxGb, monthUsedGb: 1, monthStopGb: DEFAULTS.monthStopGb,
  mbPerMin: DEFAULTS.mbPerMin, usdPerMin: DEFAULTS.usdPerMin, floor: DEFAULTS.floor, perSourceCap: DEFAULTS.perSourceCap,
  allowUnconfirmed: false, ...over,
});

interface Row { id: string; score?: number | ''; vpd?: number; minutes?: number; source?: string; slug?: string; conference?: string;
  title?: string; filtered?: string; confirmed?: string; channel?: string; channelId?: string; published?: string }

let n = 0;
const vid = () => `vid${String((n += 1)).padStart(8, '0')}`;
const LC_SOURCE = 'PLfaIDFEXuae2uJrYpdMZz_HbFfCfYIlVR';

/** A candidate CSV as discover.ts writes it, with the judge's columns appended when `judged`. */
function csv(rows: Row[], judged = true): string {
  const header = [...CANDIDATE_COLUMNS, ...(judged ? ['score', 'judge_reason'] : [])];
  const q = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = rows.map(r => {
    const v: Record<string, string> = {
      youtube_id: r.id, selected: r.filtered ? 'false' : '', reason: r.filtered ?? '',
      conference: r.slug ? (r.conference ?? 'LangChain Interrupt 2026') : '', conference_slug: r.slug ?? '', year: r.slug ? '2026' : '',
      event_label: '', title: r.title ?? `Talk ${r.id}`, speakers: '', url: `https://www.youtube.com/watch?v=${r.id}`,
      published_at: r.published ?? '2026-12-01T10:00:00Z', duration_seconds: String((r.minutes ?? 25) * 60), views: '1000',
      source: r.source ?? LC_SOURCE, views_per_day: String(r.vpd ?? 10), date_confirmed: r.confirmed ?? 'yes',
      channel: r.channel ?? '', channel_id: r.channelId ?? '', score: r.score === undefined ? '7' : String(r.score),
      judge_reason: 'Practitioner talk with production numbers.',
    };
    return header.map(h => q(v[h] ?? '')).join(',');
  });
  return `${[header.join(','), ...lines].join('\n')}\n`;
}

const run = (rows: Row[], c: Caps = caps(), collection: SeedCollection = TALKS, live = LIVE) =>
  select(collection, parseCandidates(csv(rows, collection.policy === 'curated'), collection), c, live);
const outcome = (sel: ReturnType<typeof run>, id: string) => sel.rows.find(r => r.id === id)?.outcome;

describe('select: score and selection (§13.3)', () => {
  it('ranks by score, then views per day, then youtube_id', () => {
    const ids = ['vidC', 'vidA', 'vidB', 'vidD'].map(s => s.padEnd(11, '0'));
    const sel = run([
      { id: ids[0], score: 6, vpd: 5 }, { id: ids[1], score: 6, vpd: 5 }, { id: ids[2], score: 6, vpd: 50 }, { id: ids[3], score: 9, vpd: 1 },
    ].map(r => ({ ...r, slug: 'langchain-interrupt' })));
    expect(sel.picked.map(r => r.id)).toEqual([ids[3], ids[2], ids[1], ids[0]]);
  });

  it('the per-conference floor keeps a small event in under a tight cap, then the rest go by score', () => {
    const big = Array.from({ length: 6 }, () => ({ id: vid(), score: 9, slug: 'langchain-interrupt', source: 'PLbig' }));
    const small = Array.from({ length: 4 }, () => ({ id: vid(), score: 3, slug: 'openai-devday', conference: 'OpenAI DevDay 2026', source: 'PLsmall' }));
    const sel = run([...big, ...small], caps({ maxTalks: 6 }));
    expect(sel.picked.filter(r => r.slug === 'openai-devday')).toHaveLength(3);
    expect(sel.picked.filter(r => r.slug === 'langchain-interrupt')).toHaveLength(3);
    expect(outcome(sel, small[3].id)).toBe('weekly talk cap');
    const roomy = run([...big, ...small], caps({ maxTalks: 40 }));
    expect(roomy.picked.map(r => r.id).slice(0, 6)).toEqual(big.map(r => r.id));
  });

  it('caps any one source at --per-source-cap; that is a skip, not a stop', () => {
    const one = Array.from({ length: 5 }, () => ({ id: vid(), score: 8, slug: 'langchain-interrupt', source: 'PLone' }));
    const other = { id: vid(), score: 2, slug: 'langchain-interrupt', source: 'PLtwo' };
    const sel = run([...one, other], caps({ perSourceCap: 3, floor: 0 }));
    expect(sel.picked.map(r => r.id)).toEqual([...one.slice(0, 3).map(r => r.id), other.id]);
    expect(outcome(sel, one[4].id)).toBe('per-source cap');
  });

  it.each([0, 1])('a row the source cap rules out never stops the selection for rows that fit (review, floor %i)', floor => {
    const a1 = { id: vid(), score: 9, minutes: 1, slug: 'langchain-interrupt', source: 'PLa' };
    const a2 = { id: vid(), score: 8, minutes: 100, slug: 'langchain-interrupt', source: 'PLa' };
    const b1 = { id: vid(), score: 7, minutes: 1, slug: 'langchain-interrupt', source: 'PLb' };
    const sel = run([a1, a2, b1], caps({ floor, perSourceCap: 1, maxGb: 0.01, mbPerMin: 1 }));
    expect(sel.picked.map(r => r.id)).toEqual([a1.id, b1.id]);
    expect(outcome(sel, a2.id)).toBe('per-source cap');
  });

  it('a hard zero from the judge is never selected; discover\'s filtered rows stay filtered', () => {
    const zero = { id: vid(), score: 0, slug: 'langchain-interrupt' };
    const short = { id: vid(), score: '' as const, slug: 'langchain-interrupt', filtered: 'short' };
    const sel = run([zero, short]);
    expect(outcome(sel, zero.id)).toBe('judged 0');
    expect(outcome(sel, short.id)).toBe('filtered');
    expect(sel.picked).toHaveLength(0);
  });

  it('an unconfirmed date is skipped unless --allow-unconfirmed (1.7b)', () => {
    const row = { id: vid(), slug: 'langchain-interrupt', confirmed: 'no' };
    expect(outcome(run([row]), row.id)).toBe('unconfirmed date');
    expect(outcome(run([row], caps({ allowUnconfirmed: true })), row.id)).toBe('selected');
  });
});

describe('select: caps (§13.3)', () => {
  it('stops at --max-talks; everything after carries the cap', () => {
    const rows = Array.from({ length: 45 }, (_, i) => ({ id: vid(), score: 9 - (i % 9), slug: 'langchain-interrupt', source: `PL${i}` }));
    const sel = run(rows);
    expect(sel.picked).toHaveLength(40);
    expect(sel.rows.filter(r => r.outcome === 'weekly talk cap')).toHaveLength(5);
  });

  it('stops at the weekly GB estimate: 0.5 GB at 0.45 MB/min is 1111 minutes', () => {
    expect(gbOf(1111, 0.45)).toBeLessThanOrEqual(0.5);
    expect(gbOf(1112, 0.45)).toBeGreaterThan(0.5);
    const rows = Array.from({ length: 30 }, (_, i) => ({ id: vid(), score: 8, minutes: 50, slug: 'langchain-interrupt', source: `PL${i}` }));
    const sel = run(rows);
    expect(sel.picked).toHaveLength(22);
    expect(sel.minutes).toBe(1100);
    expect(sel.rows.filter(r => r.outcome === 'weekly GB cap')).toHaveLength(8);
  });

  it('the month stop: reading + estimate stays at or under 8 GB', () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ id: vid(), score: 8, minutes: 100, slug: 'langchain-interrupt', source: `PL${i}` }));
    const sel = run(rows, caps({ monthUsedGb: 7.8 }));
    expect(sel.picked).toHaveLength(4);
    expect(sel.gbLimit).toBeCloseTo(0.2);
    expect(sel.rows.filter(r => r.outcome === 'month GB stop')).toHaveLength(6);
    const over = run(rows, caps({ monthUsedGb: 8.1 }));
    expect(over.picked).toHaveLength(0);
    expect(over.rows.every(r => r.outcome === 'month GB stop')).toBe(true);
  });

  it('billed minutes round up per video; charge at $0.01/min', () => {
    expect(minutesOf(61)).toBe(2);
    const sel = run([{ id: vid(), minutes: 25, slug: 'langchain-interrupt' }]);
    expect(sel.usd).toBeCloseTo(0.25);
  });
});

describe('select: conferences and new slugs (1.7c)', () => {
  it('a playlist row keeps its seeds slug and takes the live label; an unknown seeds slug is a new slug', () => {
    const known = { id: vid(), slug: 'langchain-interrupt', conference: 'LangChain Interrupt 2026 (incl. London)' };
    const fresh = { id: vid(), slug: 'cncf-agentics-day', conference: 'CNCF — Agentics Day: MCP + Agents 2026 (NA)', source: 'PLcncf' };
    const sel = run([known, fresh]);
    const by = new Map(sel.picked.map(r => [r.id, r]));
    expect(by.get(known.id)).toMatchObject({ conference: 'LangChain Interrupt', newSlug: false });
    expect(by.get(fresh.id)).toMatchObject({ slug: 'cncf-agentics-day', newSlug: true });
  });

  it('a query row naming a live conference in its title gets that slug (longest label wins, punctuation and quotes ignored)', () => {
    const title = 'Scaling evals at AI Engineer World’s Fair 2026 — Jane Doe, Acme';
    expect(resolveEvent(title, '', '2026-12-01T00:00:00Z', LIVE, [])).toEqual({ conference: "AI Engineer World's Fair", slug: 'ai-engineer-worlds-fair', year: '2026' });
    expect(resolveEvent('Agents at AI Engineer Europe', '', '2026-11-03T00:00:00Z', LIVE, [])?.year).toBe('2026');
    expect(resolveEvent('AI Engineering for beginners', '', '2026-11-03T00:00:00Z', LIVE, [])).toBeNull();
  });

  it('seeds events map an uploader channel straight to its slug, or a title regex; the year falls back to published_at', () => {
    const byChannel = resolveEvent('Inference Engineering for Coding Agents — Philip Kiely, Baseten', AIE, '2026-11-20T00:00:00Z', LIVE, TALKS.events);
    expect(byChannel).toEqual({ conference: 'AI Engineer Code Summit', slug: 'ai-engineer-code-summit', year: '2026' });
    expect(resolveEvent('Fault-tolerant RL at Ray Summit 2025', OTHER, '2026-11-20T00:00:00Z', LIVE, TALKS.events)?.year).toBe('2025');
    expect(resolveEvent('A talk', OTHER, '2026-11-20T00:00:00Z', LIVE, TALKS.events)).toBeNull();
  });

  it('a title naming no event is skipped and grouped by uploader in the digest as a seeds suggestion', () => {
    const rows = [
      { id: vid(), title: 'Build a 1-Person Business with AI Agents', channel: 'Some Creator', channelId: OTHER, source: 'agents in production conference talk' },
      { id: vid(), title: 'AI Agents Are Dead', channel: 'Some Creator', channelId: OTHER, source: 'agents in production conference talk' },
      { id: vid(), title: 'Proactive Agent Engineering — Sydney Runkle, LangChain', source: 'LangGraph agents talk' },
      { id: vid(), title: 'Inference Engineering for Coding Agents — Philip Kiely, Baseten', channel: 'AI Engineer', channelId: AIE, source: 'vLLM conference talk' },
    ];
    const sel = run(rows);
    expect(rows.slice(0, 3).map(r => outcome(sel, r.id))).toEqual(['no event named', 'no event named', 'no event named']);
    expect(sel.picked.map(r => [r.id, r.slug, r.newSlug])).toEqual([[rows[3].id, 'ai-engineer-code-summit', true]]);
    const text = digest(TALKS, sel, caps(), []);
    expect(text).toContain(`suggested channels (no event named, by uploader): Some Creator [${OTHER}] 2, (unknown channel) 1`);
    expect(text).toContain("new slugs: ai-engineer-code-summit (AI Engineer Code Summit) 1; under D1 these wait for the owner's word");
  });
});

describe('select: outputs', () => {
  it('the selection is exactly the 2026.csv shape, selected=true and reason \'\', and parseTalksCsv reads it back', () => {
    const rows = [{ id: vid(), slug: 'langchain-interrupt', title: 'Agents, "in production"' }, { id: vid(), slug: 'openai-devday', conference: 'OpenAI DevDay 2026' }];
    const text = toSelectionCsv(run(rows).picked);
    expect(parseCsvRecords(text)[0]).toEqual([...TALK_CSV_COLUMNS]);
    const parsed = parseTalksCsv(text);
    expect(parsed.map(r => [r.youtube_id, r.selected, r.reason, r.conference_slug, r.year])).toEqual([
      [rows[0].id, true, '', 'langchain-interrupt', 2026], [rows[1].id, true, '', 'openai-devday', 2026]]);
    expect(parsed[0].title).toBe('Agents, "in production"');
    expect(parsed[1].conference).toBe('OpenAI DevDay');
  });

  it('the digest follows §1.7\'s order', () => {
    const sel = run([{ id: vid(), slug: 'langchain-interrupt' }, { id: vid(), filtered: 'short', score: '' }]);
    const heads = digest(TALKS, sel, caps(), ['x']).trimEnd().split('\n').map(l => l.split(':')[0]);
    expect(heads).toEqual(['talks (curated) selection', 'found', 'filtered', 'judged', 'selected', 'charged estimate', 'GB estimate',
      'skipped', 'new slugs', 'suggested channels (no event named, by uploader)', 'wallet after', 'note']);
  });
});

describe('select: policy all (OPENRIG R2/R3)', () => {
  it('needs no judge columns, takes the oldest first up to the seeds weekly_cap, and writes the one-column ids CSV', () => {
    const rows = [
      { id: vid(), published: '2026-12-03T00:00:00Z', minutes: 10 },
      { id: vid(), published: '2026-12-01T00:00:00Z', minutes: 10 },
      { id: vid(), published: '2026-12-02T00:00:00Z', minutes: 10 },
      { id: vid(), published: '2026-12-04T00:00:00Z', minutes: 10 },
    ].map(r => ({ ...r, source: OTHER }));
    const sel = run(rows, caps(), OPENRIG, []);
    expect(sel.picked.map(r => r.id)).toEqual([rows[1].id, rows[2].id, rows[0].id]);
    expect(outcome(sel, rows[3].id)).toBe('weekly talk cap');
    expect(toIdsCsv(sel.picked)).toBe(`youtube_id\n${rows[1].id}\n${rows[2].id}\n${rows[0].id}\n`);
    expect(digest(OPENRIG, sel, caps(), [])).toContain('judged: none (policy all)');
  });

  it('the weekly_cap minutes stop it too', () => {
    const rows = [{ id: vid(), minutes: 30 }, { id: vid(), minutes: 30 }].map((r, i) => ({ ...r, published: `2026-12-0${i + 1}T00:00:00Z` }));
    const sel = run(rows, caps(), OPENRIG, []);
    expect(sel.picked).toHaveLength(1);
    expect(outcome(sel, rows[1].id)).toBe('weekly minutes cap');
  });
});

describe('seeds: weekly_cap and events', () => {
  it('parses both and leaves them empty when absent', () => {
    expect(OPENRIG.weeklyCap).toEqual({ videos: 3, minutes: 50 });
    expect(TALKS.weeklyCap).toBeNull();
    expect(TALKS.events.map(e => [e.slug, e.channelId, e.title?.source ?? null])).toEqual([
      ['ai-engineer-code-summit', AIE, null], ['ray-summit', null, '\\bRay Summit\\b']]);
  });

  it('reports bad entries together', () => {
    const bad = SEEDS.replace('weekly_cap: { videos: 3, minutes: 50 }', 'weekly_cap: { videos: 0 }')
      .replace(`- { slug: ray-summit, conference: "Ray Summit", title: "\\\\bRay Summit\\\\b" }`, '- { slug: Ray, title: "(" }');
    let message = '';
    try { parseSeeds(bad); } catch (error: unknown) { message = (error as Error).message; }
    expect(message.split('\n').sort()).toEqual([
      'collections.openrig.weekly_cap: must be { videos: <n>, minutes: <n> }, positive integers',
      'collections.talks.events[1].conference: required',
      'collections.talks.events[1].slug: a lower-case conference slug is required',
      'collections.talks.events[1].title: not a valid regex',
    ]);
  });
});

describe('select: CLI', () => {
  const deps = (files: Record<string, string>, conferences: Conference[] | Error = LIVE) => {
    const written: Record<string, string> = {};
    const lines: string[] = [];
    const d: MainDeps = {
      readFile: p => { if (files[p] === undefined) throw new Error(`ENOENT ${p}`); return files[p]; },
      writeFile: (p, t) => { written[p] = t; },
      fetchConferences: async () => { if (conferences instanceof Error) throw conferences; return conferences; },
      log: l => { lines.push(l); },
    };
    return { d, written, lines };
  };
  const argv = (...extra: string[]) => ['node', 'select.ts', '--seeds', 's.yml', '--collection', 'talks', '--candidates', 'c.csv',
    '--out', 'w/selection.csv', '--digest', 'w/digest.txt', '--month-used-gb', '1.2', ...extra];

  it('writes the selection, the review CSV beside it and the digest; exit 0', async () => {
    const id = vid();
    const { d, written, lines } = deps({ 's.yml': SEEDS, 'c.csv': csv([{ id, slug: 'langchain-interrupt' }]) });
    expect(await main(argv(), d)).toBe(0);
    expect(Object.keys(written).sort()).toEqual(['w/digest.txt', 'w/selection-review.csv', 'w/selection.csv']);
    expect(reviewPath('w/selection.csv')).toBe('w/selection-review.csv');
    expect(parseCsvRecords(written['w/selection-review.csv'])[0]).toEqual([...REVIEW_COLUMNS]);
    expect(parseCsvRecords(written['w/selection-review.csv'])[1].slice(0, 2)).toEqual([id, 'selected']);
    expect(lines).toContain('GB estimate: 0.01 GB at 0.45 MB/min (weekly cap 0.5 GB; month: reading 1.2 + 0.01 = 1.21 of 8 GB)');
  });

  it('a candidate CSV without the judge\'s columns, or with a bad score, is exit 2 with nothing written', async () => {
    const id = vid();
    for (const text of [csv([{ id, slug: 'langchain-interrupt' }], false), csv([{ id, slug: 'langchain-interrupt', score: 11 }])]) {
      const { d, written, lines } = deps({ 's.yml': SEEDS, 'c.csv': text });
      expect(await main(argv(), d)).toBe(2);
      expect(written).toEqual({});
      expect(lines.join('\n')).toMatch(/missing column\(s\) score, judge_reason|score must be 0-10/);
    }
  });

  it('--month-used-gb is required (the owner\'s reading is never guessed); bad numbers are usage errors', () => {
    expect(parseArgs(argv().filter((a, i, all) => a !== '--month-used-gb' && all[i - 1] !== '--month-used-gb'))).toBe('--month-used-gb is required');
    expect(parseArgs(argv('--max-talks', '2.5'))).toBe('--max-talks must be a whole number >= 0');
    expect(parseArgs(argv('--bogus', '1'))).toBe('unknown flag(s) --bogus');
    expect(parseArgs(argv('--allow-unconfirmed'))).toMatchObject({ caps: { allowUnconfirmed: true, monthUsedGb: 1.2, maxTalks: 40 } });
  });

  it('when the live conference list cannot be read, every slug is flagged new and the digest says why', async () => {
    const { d, written } = deps({ 's.yml': SEEDS, 'c.csv': csv([{ id: vid(), slug: 'langchain-interrupt' }]) }, new Error('503'));
    expect(await main(argv(), d)).toBe(0);
    expect(written['w/digest.txt']).toContain('new slugs: langchain-interrupt (LangChain Interrupt 2026) 1');
    expect(written['w/digest.txt']).toContain('note: the live conference list could not be read (503); every slug is flagged new');
  });
});
