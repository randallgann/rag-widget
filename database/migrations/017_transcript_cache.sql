-- Migration: transcript cache — one shared transcript per public video and tier (T2)
-- Version: 017
-- Date: 2026-10-17
-- Description: Creates transcript_cache, keyed by (youtube_id, quality, language), and
--              adds the videos.transcript_cache_id foreign key that 015 deferred.
--
--              Plan: docs/milestones/TRANSCRIPTION_API_PLAN.md (T2) and
--              docs/milestones/T2_BASELINE.md sections 10, 11 and 13 (ruling R5) in
--              llmexpert-platform.
--
--              quality is the tier the buyer asked for ('standard' = captions first with a
--              Whisper fallback, 'whisper' = Whisper only); it is the key. source is what
--              the worker actually produced ('captions' | 'whisper'), unknown until the
--              transcript completes, so it is NULL until then. language is the REQUESTED
--              language, part of the key and fixed at claim time (ruling R7); the caption
--              track actually used (e.g. en-us for an 'en' request) is track_language, set
--              at completion, NULL when the worker does not report one. gcs_path is the
--              canonical copy (transcript-cache/<ytId>/<quality>-<lang>.json), never the
--              worker's per-message result path.
--
--              The id default and timestamp types match ingest_jobs (015):
--              uuid_generate_v4() and TIMESTAMP WITH TIME ZONE.
--
--              DANGLING-ID CLEANUP: videos.transcript_cache_id existed without a FK since
--              015. On a fresh database it is NULL everywhere. After a rollback of 017 the
--              ids stamped while 017 was live point at nothing, and the FK could not be
--              re-added. So before adding the FK, ids that match no transcript_cache row
--              are set to NULL (idempotent; a no-op when nothing dangles).
--
--              No Qdrant collection is touched and no collection name is involved.
--
--              Validated in a disposable Docker Postgres by
--              scripts/validate-migration-017.sh.

CREATE TABLE IF NOT EXISTS transcript_cache (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    youtube_id VARCHAR(32) NOT NULL,
    quality VARCHAR(16) NOT NULL
        CONSTRAINT transcript_cache_quality_check CHECK (quality IN ('standard', 'whisper')),
    language VARCHAR(16) NOT NULL,
    track_language VARCHAR(16),
    source VARCHAR(16)
        CONSTRAINT transcript_cache_source_check CHECK (source IS NULL OR source IN ('captions', 'whisper')),
    status VARCHAR(16) NOT NULL DEFAULT 'processing'
        CONSTRAINT transcript_cache_status_check CHECK (status IN ('processing', 'completed', 'failed')),
    gcs_path TEXT,
    duration_seconds INTEGER,
    title VARCHAR(512),
    channel_title VARCHAR(255),
    error TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMP WITH TIME ZONE,
    CONSTRAINT transcript_cache_unique_key UNIQUE (youtube_id, quality, language)
);

CREATE INDEX IF NOT EXISTS idx_transcript_cache_status ON transcript_cache(status);

COMMENT ON TABLE transcript_cache IS
    'Shared transcript per public YouTube video, keyed by (youtube_id, quality, language) = the requested tier and requested language. source and track_language = what was actually produced, set at completion. gcs_path is the canonical copy.';

UPDATE videos SET transcript_cache_id = NULL
WHERE transcript_cache_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM transcript_cache c WHERE c.id = videos.transcript_cache_id);

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_videos_transcript_cache') THEN
        ALTER TABLE videos ADD CONSTRAINT fk_videos_transcript_cache
            FOREIGN KEY (transcript_cache_id) REFERENCES transcript_cache(id) ON DELETE SET NULL;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_videos_transcript_cache_id ON videos(transcript_cache_id);

COMMENT ON COLUMN videos.transcript_cache_id IS
    'Transcript cache entry this video''s text came from (FK added in 017, ON DELETE SET NULL).';
