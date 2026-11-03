-- Migration: where a public-collection query came from, and allowance refusals (#51)
-- Version: 022
-- Date: 2026-11-03
-- Description: The public /talks search page (POST /api/public/search/:slug) records its
--              queries in collection_query_events, beside the /v1 ones. Two changes make
--              them countable (docs/milestones/ISSUE_51_PUBLIC_TALKS_SEARCH_PAGE.md §1.2.5
--              in llmexpert-platform):
--
--                source    'v1' (default: every existing row and every /v1 writer, which
--                          leaves the column to its default) | 'web' (the page)
--                outcome   adds 'refused': a web search refused because the visitor's
--                          free allowance is used up (nothing was answered or charged)
--
--              Idempotent: the column and index use IF NOT EXISTS; the two CHECKs are
--              dropped and re-added under their names. Adding them scans the table but
--              rewrites no row. No Qdrant collection is touched.
--
--              Validated in a disposable Docker Postgres by
--              scripts/validate-migration-022.sh.

ALTER TABLE collection_query_events ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'v1';

ALTER TABLE collection_query_events DROP CONSTRAINT IF EXISTS collection_query_events_source_check;
ALTER TABLE collection_query_events ADD CONSTRAINT collection_query_events_source_check
    CHECK (source IN ('v1', 'web'));

ALTER TABLE collection_query_events DROP CONSTRAINT IF EXISTS collection_query_events_outcome_check;
ALTER TABLE collection_query_events ADD CONSTRAINT collection_query_events_outcome_check
    CHECK (outcome IN ('free', 'paid', 'uncharged', 'failed', 'refused'));

CREATE INDEX IF NOT EXISTS idx_collection_query_events_source ON collection_query_events(source, created_at);

COMMENT ON COLUMN collection_query_events.source IS
    '''v1'' = the /v1 API or MCP (default); ''web'' = the public search page (#51).';
