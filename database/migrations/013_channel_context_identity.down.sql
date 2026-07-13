-- Rollback for 013_channel_context_identity.sql
--
-- Drops the two materialized-identity columns from `channels`. The knowledge context
-- is derivable again from (channels.folder_id -> folders.slug, channels.id) by the
-- TS resolver, so dropping the columns loses no information.
--
-- DELIBERATELY NOT REVERSED: the KC-11 widget repair and the KC-12 chat_sessions
-- repair. Those are IDENTITY REPAIRS, not schema changes — they replaced a
-- known-WRONG contextId / collection name with the correct one. Restoring the wrong
-- value would be a regression, not a rollback (per KC-12 in the spec). The repaired
-- rows stay repaired.

ALTER TABLE channels DROP COLUMN IF EXISTS qdrant_collection_name;
ALTER TABLE channels DROP COLUMN IF EXISTS context_id;
