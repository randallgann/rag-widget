/**
 * wipe-content-layer.ts
 *
 * One-shot clean-slate teardown for the multi-tenant migration (Phase 18, D-03/D-04/D-05/D-06).
 *
 * Wipes ALL content-layer data across three stores:
 *   1. Qdrant   — HTTP DELETE per channel + widget collection
 *   2. GCS      — empty rag-widget-transcription-outputs + rag-widget-audio-chunks
 *   3. Postgres — TRUNCATE chat_sessions CASCADE; TRUNCATE channels CASCADE;
 *
 * PRESERVES (never touched):
 *   users, subscription_plans, subscriptions (users.stripe_* fields), token_transactions,
 *   payment_intents, sessions, model_pricing
 *
 * GUARD: refuses to run unless WIPE_CONFIRM=YES is set in the environment.
 *        Logs target DB host, Qdrant URL, and GCS project before any destructive action.
 *
 * Run via:
 *   WIPE_CONFIRM=YES npx ts-node scripts/wipe-content-layer.ts
 *
 * Do NOT re-seed demo data after this script — that is deferred per D-06.
 */

import { Storage } from '@google-cloud/storage';
import { QueryTypes } from 'sequelize';
import sequelize from '../src/config/db';
import Channel from '../src/db/models/Channel';
import Folder from '../src/db/models/Folder';
import Widget from '../src/db/models/Widget';
import { logger } from '../src/config/logger';
import { config } from '../src/config/environment';

// ---------------------------------------------------------------------------
// PRESERVE allowlist — these tables are NEVER truncated
// ---------------------------------------------------------------------------
const PRESERVE_TABLES = [
  'users',
  'subscription_plans',
  'token_transactions',
  'payment_intents',
  'sessions',
  'model_pricing',
  'user_activity_logs',
];

// ---------------------------------------------------------------------------
// GUARD — refuse to run without explicit confirmation
// ---------------------------------------------------------------------------
function assertConfirmation(): void {
  const confirm = process.env.WIPE_CONFIRM;
  if (confirm !== 'YES') {
    logger.error(
      'WIPE_CONFIRM env var is not set to "YES". ' +
        'This script is DESTRUCTIVE and targets live stores. ' +
        'Re-run with: WIPE_CONFIRM=YES npx ts-node scripts/wipe-content-layer.ts'
    );
    process.exit(1);
  }
}

// ---------------------------------------------------------------------------
// Target environment banner
// ---------------------------------------------------------------------------
function logTargetEnvironment(): void {
  const qdrantUrl = process.env.QDRANT_URL || 'http://qdrant:6333';
  const dbHost = config.database.host;
  const dbName = config.database.database;
  const gcpProject = config.gcp.projectId;

  logger.warn('=== WIPE-CONTENT-LAYER: destructive run starting ===');
  logger.warn(`  Postgres: ${dbHost}/${dbName}`);
  logger.warn(`  Qdrant:   ${qdrantUrl}`);
  logger.warn(`  GCP:      ${gcpProject}`);
  logger.warn('  PRESERVE: ' + PRESERVE_TABLES.join(', '));
  logger.warn('=====================================================');
}

// ---------------------------------------------------------------------------
// Step 1: Enumerate Qdrant collection names from DB
// ---------------------------------------------------------------------------
async function collectQdrantCollectionNames(): Promise<string[]> {
  const names: string[] = [];

  // Channel collections: cc-{userId}-{folderSlug} or cc-{userId}-{channelId}
  // This mirrors kernelService.getCollectionNamePrefix()
  const channels = await Channel.findAll({
    attributes: ['id', 'userId', 'folderId'],
  });

  for (const channel of channels) {
    let collectionName: string;
    if (channel.folderId) {
      const folder = await Folder.findByPk(channel.folderId, {
        attributes: ['slug'],
      });
      if (folder && folder.slug) {
        collectionName = `cc-${channel.userId}-${folder.slug}`;
      } else {
        collectionName = `cc-${channel.userId}-${channel.id}`;
      }
    } else {
      collectionName = `cc-${channel.userId}-${channel.id}`;
    }
    names.push(collectionName);
  }

  // Widget collections (demo / paste-URL widgets with an assigned collection)
  const widgets = await Widget.findAll({
    attributes: ['id', 'qdrantCollectionName'],
    where: { qdrantCollectionName: { [require('sequelize').Op.ne]: null } } as any,
  });

  for (const widget of widgets) {
    if (widget.qdrantCollectionName) {
      names.push(widget.qdrantCollectionName);
    }
  }

  return [...new Set(names)]; // deduplicate
}

// ---------------------------------------------------------------------------
// Step 2: DELETE each Qdrant collection
// ---------------------------------------------------------------------------
async function wipeQdrant(collectionNames: string[]): Promise<number> {
  const qdrantUrl = process.env.QDRANT_URL || 'http://qdrant:6333';
  let deleted = 0;

  for (const name of collectionNames) {
    try {
      const response = await fetch(`${qdrantUrl}/collections/${name}`, {
        method: 'DELETE',
      });
      if (response.ok || response.status === 404) {
        // 404 means already gone — not an error
        logger.info('Qdrant collection deleted (or was already absent)', {
          collection: name,
          status: response.status,
        });
        deleted++;
      } else {
        logger.warn('Failed to delete Qdrant collection', {
          collection: name,
          status: response.status,
        });
      }
    } catch (err: any) {
      logger.warn('Error reaching Qdrant for collection delete', {
        collection: name,
        error: err?.message,
      });
    }
  }

  return deleted;
}

// ---------------------------------------------------------------------------
// Step 3: Wipe GCS buckets
// ---------------------------------------------------------------------------
async function wipeGcsBucket(
  storage: Storage,
  bucketName: string
): Promise<number> {
  try {
    const bucket = storage.bucket(bucketName);
    const [files] = await bucket.getFiles();

    if (files.length === 0) {
      logger.info(`GCS bucket already empty`, { bucket: bucketName });
      return 0;
    }

    await Promise.all(files.map((f) => f.delete()));
    logger.info(`GCS bucket wiped`, { bucket: bucketName, filesDeleted: files.length });
    return files.length;
  } catch (err: any) {
    logger.warn(`Error wiping GCS bucket ${bucketName}`, { error: err?.message });
    return 0;
  }
}

async function wipeAllGcsBuckets(): Promise<number> {
  const storage = new Storage({ projectId: config.gcp.projectId });

  const transcriptionCount = await wipeGcsBucket(
    storage,
    'rag-widget-transcription-outputs'
  );
  const chunksCount = await wipeGcsBucket(storage, 'rag-widget-audio-chunks');

  return transcriptionCount + chunksCount;
}

// ---------------------------------------------------------------------------
// Step 4: TRUNCATE Postgres content tables
// ---------------------------------------------------------------------------
async function wipePostgres(): Promise<void> {
  // Safety assertion: confirm no PRESERVE table is in the truncate list.
  // This is a belt-and-suspenders guard against future edits.
  const truncateTargets = ['chat_sessions', 'channels'];
  for (const table of truncateTargets) {
    if (PRESERVE_TABLES.includes(table)) {
      throw new Error(
        `SAFETY VIOLATION: attempted to TRUNCATE preserved table "${table}". Aborting.`
      );
    }
  }

  await sequelize.transaction(async (t) => {
    // chat_sessions is ON DELETE SET NULL for channel_id — must be truncated explicitly
    // before channels, so the CASCADE on channels doesn't leave orphaned sessions.
    await sequelize.query('TRUNCATE chat_sessions CASCADE;', { transaction: t, type: QueryTypes.RAW });
    logger.info('Truncated: chat_sessions');

    // channels CASCADE wipes: videos, widgets, content_sources, api_keys,
    // video_segments, usage_logs, transcripts, chat_telemetry, uploads
    // (anything with ON DELETE CASCADE back to channels or widgets).
    await sequelize.query('TRUNCATE channels CASCADE;', { transaction: t, type: QueryTypes.RAW });
    logger.info('Truncated: channels (cascade covers videos, widgets, content_sources, api_keys, etc.)');

    // folders are per-user but orphaned after channels are gone — wipe them too.
    // They do NOT cascade from channels; must be explicit. Preserved: users row.
    await sequelize.query('TRUNCATE folders CASCADE;', { transaction: t, type: QueryTypes.RAW });
    logger.info('Truncated: folders');
  });
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
async function main(): Promise<void> {
  // GUARD — must come first, before any DB/Qdrant/GCS connection
  assertConfirmation();
  logTargetEnvironment();

  // Connect sequelize
  await sequelize.authenticate();
  logger.info('Postgres connection OK');

  // --- Step 1: enumerate before truncation (DB rows still exist) ---
  logger.info('Enumerating Qdrant collections from DB...');
  const collectionNames = await collectQdrantCollectionNames();
  logger.info(`Found ${collectionNames.length} Qdrant collections to delete`, {
    collections: collectionNames,
  });

  // --- Step 2: Qdrant ---
  logger.info('Wiping Qdrant collections...');
  const qdrantDeleted = await wipeQdrant(collectionNames);
  logger.info(`Qdrant wipe complete`, { deleted: qdrantDeleted, total: collectionNames.length });

  // --- Step 3: GCS ---
  logger.info('Wiping GCS buckets...');
  const gcsDeleted = await wipeAllGcsBuckets();
  logger.info(`GCS wipe complete`, { filesDeleted: gcsDeleted });

  // --- Step 4: Postgres ---
  logger.info('Truncating Postgres content tables...');
  await wipePostgres();
  logger.info('Postgres content tables truncated.');

  // --- Summary ---
  logger.warn('=== WIPE-CONTENT-LAYER: complete ===');
  logger.warn(`  Qdrant collections deleted:  ${qdrantDeleted} / ${collectionNames.length}`);
  logger.warn(`  GCS files deleted:           ${gcsDeleted}`);
  logger.warn(`  Postgres tables truncated:   chat_sessions, channels (+ cascade), folders`);
  logger.warn(`  PRESERVED:                   ${PRESERVE_TABLES.join(', ')}`);
  logger.warn('====================================');

  await sequelize.close();
}

main().catch((err: any) => {
  logger.error('wipe-content-layer failed', { error: err?.message, stack: err?.stack });
  process.exit(1);
});
