import type { TalkRow } from './csv';

/**
 * Load talk_metadata from the reviewed talks CSV (TC2; TALKS_COLLECTION_PLAN.md §10.2). For each
 * selected row it finds the video in THE GIVEN COLLECTION by youtube_id and plans an upsert:
 *   insert     no talk_metadata row yet
 *   update     a row exists with different values
 *   unchanged  a row exists with the same values (a rerun writes nothing)
 *   missing    the video is not in the collection (yet): counted, never created
 *   ambiguous  more than one video in the collection has that youtube_id: skipped, reported
 * Videos of any other collection are never looked up or touched.
 */

export interface TalkMetadataValues {
  conference: string;
  conference_slug: string;
  year: number;
  speakers: string[];
  event_label: string | null;
}

export interface MetadataStore {
  /** youtube_id -> the collection's video ids with that youtube_id (only this collection). */
  videosByYoutubeId(collectionId: string, youtubeIds: string[]): Promise<Map<string, string[]>>;
  /** video_id -> its current talk_metadata values. */
  existing(videoIds: string[]): Promise<Map<string, TalkMetadataValues>>;
  /** Upsert these rows in one transaction; returns how many rows were actually written. */
  upsert(collectionId: string, rows: Array<{ videoId: string } & TalkMetadataValues>): Promise<number>;
}

export interface MetadataPlan {
  insert: Array<{ videoId: string; youtubeId: string } & TalkMetadataValues>;
  update: Array<{ videoId: string; youtubeId: string } & TalkMetadataValues>;
  unchanged: string[];
  missing: string[];
  ambiguous: string[];
}

export function valuesOf(row: TalkRow): TalkMetadataValues {
  return {
    conference: row.conference,
    conference_slug: row.conference_slug,
    year: row.year,
    speakers: row.speakers,
    event_label: row.event_label || null,
  };
}

function same(a: TalkMetadataValues, b: TalkMetadataValues): boolean {
  return a.conference === b.conference && a.conference_slug === b.conference_slug && a.year === b.year
    && (a.event_label ?? null) === (b.event_label ?? null)
    && a.speakers.length === b.speakers.length && a.speakers.every((s, i) => s === b.speakers[i]);
}

export async function planMetadata(collectionId: string, rows: TalkRow[], store: MetadataStore): Promise<MetadataPlan> {
  const selected = rows.filter(r => r.selected);
  const found = await store.videosByYoutubeId(collectionId, selected.map(r => r.youtube_id));
  const plan: MetadataPlan = { insert: [], update: [], unchanged: [], missing: [], ambiguous: [] };
  const matched: Array<{ row: TalkRow; videoId: string }> = [];
  for (const row of selected) {
    const ids = found.get(row.youtube_id) ?? [];
    if (ids.length === 0) plan.missing.push(row.youtube_id);
    else if (ids.length > 1) plan.ambiguous.push(row.youtube_id);
    else matched.push({ row, videoId: ids[0] });
  }
  const current = await store.existing(matched.map(m => m.videoId));
  for (const { row, videoId } of matched) {
    const values = valuesOf(row);
    const before = current.get(videoId);
    if (!before) plan.insert.push({ videoId, youtubeId: row.youtube_id, ...values });
    else if (same(before, values)) plan.unchanged.push(row.youtube_id);
    else plan.update.push({ videoId, youtubeId: row.youtube_id, ...values });
  }
  return plan;
}

export function planSummary(plan: MetadataPlan): string {
  return [
    `insert ${plan.insert.length}`,
    `update ${plan.update.length}`,
    `unchanged ${plan.unchanged.length}`,
    `missing (not in the collection yet) ${plan.missing.length}`,
    `ambiguous ${plan.ambiguous.length}`,
  ].join(', ');
}

/** Dry run unless apply: returns the plan and how many rows were written (0 on a dry run). */
export async function loadMetadata(collectionId: string, rows: TalkRow[], store: MetadataStore, apply: boolean): Promise<{ plan: MetadataPlan; written: number }> {
  const plan = await planMetadata(collectionId, rows, store);
  const writes = [...plan.insert, ...plan.update].map(({ youtubeId: _youtubeId, ...rest }) => rest);
  const written = apply && writes.length ? await store.upsert(collectionId, writes) : 0;
  return { plan, written };
}

/** A Postgres text[] literal ('{"Ada Lovelace","Grace Hopper"}'), each element quoted and escaped. */
export function toPgTextArray(values: string[]): string {
  return `{${values.map(v => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(',')}}`;
}

/** The upsert SQL: writes only when a value differs, so a rerun rewrites nothing. */
export const UPSERT_SQL = `
INSERT INTO talk_metadata (video_id, collection_id, conference, conference_slug, year, speakers, event_label)
VALUES (:videoId, :collectionId, :conference, :conferenceSlug, :year, CAST(:speakers AS text[]), :eventLabel)
ON CONFLICT (video_id) DO UPDATE SET
  conference = EXCLUDED.conference,
  conference_slug = EXCLUDED.conference_slug,
  year = EXCLUDED.year,
  speakers = EXCLUDED.speakers,
  event_label = EXCLUDED.event_label,
  updated_at = CURRENT_TIMESTAMP
WHERE talk_metadata.collection_id = EXCLUDED.collection_id
  AND (talk_metadata.conference, talk_metadata.conference_slug, talk_metadata.year, talk_metadata.speakers, talk_metadata.event_label)
      IS DISTINCT FROM (EXCLUDED.conference, EXCLUDED.conference_slug, EXCLUDED.year, EXCLUDED.speakers, EXCLUDED.event_label)
`;
