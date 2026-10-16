-- Rollback for 015_collections_ingest_jobs.sql
--
-- Order matters: videos.ingest_job_id references ingest_jobs, so the videos columns go
-- first, then the table. Run 016's rollback BEFORE this one (016 adds
-- token_transactions.ingest_job_id, which also references ingest_jobs).
--
-- Restoring the 014 origin CHECK fails if any knowledge_contexts row already has
-- origin = 'collection'. That is deliberate: rolling back past live collections must be
-- a conscious decision, not a silent data rewrite.
--
-- No Qdrant collection is touched; nothing was renamed on the way up.

DROP INDEX IF EXISTS idx_videos_ingest_job_id;
ALTER TABLE videos DROP COLUMN IF EXISTS transcript_source;
ALTER TABLE videos DROP COLUMN IF EXISTS language;
ALTER TABLE videos DROP COLUMN IF EXISTS source_youtube_channel_title;
ALTER TABLE videos DROP COLUMN IF EXISTS source_youtube_channel_id;
ALTER TABLE videos DROP COLUMN IF EXISTS ingest_job_id;
ALTER TABLE videos DROP COLUMN IF EXISTS transcript_cache_id;

DROP TABLE IF EXISTS ingest_jobs;

ALTER TABLE knowledge_contexts DROP CONSTRAINT IF EXISTS knowledge_contexts_origin_check;
ALTER TABLE knowledge_contexts ADD CONSTRAINT knowledge_contexts_origin_check
    CHECK (origin IN ('channel', 'widget', 'demo', 'document'));

DROP INDEX IF EXISTS idx_channels_user_kind;
ALTER TABLE channels DROP COLUMN IF EXISTS kind;
