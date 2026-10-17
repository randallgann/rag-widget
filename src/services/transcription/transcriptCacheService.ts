import { Op, QueryTypes, Transaction } from 'sequelize';
import { Storage } from '@google-cloud/storage';
import { logger } from '../../config/logger';
import { config } from '../../config/environment';
import sequelize from '../../config/db';
import TranscriptCache, {
  TranscriptCacheQuality,
  TranscriptCacheSource,
} from '../../db/models/TranscriptCache';
import Video from '../../db/models/Video';
import IngestJob from '../../db/models/IngestJob';
import type { TranscriptData, VideoCompletionMessage } from './transcriptMemoryService';
import { parseTranscriptObject } from './transcriptFormat';
import { cacheImportQueue } from './cacheImportQueue';

/**
 * Transcript cache (T2): one shared transcript per public YouTube video and requested
 * tier, keyed by (youtube_id, quality, language) (ruling R5).
 *
 * P2 writes it: every successful video completion copies the worker's transcript to the
 * canonical path and records the row. P3 reads it (accept-time hit / wait / miss).
 * Every key lookup goes through normalizeLanguage so both sides build identical keys.
 */

export const DEFAULT_TRANSCRIPT_CACHE_BUCKET = 'rag-widget-transcription-outputs';

const LANGUAGE_PATTERN = /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/i;
const SOURCES: readonly TranscriptCacheSource[] = ['captions', 'whisper'];

/**
 * The cache key's language: lower-cased BCP-47-ish code (`en`, `en-us`, `pt-br`), else 'en'.
 * The ONLY normaliser for the (youtube_id, quality, language) key.
 */
export function normalizeLanguage(lang?: string | null): string {
  const trimmed = (lang ?? '').trim();
  return LANGUAGE_PATTERN.test(trimmed) ? trimmed.toLowerCase() : 'en';
}

/** The worker-reported track language in the same form, or null when absent/invalid (never a guess). */
function reportedTrackLanguage(lang?: string | null): string | null {
  const trimmed = (lang ?? '').trim();
  return LANGUAGE_PATTERN.test(trimmed) ? trimmed.toLowerCase() : null;
}

function parseGcsUri(uri: string): { bucket: string; path: string } {
  const match = uri.match(/^gs:\/\/([^/]+)\/(.+)$/);
  if (!match) {
    throw new Error(`Invalid GCS path format: ${uri}`);
  }
  return { bucket: match[1], path: match[2] };
}

export type ClaimResult =
  | { kind: 'hit'; row: TranscriptCache }
  | { kind: 'wait'; row: TranscriptCache }
  | { kind: 'create'; row: TranscriptCache };

/** Processing stages a cache-served video passes through (R1: waiting is pending + stage). */
export const WAITING_CACHE_STAGE = 'waiting_cache';
export const CACHE_IMPORT_STAGE = 'cache_import';

export interface RecordCompletionInput {
  video: Video;
  transcriptLocation: string;
  completion: VideoCompletionMessage;
}

export class TranscriptCacheService {
  private storage: Storage | null = null;

  private storageClient(): Storage {
    if (!this.storage) {
      this.storage = new Storage({ projectId: config.gcp.projectId });
    }
    return this.storage;
  }

  cacheBucket(): string {
    return process.env.TRANSCRIPT_CACHE_BUCKET || DEFAULT_TRANSCRIPT_CACHE_BUCKET;
  }

  canonicalPath(youtubeId: string, quality: TranscriptCacheQuality, language: string): string {
    return `transcript-cache/${youtubeId}/${quality}-${normalizeLanguage(language)}.json`;
  }

  canonicalGcsUri(youtubeId: string, quality: TranscriptCacheQuality, language: string): string {
    return `gs://${this.cacheBucket()}/${this.canonicalPath(youtubeId, quality, language)}`;
  }

  /**
   * The cache row for a key, creating it as 'processing' if absent. One INSERT ... ON
   * CONFLICT DO NOTHING decides the creator atomically; `created` tells P3 who publishes.
   */
  async findOrCreate(
    youtubeId: string,
    quality: TranscriptCacheQuality,
    language: string,
    options: { transaction?: Transaction } = {}
  ): Promise<{ row: TranscriptCache; created: boolean }> {
    const lang = normalizeLanguage(language);
    const inserted = await sequelize.query<{ id: string }>(
      `INSERT INTO transcript_cache (youtube_id, quality, language, status)
       VALUES (:youtubeId, :quality, :language, 'processing')
       ON CONFLICT (youtube_id, quality, language) DO NOTHING
       RETURNING id`,
      {
        replacements: { youtubeId, quality, language: lang },
        type: QueryTypes.SELECT,
        transaction: options.transaction,
      }
    );
    const row = await TranscriptCache.findOne({
      where: { youtubeId, quality, language: lang },
      transaction: options.transaction,
    });
    if (!row) {
      throw new Error(`transcript_cache row missing after upsert for ${youtubeId}/${quality}/${lang}`);
    }
    return { row, created: inserted.length > 0 };
  }

  /**
   * Server-side copy of a worker transcript to the key's canonical object (no download).
   * Overwrites: the canonical object is always the latest completion for the key.
   */
  async copyToCache(
    fromGcsUri: string,
    youtubeId: string,
    quality: TranscriptCacheQuality,
    language: string
  ): Promise<string> {
    const from = parseGcsUri(fromGcsUri);
    const destination = this.canonicalGcsUri(youtubeId, quality, language);
    if (fromGcsUri === destination) {
      return destination;
    }
    const storage = this.storageClient();
    await storage
      .bucket(from.bucket)
      .file(from.path)
      .copy(storage.bucket(this.cacheBucket()).file(this.canonicalPath(youtubeId, quality, language)));
    return destination;
  }

  /**
   * The row a completion completes (ruling R7): the row the video already points to (P3
   * claims it before publishing; its key is the requested tier and language and never
   * changes). With no valid pointer (dashboard / pre-P3 video), the row for the REQUESTED
   * key: quality and language from the video's ingest job, else 'standard' and the
   * video's language, else 'en' — never the completion's track language.
   */
  private async rowForCompletion(video: Video): Promise<TranscriptCache> {
    if (video.transcriptCacheId) {
      const pointed = await TranscriptCache.findByPk(video.transcriptCacheId);
      if (pointed) {
        return pointed;
      }
    }
    let quality: TranscriptCacheQuality = 'standard';
    let requestedLanguage: string | null | undefined = video.language;
    if (video.ingestJobId) {
      const job = await IngestJob.findByPk(video.ingestJobId, { attributes: ['id', 'quality', 'language'] });
      if (job) {
        quality = job.quality;
        requestedLanguage = job.language ?? video.language;
      }
    }
    const { row } = await this.findOrCreate(video.youtubeId, quality, normalizeLanguage(requestedLanguage ?? 'en'));
    return row;
  }

  /**
   * Record a successful worker completion. Order is fixed (lead ruling): copy the object,
   * then mark the row completed, then stamp the video — a row is never 'completed' without
   * its object. The row keeps its requested key and canonical path; what the worker
   * actually produced goes in `source` / `track_language` and on the video
   * (`transcript_source`, and `language` when a track language was reported). Throws on
   * any failure; the caller guards so the import is unaffected.
   */
  async recordCompletion({ video, transcriptLocation, completion }: RecordCompletionInput): Promise<string> {
    const reported = completion.transcript_source;
    const source: TranscriptCacheSource = reported && SOURCES.includes(reported) ? reported : 'whisper';
    if (reported && source !== reported) {
      logger.warn(`Unknown transcript_source '${reported}' for video ${video.id}; recording 'whisper'`);
    }
    const trackLanguage = reportedTrackLanguage(completion.language);
    const rawDuration = completion.duration_seconds ?? video.durationSeconds ?? null;
    const durationSeconds = typeof rawDuration === 'number' && Number.isFinite(rawDuration) ? Math.round(rawDuration) : null;
    let key = `${video.youtubeId} (video ${video.id})`;

    try {
      const row = await this.rowForCompletion(video);
      key = `${row.youtubeId}/${row.quality}/${row.language}`;
      const gcsPath = await this.copyToCache(transcriptLocation, row.youtubeId, row.quality, row.language);
      // Conditional (R8): a processing row completes, a completed row is refreshed (late
      // duplicate, ruling 11b). A row a creator failure already failed stays failed, so a
      // failure and a completion can never both win.
      const [completed] = await TranscriptCache.update(
        {
          status: 'completed',
          source,
          trackLanguage,
          gcsPath,
          durationSeconds,
          title: (completion.title ?? video.title ?? null)?.slice(0, 512) ?? null,
          channelTitle: (completion.channel_title ?? video.sourceYoutubeChannelTitle ?? null)?.slice(0, 255) ?? null,
          error: null,
          completedAt: new Date(),
        },
        { where: { id: row.id, status: ['processing', 'completed'] } }
      );
      await Video.update(
        { transcriptCacheId: row.id, transcriptSource: source, ...(trackLanguage ? { language: trackLanguage } : {}) },
        { where: { id: video.id } }
      );
      if (!completed) {
        // Its waiters were already failed and refunded by the failure that won.
        logger.warn(`Transcript cache ${key} was already failed; completion of video ${video.id} not recorded on the row`);
        return row.id;
      }
      logger.info(`Transcript cache ${key} completed (source=${source}, track=${trackLanguage ?? 'unknown'}) at ${gcsPath}`);
      // Step 4 (T2-P3): release every video waiting on this row. Also runs for a late
      // duplicate completion of an already-completed row; idempotent by job id.
      await this.fanOut(row.id);
      return row.id;
    } catch (error: unknown) {
      logger.error(`Transcript cache record failed for ${key}: ${error instanceof Error ? error.message : error}`);
      throw error;
    }
  }

  /**
   * The completed / in-flight rows that can serve a request (rulings R5 + §13):
   * standard is served by a completed standard or whisper row (whisper preferred: strictly
   * better at the same price) and waits on a processing standard or whisper row; whisper
   * is served by a completed whisper row or a completed standard row whose source was
   * whisper (the same artefact), and waits only on a processing whisper row.
   */
  private servingWhere(youtubeId: string, quality: TranscriptCacheQuality, language: string, status: 'completed' | 'processing') {
    if (quality === 'standard') {
      return { youtubeId, language, status, quality: ['standard', 'whisper'] };
    }
    if (status === 'completed') {
      return { youtubeId, language, status, [Op.or]: [{ quality: 'whisper' }, { quality: 'standard', source: 'whisper' }] };
    }
    return { youtubeId, language, status, quality: 'whisper' };
  }

  /**
   * Decide how a video gets its transcript (T2-P3), keyed on the REQUESTED tier and
   * language (R7): `hit` (import the cached object), `wait` (someone is transcribing it
   * now), or `create` (this video transcribes it; the row is claimed for it). One small
   * transaction; a failed row is reset to processing atomically so two claims on it
   * cannot both create.
   */
  async claim(video: Video, quality: TranscriptCacheQuality, language: string): Promise<ClaimResult> {
    const lang = normalizeLanguage(language);
    const { youtubeId } = video;
    return sequelize.transaction(async (transaction) => {
      // Whisper first, then the most recent: deterministic when both tiers are cached.
      const order: [string, string][] = [['quality', 'DESC'], ['updatedAt', 'DESC']];
      for (let attempt = 0; attempt < 3; attempt++) {
        const completed = await TranscriptCache.findOne({
          where: this.servingWhere(youtubeId, quality, lang, 'completed'), order, transaction,
        });
        if (completed) {
          return { kind: 'hit', row: completed };
        }
        const inflight = await TranscriptCache.findOne({
          where: this.servingWhere(youtubeId, quality, lang, 'processing'), order, transaction,
        });
        if (inflight) {
          return { kind: 'wait', row: inflight };
        }
        const { row, created } = await this.findOrCreate(youtubeId, quality, lang, { transaction });
        if (created) {
          return { kind: 'create', row };
        }
        if (row.status === 'failed') {
          const [affected] = await TranscriptCache.update(
            { status: 'processing', error: null },
            { where: { id: row.id, status: 'failed' }, transaction }
          );
          if (affected === 1) {
            row.status = 'processing';
            row.error = null;
            return { kind: 'create', row };
          }
        }
        // Lost a race: the row is now processing or completed (or another claim reset it).
      }
      throw new Error(`Could not claim transcript cache ${youtubeId}/${quality}/${lang}`);
    });
  }

  /** The cached transcript object of a completed row, parsed like a worker completion. */
  async readTranscript(row: TranscriptCache): Promise<TranscriptData> {
    if (!row.gcsPath) {
      throw new Error(`Transcript cache ${row.id} has no object`);
    }
    const { bucket, path } = parseGcsUri(row.gcsPath);
    const [content] = await this.storageClient().bucket(bucket).file(path).download();
    return this.parseTranscriptObject(JSON.parse(content.toString()));
  }

  parseTranscriptObject(raw: unknown): TranscriptData {
    return parseTranscriptObject(raw);
  }

  /**
   * Move every video waiting on a completed row to cache_import and enqueue it. A failed
   * enqueue leaves that waiter in waiting_cache for the stale sweep; never throws.
   */
  async fanOut(rowId: string): Promise<number> {
    let released = 0;
    try {
      const waiters = await Video.findAll({
        where: { transcriptCacheId: rowId, processingStatus: 'pending', processingStage: WAITING_CACHE_STAGE },
        attributes: ['id'],
      });
      for (const waiter of waiters) {
        try {
          await cacheImportQueue.enqueue({ videoId: waiter.id, cacheId: rowId });
          await Video.update(
            { processingStatus: 'processing', processingStage: CACHE_IMPORT_STAGE, processingLastUpdated: new Date() },
            { where: { id: waiter.id, processingStatus: 'pending' } }
          );
          released++;
        } catch (error: unknown) {
          logger.warn(`Could not release waiter ${waiter.id} of cache ${rowId}; the stale sweep will retry: ${error instanceof Error ? error.message : error}`);
        }
      }
      if (waiters.length > 0) {
        logger.info(`Transcript cache ${rowId}: released ${released}/${waiters.length} waiting video(s)`);
      }
    } catch (error: unknown) {
      logger.error(`Fan-out failed for cache ${rowId}: ${error instanceof Error ? error.message : error}`);
    }
    return released;
  }

  /** Release waiters if the row has completed (closes the claim -> stamp race). Never throws. */
  async releaseIfCompleted(rowId: string): Promise<number> {
    try {
      const row = await TranscriptCache.findByPk(rowId, { attributes: ['id', 'status'] });
      return row?.status === 'completed' ? await this.fanOut(rowId) : 0;
    } catch (error: unknown) {
      logger.warn(`Could not re-check cache ${rowId} after a wait claim: ${error instanceof Error ? error.message : error}`);
      return 0;
    }
  }

  /**
   * Mark a row failed and fail + refund every video waiting on it. The waiters were
   * charged at accept time; the shared transcription they waited for will not come.
   */
  async failRowAndWaiters(rowId: string, error: string): Promise<number> {
    if (!(await this.markFailed(rowId, error))) {
      // Lost to a concurrent completion (R8): its fan-out releases the waiters.
      logger.info(`Transcript cache ${rowId} is no longer processing; not failing its waiters (${error})`);
      return 0;
    }
    const waiters = await Video.findAll({
      where: { transcriptCacheId: rowId, processingStatus: 'pending', processingStage: WAITING_CACHE_STAGE },
      attributes: ['id'],
    });
    let failed = 0;
    for (const waiter of waiters) {
      if (await this.failWaiter(waiter.id, `Shared transcription failed: ${error}`)) {
        failed++;
      }
    }
    return failed;
  }

  /** Fail one waiting video (guarded on pending) and refund it through the T1 accounting. */
  async failWaiter(videoId: string, message: string): Promise<boolean> {
    const [affected] = await Video.update(
      { processingStatus: 'failed', processingStage: WAITING_CACHE_STAGE, processingError: message, processingLastUpdated: new Date() },
      { where: { id: videoId, processingStatus: 'pending' } }
    );
    if (affected === 0) {
      return false;
    }
    try {
      // Imported lazily so the cache module does not load the billing/ingest graph.
      const { ingestJobService } = await import('../ingest/ingestJobService');
      await ingestJobService.onVideoTerminal(videoId, 'failed', message);
    } catch (refundError: unknown) {
      logger.error(`Refund failed for waiter ${videoId}: ${refundError instanceof Error ? refundError.message : refundError}`);
    }
    logger.info(`Failed waiting video ${videoId}: ${message}`);
    return true;
  }

  /**
   * Terminal-status hook beside ingestJobService.onVideoTerminal. When the CREATOR of an
   * in-flight row fails (it points at a processing row and is not itself waiting), the row
   * is marked failed and its waiters are failed and refunded. A waiter or a cache-import
   * video failing never touches the row (a cache-import video points at a completed row).
   * Never throws.
   */
  async onVideoTerminal(videoId: string, status: 'completed' | 'failed', error?: string): Promise<void> {
    if (status !== 'failed') return;
    try {
      const video = await Video.findByPk(videoId, { attributes: ['id', 'transcriptCacheId', 'processingStage'] });
      if (!video || !video.transcriptCacheId || video.processingStage === WAITING_CACHE_STAGE) return;
      const row = await TranscriptCache.findByPk(video.transcriptCacheId, { attributes: ['id', 'status'] });
      if (!row || row.status !== 'processing') return;
      const failed = await this.failRowAndWaiters(row.id, error || 'transcription failed');
      logger.warn(`Creator video ${videoId} failed: cache ${row.id} marked failed, ${failed} waiter(s) failed and refunded`);
    } catch (hookError: unknown) {
      logger.error(`Transcript cache terminal hook failed for video ${videoId}: ${hookError instanceof Error ? hookError.message : hookError}`);
    }
  }

  /**
   * Atomically move a row processing -> failed (R8). Returns false when the row was not
   * processing any more (completed concurrently, or already failed): the caller must then
   * leave its waiters alone.
   */
  async markFailed(id: string, error: string): Promise<boolean> {
    const [affected] = await TranscriptCache.update(
      { status: 'failed', error },
      { where: { id, status: 'processing' } }
    );
    return affected > 0;
  }
}

export const transcriptCacheService = new TranscriptCacheService();
