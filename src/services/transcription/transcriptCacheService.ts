import { QueryTypes, Transaction } from 'sequelize';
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
import type { VideoCompletionMessage } from './transcriptMemoryService';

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
      await TranscriptCache.update(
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
        { where: { id: row.id } }
      );
      await Video.update(
        { transcriptCacheId: row.id, transcriptSource: source, ...(trackLanguage ? { language: trackLanguage } : {}) },
        { where: { id: video.id } }
      );
      logger.info(`Transcript cache ${key} completed (source=${source}, track=${trackLanguage ?? 'unknown'}) at ${gcsPath}`);
      return row.id;
    } catch (error: unknown) {
      logger.error(`Transcript cache record failed for ${key}: ${error instanceof Error ? error.message : error}`);
      throw error;
    }
  }

  /** Mark a cache row failed (P3: the creating job's video failed). */
  async markFailed(id: string, error: string): Promise<void> {
    await TranscriptCache.update({ status: 'failed', error }, { where: { id } });
  }
}

export const transcriptCacheService = new TranscriptCacheService();
