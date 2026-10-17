-- Rollback for 017_transcript_cache.sql
--
-- Drops the videos FK and index, then the table. videos.transcript_cache_id VALUES are
-- left in place: the column predates 017 (015, nullable, no FK), so the rollback is safe.
-- Ids stamped while 017 was live then point at nothing; re-applying 017 sets those to NULL
-- before it re-adds the FK (see the DANGLING-ID CLEANUP note in 017).
--
-- Canonical cache objects in GCS (transcript-cache/...) are not deleted.

DROP INDEX IF EXISTS idx_videos_transcript_cache_id;
ALTER TABLE videos DROP CONSTRAINT IF EXISTS fk_videos_transcript_cache;

COMMENT ON COLUMN videos.transcript_cache_id IS
    'Transcript cache entry this video''s text came from. No FK until T2 creates transcript_cache.';

DROP TABLE IF EXISTS transcript_cache;
