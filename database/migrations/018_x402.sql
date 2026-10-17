-- Migration: x402 rail schema and collection tokens (T3)
-- Version: 018
-- Date: 2026-10-17
-- Description: Everything the x402 payment rail and the shareable collection token need
--              in the schema (no wire code ships with it):
--
--                users.user_kind            'person' (default, every existing row) |
--                                           'x402_payer' (the shadow user of a wallet)
--                channels.last_accessed_at  touched by token and paid reads; the retention
--                                           sweep (T3-P3) reads it for payer collections
--                x402_payments              one row per payment, keyed UNIQUE (network, nonce)
--                                           = the idempotency key; tx_hash UNIQUE
--                fk_ingest_jobs_x402_payment the FK 015 deferred (ON DELETE SET NULL)
--                collection_tokens          ct_ tokens, sha256 hex only, revoked_at
--                token_transactions         transaction_type += 'x402_credit' and
--                                           x402_payment_id (the credit is idempotent per
--                                           payment, as the ingest debit is per job)
--
--              Plan: docs/milestones/TRANSCRIPTION_API_PLAN.md (T3) and
--              docs/milestones/T3_BASELINE.md sections 6 and 7 (rulings R1, R2, R8) in
--              llmexpert-platform. x402_payments.status includes 'unknown' (R8: a settle
--              whose outcome the facilitator could not confirm).
--
--              The id default and timestamp types match ingest_jobs (015):
--              uuid_generate_v4() and TIMESTAMP WITH TIME ZONE.
--
--              transaction_type is VARCHAR(50) + CHECK, NOT a Postgres enum, so the CHECK
--              is dropped and re-added under its auto-generated name (the 016 pattern).
--
--              users.trial_tokens_remaining keeps its default (10000): real users keep
--              their trial. A payer is created with 0 by the application.
--
--              DANGLING-ID CLEANUP: ingest_jobs.x402_payment_id existed without a FK since
--              015. Nothing writes it before T3, so on a fresh or current database it is
--              NULL everywhere. After a rollback of 018 any id stamped while 018 was live
--              points at nothing, and the FK could not be re-added, so ids matching no
--              x402_payments row are set to NULL first (idempotent; a no-op otherwise).
--
--              No Qdrant collection is touched and no collection name is involved.
--
--              Validated in a disposable Docker Postgres by
--              scripts/validate-migration-018.sh.

ALTER TABLE users ADD COLUMN IF NOT EXISTS user_kind VARCHAR(16) NOT NULL DEFAULT 'person'
    CONSTRAINT users_user_kind_check CHECK (user_kind IN ('person', 'x402_payer'));

CREATE INDEX IF NOT EXISTS idx_users_user_kind ON users(user_kind);

COMMENT ON COLUMN users.user_kind IS
    '''person'' = a signed-up user; ''x402_payer'' = the shadow user of a wallet that paid through the x402 rail (auth0_id x402|<network>:<address>, no trial).';

ALTER TABLE channels ADD COLUMN IF NOT EXISTS last_accessed_at TIMESTAMP WITH TIME ZONE;

CREATE INDEX IF NOT EXISTS idx_channels_kind_last_accessed ON channels(kind, last_accessed_at);

COMMENT ON COLUMN channels.last_accessed_at IS
    'Last read by collection token or paid query (T3). NULL = never. The x402 retention sweep only considers collections owned by x402_payer users.';

CREATE TABLE IF NOT EXISTS x402_payments (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    payer_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    network VARCHAR(32) NOT NULL,
    payer_address VARCHAR(42) NOT NULL,
    asset VARCHAR(42) NOT NULL,
    amount_atomic NUMERIC(38,0) NOT NULL,
    pay_to VARCHAR(42) NOT NULL,
    resource TEXT NOT NULL,
    quote_id VARCHAR(64),
    ingest_job_id UUID REFERENCES ingest_jobs(id) ON DELETE SET NULL,
    scheme VARCHAR(16) NOT NULL DEFAULT 'exact',
    status VARCHAR(16) NOT NULL
        CONSTRAINT x402_payments_status_check CHECK (status IN ('verified', 'settled', 'failed', 'credited', 'unknown')),
    tx_hash VARCHAR(66) UNIQUE,
    nonce VARCHAR(66) NOT NULL,
    raw_requirements JSONB NOT NULL,
    error TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    settled_at TIMESTAMP WITH TIME ZONE,
    CONSTRAINT x402_payments_nonce_unique UNIQUE (network, nonce)
);

CREATE INDEX IF NOT EXISTS idx_x402_payments_payer ON x402_payments(payer_user_id, created_at);

COMMENT ON TABLE x402_payments IS
    'One row per x402 payment (T3). UNIQUE (network, nonce) is the idempotency key; status verified|settled|failed|credited|unknown (unknown = settle outcome not confirmed, reconciled by hand). amount_atomic is in the asset''s smallest unit (USDC: 6 decimals).';

UPDATE ingest_jobs SET x402_payment_id = NULL
WHERE x402_payment_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM x402_payments p WHERE p.id = ingest_jobs.x402_payment_id);

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_ingest_jobs_x402_payment') THEN
        ALTER TABLE ingest_jobs ADD CONSTRAINT fk_ingest_jobs_x402_payment
            FOREIGN KEY (x402_payment_id) REFERENCES x402_payments(id) ON DELETE SET NULL;
    END IF;
END $$;

COMMENT ON COLUMN ingest_jobs.x402_payment_id IS
    'x402 payment that funded this job (FK added in 018, ON DELETE SET NULL). NULL for API-key jobs.';

CREATE TABLE IF NOT EXISTS collection_tokens (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    collection_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    token_hash CHAR(64) NOT NULL UNIQUE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_used_at TIMESTAMP WITH TIME ZONE,
    revoked_at TIMESTAMP WITH TIME ZONE
);

CREATE INDEX IF NOT EXISTS idx_collection_tokens_collection ON collection_tokens(collection_id);

COMMENT ON TABLE collection_tokens IS
    'Shareable read tokens (ct_...) for one collection (T3). Only sha256(token) as hex is stored; the plaintext is returned once at mint. Revoked when revoked_at is set.';

ALTER TABLE token_transactions DROP CONSTRAINT IF EXISTS token_transactions_transaction_type_check;
ALTER TABLE token_transactions ADD CONSTRAINT token_transactions_transaction_type_check
    CHECK (transaction_type IN ('purchase', 'consumption', 'refund', 'trial_grant', 'adjustment',
                                'adjustment_shortfall', 'subscription_grant', 'subscription_renewal',
                                'ingest', 'x402_credit'));

ALTER TABLE token_transactions ADD COLUMN IF NOT EXISTS x402_payment_id UUID
    REFERENCES x402_payments(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_token_transactions_x402_payment_id
    ON token_transactions(x402_payment_id)
    WHERE x402_payment_id IS NOT NULL;

COMMENT ON COLUMN token_transactions.x402_payment_id IS
    'x402 payment this transaction credits (transaction_type ''x402_credit''). NULL for every other transaction.';
