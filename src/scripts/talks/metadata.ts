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
 *
 * published_at and view_count (migration 025, TALKS_INGEST_AGENT P1) come from the CSV's published_at and
 * views and are compared like the rest, so a row loaded before 025 plans as an update: --apply backfills it.
 * views_refreshed_at stays NULL here (the CSV's views are the curation-time figure); source_playlist_id is
 * discovery's to write.
 */

export interface TalkMetadataValues {
  conference: string;
  conference_slug: string;
  year: number;
  speakers: string[];
  event_label: string | null;
  /** ISO 8601 UTC, or null when the CSV has none. */
  published_at: string | null;
  /** The CSV's views, or null when it has none. */
  view_count: number | null;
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
  /** Of `update`, the youtube ids whose only change is published_at / view_count (the 025 backfill). */
  freshOnly: string[];
}

/** An ISO 8601 UTC timestamp for a CSV or database value, or null when there is none or it does not parse. */
export function isoOrNull(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const time = value instanceof Date ? value.getTime() : Date.parse(String(value));
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

export function valuesOf(row: TalkRow): TalkMetadataValues {
  return {
    conference: row.conference,
    conference_slug: row.conference_slug,
    year: row.year,
    speakers: row.speakers,
    event_label: row.event_label || null,
    published_at: isoOrNull(row.published_at),
    view_count: Number.isInteger(row.views) && row.views > 0 ? row.views : null,
  };
}

function sameFresh(a: TalkMetadataValues, b: TalkMetadataValues): boolean {
  return (a.published_at ?? null) === (b.published_at ?? null) && (a.view_count ?? null) === (b.view_count ?? null);
}

function sameCore(a: TalkMetadataValues, b: TalkMetadataValues): boolean {
  return a.conference === b.conference && a.conference_slug === b.conference_slug && a.year === b.year
    && (a.event_label ?? null) === (b.event_label ?? null)
    && a.speakers.length === b.speakers.length && a.speakers.every((s, i) => s === b.speakers[i]);
}

export async function planMetadata(collectionId: string, rows: TalkRow[], store: MetadataStore): Promise<MetadataPlan> {
  const selected = rows.filter(r => r.selected);
  const found = await store.videosByYoutubeId(collectionId, selected.map(r => r.youtube_id));
  const plan: MetadataPlan = { insert: [], update: [], unchanged: [], missing: [], ambiguous: [], freshOnly: [] };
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
    else if (sameCore(before, values) && sameFresh(before, values)) plan.unchanged.push(row.youtube_id);
    else {
      plan.update.push({ videoId, youtubeId: row.youtube_id, ...values });
      if (sameCore(before, values)) plan.freshOnly.push(row.youtube_id);
    }
  }
  return plan;
}

export function planSummary(plan: MetadataPlan): string {
  return [
    `insert ${plan.insert.length}`,
    `update ${plan.update.length} (published_at/view_count only: ${plan.freshOnly.length})`,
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
INSERT INTO talk_metadata (video_id, collection_id, conference, conference_slug, year, speakers, event_label, published_at, view_count)
VALUES (:videoId, :collectionId, :conference, :conferenceSlug, :year, CAST(:speakers AS text[]), :eventLabel, CAST(:publishedAt AS timestamptz), CAST(:viewCount AS bigint))
ON CONFLICT (video_id) DO UPDATE SET
  conference = EXCLUDED.conference,
  conference_slug = EXCLUDED.conference_slug,
  year = EXCLUDED.year,
  speakers = EXCLUDED.speakers,
  event_label = EXCLUDED.event_label,
  published_at = EXCLUDED.published_at,
  view_count = EXCLUDED.view_count,
  updated_at = CURRENT_TIMESTAMP
WHERE talk_metadata.collection_id = EXCLUDED.collection_id
  AND (talk_metadata.conference, talk_metadata.conference_slug, talk_metadata.year, talk_metadata.speakers, talk_metadata.event_label,
       talk_metadata.published_at, talk_metadata.view_count)
      IS DISTINCT FROM (EXCLUDED.conference, EXCLUDED.conference_slug, EXCLUDED.year, EXCLUDED.speakers, EXCLUDED.event_label,
       EXCLUDED.published_at, EXCLUDED.view_count)
`;
