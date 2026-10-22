-- Rollback for 021_talk_metadata.sql
--
-- talk_metadata is derived data (rebuilt from the reviewed talks CSV by
-- dist/scripts/talks-metadata.js), so dropping it loses nothing that can't be reloaded.
-- No Qdrant collection is touched; nothing was renamed on the way up.

DROP INDEX IF EXISTS idx_talk_metadata_speakers;
DROP INDEX IF EXISTS idx_talk_metadata_collection_conference_year;
DROP TABLE IF EXISTS talk_metadata;
