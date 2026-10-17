import { Request, Response, NextFunction } from 'express';
import Video from '../../../db/models/Video';
import IngestJob from '../../../db/models/IngestJob';
import TranscriptCache from '../../../db/models/TranscriptCache';
import { logger } from '../../../config/logger';
import { authorizeCollectionAccess } from '../../../services/programmaticApiKey/authorization';
import { tokenCollectionId } from '../../../services/x402/collectionTokenPrincipal';
import { normalizeLanguage, transcriptCacheService } from '../../../services/transcription/transcriptCacheService';
import { problems } from '../../middlewares/problemDetails';

/**
 * GET /v1/videos/{youtubeId}/transcript (T2-P4): the transcript of a video in one of the
 * key owner's collections, served from the canonical transcript-cache object.
 * Ownership-gated through collection_id; a collection token (T3) reads its own
 * collection instead, and collection_id then defaults to it. A read, not a spending
 * route.
 */

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const FORMATS = ['json', 'text'] as const;
type TranscriptFormat = typeof FORMATS[number];
/** An embedding hint the worker adds to every segment, not transcript content. */
const SPOKEN_PREFIX = 'Spoken Words: ';

function stripPrefix(text: string): string {
  return text.startsWith(SPOKEN_PREFIX) ? text.slice(SPOKEN_PREFIX.length) : text;
}

/** [H:MM:SS] for a segment start. */
export function formatTimestamp(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * The cache row for a completed video: the row it points to, else a completed row for its
 * REQUESTED language (ruling R7: the job's language, else the video's, else en; whisper
 * preferred). Null for videos completed before the transcript cache existed.
 */
async function cacheRowFor(video: Video): Promise<TranscriptCache | null> {
  if (video.transcriptCacheId) {
    const pointed = await TranscriptCache.findByPk(video.transcriptCacheId);
    if (pointed && pointed.status === 'completed') {
      return pointed;
    }
  }
  let requested: string | null | undefined = video.language;
  if (video.ingestJobId) {
    const job = await IngestJob.findByPk(video.ingestJobId, { attributes: ['id', 'language'] });
    requested = job?.language ?? video.language;
  }
  return TranscriptCache.findOne({
    where: { youtubeId: video.youtubeId, status: 'completed', language: normalizeLanguage(requested ?? 'en') },
    order: [['quality', 'DESC'], ['updatedAt', 'DESC']],
  });
}

export const getVideoTranscript = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const principal = req.principal!;
    const { youtubeId } = req.params;
    if (!YOUTUBE_ID.test(youtubeId)) {
      throw problems.badRequest('youtubeId must be an 11-character YouTube video id.', [
        { field: 'youtubeId', message: 'must match ^[A-Za-z0-9_-]{11}$' },
      ]);
    }
    const collectionId = req.query.collection_id ?? tokenCollectionId(principal) ?? undefined;
    if (typeof collectionId !== 'string' || collectionId.trim() === '') {
      throw problems.badRequest('collection_id is required.', [
        { field: 'collection_id', message: 'required: the collection that holds the video' },
      ]);
    }
    const rawFormat = req.query.format ?? 'json';
    if (typeof rawFormat !== 'string' || !(FORMATS as readonly string[]).includes(rawFormat)) {
      throw problems.badRequest("format must be 'json' or 'text'.", [{ field: 'format', message: 'one of json, text' }]);
    }
    const format = rawFormat as TranscriptFormat;

    const collection = await authorizeCollectionAccess(principal, collectionId, 'read');

    const video = await Video.findOne({
      where: { channelId: collection.id, youtubeId, processingStatus: 'completed' },
    });
    if (!video) {
      throw problems.notFound(`No completed transcript for video '${youtubeId}' in collection '${collectionId}'.`);
    }

    const row = await cacheRowFor(video);
    if (!row) {
      throw problems.notFound(
        `Transcript for video '${youtubeId}' predates the transcript cache (imported before it existed), so it cannot be served.`
      );
    }

    // A GCS failure propagates as a 500 problem through the v1 error handler.
    const data = await transcriptCacheService.readTranscript(row);
    const segments = data.segments.map(segment => ({
      start_seconds: segment.start_time,
      end_seconds: segment.end_time,
      text: stripPrefix(segment.text),
    }));

    logger.info(
      `v1 transcript: key ${principal.keyId} collection ${collection.id} youtube ${youtubeId} format ${format} segments ${segments.length}`
    );
    res.setHeader('Cache-Control', 'private, max-age=3600');

    if (format === 'text') {
      res.type('text/plain; charset=utf-8').send(
        segments.map(segment => `[${formatTimestamp(segment.start_seconds)}] ${segment.text}`).join('\n')
      );
      return;
    }
    res.json({
      youtube_id: youtubeId,
      source_id: video.id,
      collection_id: collection.id,
      transcript_source: row.source,
      language: row.language,
      track_language: row.trackLanguage,
      duration_seconds: row.durationSeconds,
      title: row.title ?? video.title,
      segments,
    });
  } catch (error) {
    next(error);
  }
};
