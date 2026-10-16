-- Migration: collections + ingest jobs — the schema behind the Transcription API (T1)
-- Version: 015
-- Date: 2026-10-16
-- Description: Adds the façade discriminator channels.kind ('channel' | 'collection'),
--              allows knowledge_contexts.origin = 'collection', creates the ingest_jobs
--              table (one row per POST /v1/transcribe or /v1/collections/{id}/sources
--              request), and adds six nullable provenance/transcript columns to videos.
--
--              Plan: docs/milestones/TRANSCRIPTION_API_PLAN.md (T1) and
--              docs/milestones/T1_BASELINE.md (phase-1 plan) in llmexpert-platform.
--
--              PURELY ADDITIVE. No row is updated, no collection name is written or
--              rewritten, nothing is re-ingested. Every existing channel takes the
--              column default kind = 'channel', which is exactly what it is today.
--
--              channels.kind IS NEVER A NAMING INPUT. A collection is a channel row whose
--              Qdrant collection name still comes only from
--              src/services/context/knowledgeContextResolver.ts (cc-{userId}-{contextId}-{type}).
--              knowledge_contexts.origin stays provenance-only.
--
--              videos.transcript_cache_id has NO foreign key: transcript_cache does not
--              exist until T2, whose migration adds the FK.
--
--              Validated in a disposable Docker Postgres by
--              scripts/validate-migration-015-016.sh.

-- ---------------------------------------------------------------------------
-- (1) channels.kind
-- ---------------------------------------------------------------------------

ALTER TABLE channels ADD COLUMN IF NOT EXISTS kind VARCHAR(20) NOT NULL DEFAULT 'channel'
    CONSTRAINT channels_kind_check CHECK (kind IN ('channel', 'collection'));

CREATE INDEX IF NOT EXISTS idx_channels_user_kind ON channels(user_id, kind);

COMMENT ON COLUMN channels.kind IS
    'Façade discriminator: ''channel'' = a monitored YouTube channel, ''collection'' = a user-assembled set of sources created through the /v1 Transcription API. NEVER a naming input — the Qdrant collection name comes only from the knowledge-context resolver.';

-- ---------------------------------------------------------------------------
-- (2) knowledge_contexts.origin gains 'collection'
--
-- The CHECK was declared inline (unnamed) in 014, so Postgres named it
-- knowledge_contexts_origin_check. Drop and re-add under the same name.
-- ---------------------------------------------------------------------------

ALTER TABLE knowledge_contexts DROP CONSTRAINT IF EXISTS knowledge_contexts_origin_check;
ALTER TABLE knowledge_contexts ADD CONSTRAINT knowledge_contexts_origin_check
    CHECK (origin IN ('channel', 'widget', 'demo', 'document', 'collection'));

-- ---------------------------------------------------------------------------
-- (3) ingest_jobs
--
-- channel_id is the COLLECTION (a channels row with kind = 'collection').
-- x402_payment_id has no FK until T3 creates the payments table.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS ingest_jobs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    status VARCHAR(20) NOT NULL
        CHECK (status IN ('expanding', 'queued', 'processing', 'completed', 'partial', 'failed')),
    quality VARCHAR(10) NOT NULL DEFAULT 'standard'
        CHECK (quality IN ('standard', 'whisper')),
    language VARCHAR(16),
    videos_requested INTEGER NOT NULL DEFAULT 0,
    videos_accepted INTEGER NOT NULL DEFAULT 0,
    videos_rejected INTEGER NOT NULL DEFAULT 0,
    videos_completed INTEGER NOT NULL DEFAULT 0,
    videos_failed INTEGER NOT NULL DEFAULT 0,
    billed_minutes INTEGER NOT NULL DEFAULT 0,
    price_usd_micros BIGINT NOT NULL DEFAULT 0,
    credited_usd_micros BIGINT NOT NULL DEFAULT 0,
    api_key_id UUID REFERENCES programmatic_api_keys(id) ON DELETE SET NULL,
    x402_payment_id UUID,
    quote_id VARCHAR(64),
    idempotency_key VARCHAR(255),
    rejected JSONB NOT NULL DEFAULT '[]',
    error TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMP WITH TIME ZONE
);

CREATE INDEX IF NOT EXISTS idx_ingest_jobs_user_id ON ingest_jobs(user_id);
CREATE INDEX IF NOT EXISTS idx_ingest_jobs_channel_id ON ingest_jobs(channel_id);
CREATE INDEX IF NOT EXISTS idx_ingest_jobs_status ON ingest_jobs(status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ingest_jobs_user_idempotency
    ON ingest_jobs(user_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

COMMENT ON TABLE ingest_jobs IS
    'One row per Transcription API ingest request (T1). channel_id is the target collection. Money columns are integer USD micros.';
COMMENT ON COLUMN ingest_jobs.rejected IS
    'JSON array of {videoId, reason} for videos refused at expansion time (private, live, upcoming, too_long, not_found).';

-- ---------------------------------------------------------------------------
-- (4) videos — provenance and transcript columns, all nullable
-- ---------------------------------------------------------------------------

ALTER TABLE videos ADD COLUMN IF NOT EXISTS transcript_cache_id UUID;
ALTER TABLE videos ADD COLUMN IF NOT EXISTS ingest_job_id UUID
    REFERENCES ingest_jobs(id) ON DELETE SET NULL;
ALTER TABLE videos ADD COLUMN IF NOT EXISTS source_youtube_channel_id VARCHAR(64);
ALTER TABLE videos ADD COLUMN IF NOT EXISTS source_youtube_channel_title VARCHAR(255);
ALTER TABLE videos ADD COLUMN IF NOT EXISTS language VARCHAR(16);
ALTER TABLE videos ADD COLUMN IF NOT EXISTS transcript_source VARCHAR(16)
    CONSTRAINT videos_transcript_source_check CHECK (transcript_source IN ('captions', 'whisper'));

CREATE INDEX IF NOT EXISTS idx_videos_ingest_job_id ON videos(ingest_job_id);

COMMENT ON COLUMN videos.transcript_cache_id IS
    'Transcript cache entry this video''s text came from. No FK until T2 creates transcript_cache.';
COMMENT ON COLUMN videos.source_youtube_channel_id IS
    'The YouTube channel that published this video. In a collection this differs per video; for a monitored channel it is the channel itself.';
