-- Rollback for 019_public_collections.sql
--
-- REFUSES (raises, nothing is changed) while collection_query_events holds any row: those
-- rows are the measurement of public queries (TC5), and dropping the table would lose them
-- silently. Rolling back past recorded traffic must be a conscious decision (export the rows,
-- then delete them), as 018's rollback refuses while a paying wallet exists.
--
-- Dropping channels.visibility makes every public collection private again, which is the
-- safe side: only the owner can query it.
--
-- No Qdrant collection is touched; nothing was renamed on the way up.

DO $$
BEGIN
    IF to_regclass('public.collection_query_events') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM collection_query_events) THEN
            RAISE EXCEPTION 'refusing to roll back 019: collection_query_events has rows (public query measurement)';
        END IF;
    END IF;
END $$;

DROP TABLE IF EXISTS collection_query_events;

ALTER TABLE channels DROP COLUMN IF EXISTS visibility;
