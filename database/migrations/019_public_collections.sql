-- Migration: public collections and their query events (TC1)
-- Version: 019
-- Date: 2026-10-21
-- Description: A collection can be marked public: anyone may query it through
--              POST /v1/collections/{id}/query, paying the public fee or using a daily free
--              allowance. Every other read stays owner-only.
--
--                channels.visibility        'private' (default, every existing row) |
--                                           'public'. NOT channel_type, which already means
--                                           "monitored YouTube channel" ('public' | 'owned').
--                collection_query_events    one row per public-collection query that reaches
--                                           the query service (free, paid, uncharged, failed)
--
--              Plan: docs/milestones/TALKS_COLLECTION_PLAN.md §8 (TC1) in llmexpert-platform.
--
--              The id default and timestamp types match ingest_jobs (015):
--              uuid_generate_v4() and TIMESTAMP WITH TIME ZONE.
--
--              ip_hash is the sha256 hex of the client IP. It is PSEUDONYMOUS, not anonymous:
--              the IPv4 space is small enough to reverse it.
--
--              No Qdrant collection is touched and no collection name is involved.
--
--              Validated in a disposable Docker Postgres by
--              scripts/validate-migration-019.sh.

ALTER TABLE channels ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'private'
    CONSTRAINT channels_visibility_check CHECK (visibility IN ('private', 'public'));

COMMENT ON COLUMN channels.visibility IS
    '''private'' = owner-only (default); ''public'' = any caller may query the collection (POST /v1/collections/{id}/query only, TC1). Not channel_type.';

CREATE TABLE IF NOT EXISTS collection_query_events (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    collection_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    caller_kind TEXT NOT NULL
        CONSTRAINT collection_query_events_caller_kind_check CHECK (caller_kind IN ('key', 'payer', 'anon')),
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    api_key_id UUID REFERENCES programmatic_api_keys(id) ON DELETE SET NULL,
    payer_address TEXT,
    ip_hash TEXT,
    outcome TEXT NOT NULL
        CONSTRAINT collection_query_events_outcome_check CHECK (outcome IN ('free', 'paid', 'uncharged', 'failed')),
    fee_usd_micros BIGINT NOT NULL DEFAULT 0,
    x402_payment_id UUID REFERENCES x402_payments(id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_collection_query_events_collection ON collection_query_events(collection_id, created_at);
CREATE INDEX IF NOT EXISTS idx_collection_query_events_user ON collection_query_events(user_id);
CREATE INDEX IF NOT EXISTS idx_collection_query_events_ip_hash ON collection_query_events(ip_hash);

COMMENT ON TABLE collection_query_events IS
    'One row per public-collection query outcome (TC1): caller (key | payer | anon), free or paid, the fee. Private collections write nothing. ip_hash = sha256 hex of the client IP (pseudonymous).';
