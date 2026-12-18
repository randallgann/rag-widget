-- Migration: fresh columns on talk_metadata (TALKS_INGEST_AGENT P1)
-- Version: 025
-- Date: 2026-12-18
-- Description: When a talk was published and how many views it had, so the weekly talks loop can
--              rank by freshness and the adapter can list conferences from data. Loaded from the
--              reviewed CSV (published_at, views) by dist/scripts/talks-metadata.js, which also
--              backfills existing rows on --apply. views_refreshed_at and source_playlist_id are
--              for the loop's later refresh and discovery steps; nothing writes them yet.
--
--              Plan: docs/milestones/TALKS_INGEST_AGENT.md §1.5 P1 (TC6 §13.2.1, §13.2.5) in
--              llmexpert-platform. All four columns are nullable with no default, so the ALTER
--              rewrites no rows. No Qdrant collection is touched.
--
--              Validated in a disposable Docker Postgres by scripts/validate-migration-025.sh.

ALTER TABLE talk_metadata ADD COLUMN IF NOT EXISTS published_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE talk_metadata ADD COLUMN IF NOT EXISTS view_count BIGINT;
ALTER TABLE talk_metadata ADD COLUMN IF NOT EXISTS views_refreshed_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE talk_metadata ADD COLUMN IF NOT EXISTS source_playlist_id TEXT;

CREATE INDEX IF NOT EXISTS idx_talk_metadata_collection_published
    ON talk_metadata(collection_id, published_at DESC);

COMMENT ON COLUMN talk_metadata.published_at IS
    'When the talk was published on YouTube (the CSV''s published_at); NULL if unknown (025, TALKS_INGEST_AGENT P1).';
COMMENT ON COLUMN talk_metadata.view_count IS
    'YouTube view count at views_refreshed_at, or at curation when that is NULL (the CSV''s views) (025).';
COMMENT ON COLUMN talk_metadata.views_refreshed_at IS
    'When view_count was last read from YouTube by a refresh; NULL while it is the curation-time figure (025).';
COMMENT ON COLUMN talk_metadata.source_playlist_id IS
    'The YouTube playlist the talk was discovered in, when discovery found it through one (025).';
