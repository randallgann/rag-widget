-- Rollback of migration 025: drop talk_metadata's fresh columns and their index (TALKS_INGEST_AGENT P1).
-- The values are derived from the reviewed CSV and can be reloaded by dist/scripts/talks-metadata.js.
DROP INDEX IF EXISTS idx_talk_metadata_collection_published;
ALTER TABLE talk_metadata DROP COLUMN IF EXISTS source_playlist_id;
ALTER TABLE talk_metadata DROP COLUMN IF EXISTS views_refreshed_at;
ALTER TABLE talk_metadata DROP COLUMN IF EXISTS view_count;
ALTER TABLE talk_metadata DROP COLUMN IF EXISTS published_at;
