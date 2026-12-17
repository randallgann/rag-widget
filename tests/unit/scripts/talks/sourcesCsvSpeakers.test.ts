import { describe, it, expect } from '@jest/globals';

/**
 * TC2 (TALKS_COLLECTION_PLAN.md §10.2/§10.3): the source config, the speaker parser and the talks
 * CSV (round-trip, escaping, validation).
 */

import { SpeakerPattern, TALK_SOURCES, TalkSource, validateSources } from '../../../../src/scripts/talks/sources';
import { parseSpeakers } from '../../../../src/scripts/talks/speakers';
import { parseTalksCsv, TALK_CSV_COLUMNS, TalkRow, toCsv } from '../../../../src/scripts/talks/csv';

const base: TalkSource = { conference: 'X Conf', conference_slug: 'x-conf', year: 2026, take: 5, speakerPattern: 'none', playlistId: `PL${'a'.repeat(32)}` };

describe('sources', () => {
  it('the shipped source list is valid, in §3 order, with the three 13-character ids pinned (§10.9)', () => {
    expect(validateSources()).toEqual([]);
    expect(TALK_SOURCES.map(s => s.conference_slug)).toEqual([
      'ai-engineer-worlds-fair', 'ai-engineer-europe', 'kubecon-eu', 'google-cloud-next', 'microsoft-build',
      'pycon-us', 'google-io', 'code-with-claude', 'code-with-claude', 'openai-devday', 'langchain-interrupt', 'agntcon-mcpcon-eu',
    ]);
    const pinned = Object.fromEntries(['ai-engineer-worlds-fair', 'google-cloud-next', 'openai-devday'].map(slug => {
      const source = TALK_SOURCES.find(s => s.conference_slug === slug)!;
      expect(source.channelHandle).toBeUndefined();
      expect(source.titleContains).toBeUndefined();
      return [slug, source.playlistId];
    }));
    expect(pinned).toEqual({
      'ai-engineer-worlds-fair': 'PLDyBmFH9HlVc', 'google-cloud-next': 'PLFZU5nT4APFA', 'openai-devday': 'PLVE0XvC14ML8',
    });
    expect(TALK_SOURCES.find(s => s.conference_slug === 'agntcon-mcpcon-eu')!.take).toBe(0);
    expect(TALK_SOURCES.reduce((n, s) => n + s.take, 0)).toBe(534);
  });

  it.each([
    ['a playlist id too short to be one', { ...base, playlistId: 'PLDyBmFH9Hl' }, /not a playlist id/],
    ['a playlist id too long to be one', { ...base, playlistId: `PL${'a'.repeat(41)}` }, /not a playlist id/],
    ['a playlist id that is not PL…', { ...base, playlistId: `UU${'a'.repeat(22)}` }, /not a playlist id/],
    ['a playlist id with a character YouTube never uses', { ...base, playlistId: 'PLDyBmFH9HlV!' }, /not a playlist id/],
    ['both an id and a handle', { ...base, channelHandle: '@x', titleContains: ['y'] }, /either a playlistId or a channelHandle/],
    ['neither', { ...base, playlistId: undefined }, /either a playlistId or a channelHandle/],
    ['a handle without words', { ...base, playlistId: undefined, channelHandle: '@x', titleContains: [] }, /titleContains a list of words/],
    ['a bad slug', { ...base, conference_slug: 'X Conf' }, /conference_slug/],
    ['a take over one job', { ...base, take: 501 }, /take must be/],
    ['a bad year', { ...base, year: 26 }, /year/],
  ])('%s is refused', (_case, source, message) => {
    expect(validateSources([source as TalkSource]).join('\n')).toMatch(message);
  });

  it.each(['PLDyBmFH9HlVc', `PL${'a'.repeat(32)}`, `PL${'a'.repeat(40)}`, 'PL_-0123456789'])('the playlist id FORMAT %s is accepted; existence is the Data API\'s answer (§10.10)', playlistId => {
    expect(validateSources([{ ...base, playlistId }])).toEqual([]);
  });
});

type SpeakerCase = [SpeakerPattern, string, string[]];
const SPEAKER_CASES: SpeakerCase[] = [
    ['dash-suffix', 'Building Agents That Ship - Ada Lovelace', ['Ada Lovelace']],
    ['dash-suffix', 'Evals at Scale — Grace Hopper & Alan Turing', ['Grace Hopper', 'Alan Turing']],
    ['dash-suffix', 'eBPF for Everyone - Liz Rice, Isovalent', ['Liz Rice']],
    ['dash-suffix', 'Scaling Kubernetes – Jane van der Berg (Acme), John Smith', ['Jane van der Berg', 'John Smith']],
    ['dash-suffix', 'A talk with no speaker in the title', []],
    ['dash-suffix', 'Part 2 - Getting Started With MCP Servers Today In Production', []],
    ['pipe-suffix', 'Typing Python | Guido Van Rossum', ['Guido Van Rossum']],
    ['colon-prefix', 'Barbara Liskov: Data Abstraction Revisited', ['Barbara Liskov']],
    ['by-suffix', 'Rust in the Kernel by Miguel Ojeda', ['Miguel Ojeda']],
    ['none', 'Anything - Ada Lovelace', []],
];

describe('speakers (best-effort; empty when unknown)', () => {
  it.each(SPEAKER_CASES)('%s: "%s"', (pattern, title, speakers) => {
    expect(parseSpeakers(title, pattern)).toEqual(speakers);
  });
});

const row = (overrides: Partial<TalkRow> = {}): TalkRow => ({
  youtube_id: 'dQw4w9WgXcQ', selected: true, reason: '', conference: 'PyCon US', conference_slug: 'pycon-us', year: 2026,
  event_label: '', title: 'A talk', speakers: ['Ada Lovelace'], url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  published_at: '2026-05-20T10:00:00Z', duration_seconds: 1800, views: 1234, ...overrides,
});

describe('the talks CSV', () => {
  it('round-trips, with commas, quotes and line breaks in titles and several speakers', () => {
    const rows = [
      row({ title: 'Commas, "quotes" and\na line break', speakers: ['Ada Lovelace', 'Grace Hopper'] }),
      row({ youtube_id: 'aaaaaaaaaaa', selected: false, reason: 'below_take', event_label: 'London', speakers: [] }),
    ];
    const text = toCsv(rows);
    expect(text.split('\n')[0]).toBe(TALK_CSV_COLUMNS.join(','));
    expect(text).toContain('"Commas, ""quotes"" and\na line break"');
    expect(parseTalksCsv(text)).toEqual(rows);
  });

  it('accepts CRLF line endings and a BOM (a hand-edited file)', () => {
    const text = `\uFEFF${toCsv([row()]).replace(/\n/g, '\r\n')}`;
    expect(parseTalksCsv(text)).toEqual([row()]);
  });

  it('refuses a wrong header and reports every bad row with its line', () => {
    expect(() => parseTalksCsv('youtube_id,selected\n')).toThrow(/header must be exactly/);
    const bad = toCsv([row(), row({ youtube_id: 'short' }), row()]).replace('true,,PyCon', 'yes,,PyCon');
    expect(() => parseTalksCsv(bad)).toThrow(/line 2: selected must be true or false[\s\S]*line 3: youtube_id "short"[\s\S]*line 4: youtube_id dQw4w9WgXcQ appears twice/);
  });
});
