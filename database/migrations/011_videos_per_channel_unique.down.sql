-- Rollback: Revert videos uniqueness to global youtube_id unique
-- Version: 011
-- Date: 2026-05-26
-- Description: Reverses 011_videos_per_channel_unique.sql.
--              Drops the composite unique videos_channel_youtube_unique and restores
--              the global videos_youtube_id_key UNIQUE (youtube_id) constraint.
--              WARNING: This rollback will fail if multiple rows share the same youtube_id
--              (i.e., if Phase 18 multi-tenant data exists). Run wipe-content-layer first.

-- Step 1: Drop the composite unique constraint
ALTER TABLE videos DROP CONSTRAINT IF EXISTS videos_channel_youtube_unique;

-- Step 2: Restore the original global unique constraint on youtube_id
ALTER TABLE videos ADD CONSTRAINT videos_youtube_id_key UNIQUE (youtube_id);
