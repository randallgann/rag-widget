import { describe, it, expect, jest } from '@jest/globals';

/**
 * TC2 talks-metadata (TALKS_COLLECTION_PLAN.md §10.2/§10.3): the upsert is idempotent (a second
 * run writes nothing), videos not yet ingested are counted not created, other collections are
 * never touched, and nothing is written without --apply. The store is an in-memory stand-in for
 * the database that keeps each collection's videos apart.
 */

import { loadMetadata, MetadataStore, planMetadata, TalkMetadataValues, toPgTextArray } from '../../../../src/scripts/talks/metadata';
import { toCsv, TalkRow } from '../../../../src/scripts/talks/csv';
import { main } from '../../../../src/scripts/talks-metadata';

const TALKS = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const row = (youtubeId: string, overrides: Partial<TalkRow> = {}): TalkRow => ({
  youtube_id: youtubeId, selected: true, reason: '', conference: 'PyCon US', conference_slug: 'pycon-us', year: 2026, event_label: '',
  title: 'A talk', speakers: ['Ada Lovelace'], url: `https://www.youtube.com/watch?v=${youtubeId}`, published_at: '', duration_seconds: 1800, views: 1, ...overrides,
});

/** videos: collection -> youtube_id -> video ids; rows: video_id -> values (+ collection). */
function memoryStore(videos: Record<string, Record<string, string[]>>) {
  const rows = new Map<string, TalkMetadataValues & { collectionId: string }>();
  const store: MetadataStore = {
    async videosByYoutubeId(collectionId, youtubeIds) {
      const found = new Map<string, string[]>();
      for (const id of youtubeIds) if (videos[collectionId]?.[id]) found.set(id, videos[collectionId][id]);
      return found;
    },
    async existing(videoIds) {
      const current = new Map<string, TalkMetadataValues>();
      for (const id of videoIds) {
        const r = rows.get(id);
        if (r) current.set(id, { conference: r.conference, conference_slug: r.conference_slug, year: r.year, speakers: r.speakers, event_label: r.event_label });
      }
      return current;
    },
    async upsert(collectionId, list) {
      for (const r of list) rows.set(r.videoId, { ...r, collectionId });
      return list.length;
    },
  };
  return { store, rows };
}

const VIDEOS = {
  [TALKS]: { aaaaaaaaaa1: ['v1'], aaaaaaaaaa2: ['v2'], dupdupdupdu: ['v3', 'v4'] },
  [OTHER]: { aaaaaaaaaa9: ['v9'] },
};

describe('planMetadata / loadMetadata', () => {
  it('a first run inserts the matched rows; missing and ambiguous are counted, nothing created for them', async () => {
    const { store, rows } = memoryStore(VIDEOS);
    const csv = [row('aaaaaaaaaa1'), row('aaaaaaaaaa2', { speakers: [], event_label: 'Day 2' }), row('notingested'), row('dupdupdupdu'), row('aaaaaaaaaa3', { selected: false })];
    const { plan, written } = await loadMetadata(TALKS, csv, store, true);
    expect(plan.insert.map(p => p.youtubeId)).toEqual(['aaaaaaaaaa1', 'aaaaaaaaaa2']);
    expect(plan.missing).toEqual(['notingested']);
    expect(plan.ambiguous).toEqual(['dupdupdupdu']);
    expect(written).toBe(2);
    expect(rows.get('v2')).toMatchObject({ collectionId: TALKS, speakers: [], event_label: 'Day 2' });
    expect([...rows.keys()].sort()).toEqual(['v1', 'v2']);
  });

  it('is idempotent: the same CSV again writes nothing; a changed row is an update', async () => {
    const { store } = memoryStore(VIDEOS);
    await loadMetadata(TALKS, [row('aaaaaaaaaa1'), row('aaaaaaaaaa2')], store, true);
    const again = await loadMetadata(TALKS, [row('aaaaaaaaaa1'), row('aaaaaaaaaa2')], store, true);
    expect(again.written).toBe(0);
    expect(again.plan.unchanged).toEqual(['aaaaaaaaaa1', 'aaaaaaaaaa2']);
    const changed = await planMetadata(TALKS, [row('aaaaaaaaaa1', { speakers: ['Ada Lovelace', 'Grace Hopper'] })], store);
    expect(changed.update.map(u => u.youtubeId)).toEqual(['aaaaaaaaaa1']);
  });

  it('never touches another collection: its videos are not matched', async () => {
    const { store, rows } = memoryStore(VIDEOS);
    const { plan } = await loadMetadata(TALKS, [row('aaaaaaaaaa9')], store, true);
    expect(plan.missing).toEqual(['aaaaaaaaaa9']);
    expect(rows.size).toBe(0);
  });

  it('a dry run plans but writes nothing', async () => {
    const { store, rows } = memoryStore(VIDEOS);
    const upsert = jest.spyOn(store, 'upsert');
    const { plan, written } = await loadMetadata(TALKS, [row('aaaaaaaaaa1')], store, false);
    expect(plan.insert).toHaveLength(1);
    expect(written).toBe(0);
    expect(upsert).not.toHaveBeenCalled();
    expect(rows.size).toBe(0);
  });

  it('speakers become an escaped Postgres text[] literal', () => {
    expect(toPgTextArray([])).toBe('{}');
    expect(toPgTextArray(['Ada Lovelace', 'Dwayne "The Rock" O\\Neil'])).toBe('{"Ada Lovelace","Dwayne \\"The Rock\\" O\\\\Neil"}');
  });
});

describe('the CLI', () => {
  it('without a collection id (or with a bad one) it prints the usage and never opens the database', async () => {
    const open = jest.fn();
    const lines: string[] = [];
    expect(await main(['node', 'x'], async () => '', l => lines.push(l), open as never)).toBe(2);
    expect(await main(['node', 'x', '--collection', 'nope'], async () => '', l => lines.push(l), open as never)).toBe(2);
    expect(lines[0]).toMatch(/^usage:/);
    expect(open).not.toHaveBeenCalled();
  });

  it('a bad CSV is refused before the database is opened', async () => {
    const open = jest.fn();
    const lines: string[] = [];
    expect(await main(['node', 'x', '--collection', TALKS], async () => 'not,a,talks,csv\n', l => lines.push(l), open as never)).toBe(2);
    expect(lines[0]).toMatch(/^FAILED talks CSV header/);
    expect(open).not.toHaveBeenCalled();
  });

  it('a dry run reports the plan, writes nothing and closes the connection; --apply writes', async () => {
    const { store, rows } = memoryStore(VIDEOS);
    const close = jest.fn(async () => undefined);
    const open = async () => ({ store, close });
    const csv = toCsv([row('aaaaaaaaaa1'), row('notingested')]);
    const lines: string[] = [];
    expect(await main(['node', 'x', '--collection', TALKS], async () => csv, l => lines.push(l), open)).toBe(0);
    expect(lines[0]).toMatch(/^DRY RUN collection .*: 2 selected rows; insert 1, update 0, unchanged 0, missing \(not in the collection yet\) 1, ambiguous 0$/);
    expect(lines).toContain('missing: notingested');
    expect(rows.size).toBe(0);
    expect(close).toHaveBeenCalled();

    lines.length = 0;
    expect(await main(['node', 'x', '--collection', TALKS, '--apply'], async () => csv, l => lines.push(l), open)).toBe(0);
    expect(lines[0]).toMatch(/^APPLIED .*; 1 written$/);
    expect(rows.size).toBe(1);
  });
});
