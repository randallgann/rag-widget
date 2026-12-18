/**
 * Load talk_metadata from the reviewed talks CSV (TC2; TALKS_COLLECTION_PLAN.md §10.2). DRY RUN by
 * default. It lives under src/ so `tsc` emits it to dist/scripts/ and it ships in the image; it
 * runs against the database the app's DB_* settings name, by the operator:
 *
 *   kubectl -n rag-widget exec -i deploy/api-service -- node dist/scripts/talks-metadata.js --collection <id> [--apply] < docs/talks/2026.csv
 *
 * For each selected row it finds the video in THAT collection by youtube_id and upserts its
 * conference, year, speakers and event label (idempotent: a rerun writes nothing). Videos not yet
 * ingested are counted as missing, never created; run it again after each ingest batch. Videos of
 * any other collection are never read or written.
 */
import { parseTalksCsv } from './talks/csv';
import { isoOrNull, loadMetadata, MetadataStore, planSummary, TalkMetadataValues, toPgTextArray, UPSERT_SQL } from './talks/metadata';

export const USAGE = 'usage: node dist/scripts/talks-metadata.js --collection <collection id> [--apply] < talks.csv';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function readStdin(stream: NodeJS.ReadableStream = process.stdin): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString('utf8');
}

/** The MetadataStore over the app's Sequelize connection. */
export async function sequelizeStore(): Promise<{ store: MetadataStore; close: () => Promise<void> }> {
  const { default: sequelize } = await import('../config/db');
  const { QueryTypes } = await import('sequelize');
  const store: MetadataStore = {
    async videosByYoutubeId(collectionId, youtubeIds) {
      const found = new Map<string, string[]>();
      if (!youtubeIds.length) return found;
      const rows = await sequelize.query<{ id: string; youtube_id: string }>(
        'SELECT id, youtube_id FROM videos WHERE channel_id = :collectionId AND youtube_id IN (:youtubeIds)',
        { replacements: { collectionId, youtubeIds }, type: QueryTypes.SELECT },
      );
      for (const row of rows) found.set(row.youtube_id, [...(found.get(row.youtube_id) ?? []), row.id]);
      return found;
    },
    async existing(videoIds) {
      const current = new Map<string, TalkMetadataValues>();
      if (!videoIds.length) return current;
      const rows = await sequelize.query<Omit<TalkMetadataValues, 'published_at' | 'view_count'> & { video_id: string; published_at: unknown; view_count: unknown }>(
        'SELECT video_id, conference, conference_slug, year, speakers, event_label, published_at, view_count FROM talk_metadata WHERE video_id IN (:videoIds)',
        { replacements: { videoIds }, type: QueryTypes.SELECT },
      );
      for (const row of rows) {
        current.set(row.video_id, { conference: row.conference, conference_slug: row.conference_slug, year: Number(row.year), speakers: row.speakers ?? [], event_label: row.event_label ?? null,
          published_at: isoOrNull(row.published_at), view_count: row.view_count === null || row.view_count === undefined ? null : Number(row.view_count) });
      }
      return current;
    },
    async upsert(collectionId, rows) {
      let written = 0;
      await sequelize.transaction(async transaction => {
        for (const row of rows) {
          const [, affected] = await sequelize.query(UPSERT_SQL, {
            replacements: {
              videoId: row.videoId, collectionId, conference: row.conference, conferenceSlug: row.conference_slug,
              year: row.year, speakers: toPgTextArray(row.speakers), eventLabel: row.event_label,
              publishedAt: row.published_at, viewCount: row.view_count,
            },
            transaction,
          });
          written += Number(affected) || 0;
        }
      });
      return written;
    },
  };
  return { store, close: () => sequelize.close() };
}

export async function main(
  argv: string[] = process.argv,
  input: () => Promise<string> = () => readStdin(),
  log: (line: string) => void = line => console.log(line),
  open: typeof sequelizeStore = sequelizeStore,
): Promise<number> {
  const i = argv.indexOf('--collection');
  const collectionId = i >= 0 ? argv[i + 1] : undefined;
  if (!collectionId || !UUID.test(collectionId)) {
    log(USAGE);
    return 2;
  }
  const apply = argv.includes('--apply');
  let rows;
  try {
    rows = parseTalksCsv(await input());
  } catch (error: unknown) {
    log(`FAILED ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
  // Loaded only once the arguments and the CSV are valid, so the usage path never connects.
  const { store, close } = await open();
  try {
    const { plan, written } = await loadMetadata(collectionId, rows, store, apply);
    log(`${apply ? 'APPLIED' : 'DRY RUN'} collection ${collectionId}: ${rows.filter(r => r.selected).length} selected rows; ${planSummary(plan)}${apply ? `; ${written} written` : ''}`);
    if (plan.missing.length) log(`missing: ${plan.missing.join(' ')}`);
    if (plan.ambiguous.length) log(`ambiguous (skipped): ${plan.ambiguous.join(' ')}`);
    if (!apply && plan.insert.length + plan.update.length) log('Nothing was written. Add --apply to write.');
    return 0;
  } catch (error: unknown) {
    log(`FAILED ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  } finally {
    await close().catch(() => undefined);
  }
}

if (require.main === module) {
  main().then(code => process.exit(code));
}
