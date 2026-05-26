-- Migration: Swap videos uniqueness from global youtube_id to per-channel (channel_id, youtube_id)
-- Version: 011
-- Date: 2026-05-26
-- Description: Drops the global UNIQUE constraint on videos.youtube_id (videos_youtube_id_key)
--              and replaces it with a composite UNIQUE(channel_id, youtube_id) named
--              videos_channel_youtube_unique. This enables two different users/channels to
--              own the same YouTube video as independent rows (MULTI-02).
--              Idempotency: DROP CONSTRAINT IF EXISTS + DO $$ BEGIN guard on ADD CONSTRAINT.
--              NOTE: idx_videos_youtube_id (non-unique lookup index) is intentionally preserved.
--              This migration creates the schema FILES only. Live-DB apply is deferred to 18-06
--              (content wipe gate D-03 must run first).

-- Step 1: Drop the global unique constraint (idempotent)
ALTER TABLE videos DROP CONSTRAINT IF EXISTS videos_youtube_id_key;

-- Step 2: Add the composite unique constraint (PG-version-safe idempotent form)
-- Uses DO $$ BEGIN idiom (mirrors 008_add_product_surface.sql) because older PostgreSQL
-- versions do not support ADD CONSTRAINT IF NOT EXISTS.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'videos_channel_youtube_unique'
  ) THEN
    ALTER TABLE videos ADD CONSTRAINT videos_channel_youtube_unique
      UNIQUE (channel_id, youtube_id);
  END IF;
END$$;

COMMENT ON CONSTRAINT videos_channel_youtube_unique ON videos IS
  'Per-channel uniqueness: the same YouTube video ID may exist under multiple channels (one per user). '
  'Replaces the dropped global videos_youtube_id_key unique. '
  'Composite conflict target for Sequelize bulkCreate updateOnDuplicate (MULTI-02, Phase 18).';
