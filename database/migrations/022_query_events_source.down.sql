-- Rollback for 022_query_events_source.sql
--
-- REFUSES (raises, nothing is changed) while any row carries what only 022 allows: a
-- 'refused' outcome, or source 'web'. Those rows are the page's measurement, and the old
-- outcome CHECK could not hold them. Export, then delete them first (as 019's rollback
-- refuses while events exist).

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM collection_query_events WHERE outcome = 'refused' OR source = 'web') THEN
        RAISE EXCEPTION 'refusing to roll back 022: collection_query_events has web or refused rows (#51 measurement)';
    END IF;
END $$;

DROP INDEX IF EXISTS idx_collection_query_events_source;

ALTER TABLE collection_query_events DROP CONSTRAINT IF EXISTS collection_query_events_outcome_check;
ALTER TABLE collection_query_events ADD CONSTRAINT collection_query_events_outcome_check
    CHECK (outcome IN ('free', 'paid', 'uncharged', 'failed'));

ALTER TABLE collection_query_events DROP CONSTRAINT IF EXISTS collection_query_events_source_check;
ALTER TABLE collection_query_events DROP COLUMN IF EXISTS source;
