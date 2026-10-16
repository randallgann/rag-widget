-- Migration: token_transactions accepts 'ingest' and links to the ingest job (T1)
-- Version: 016
-- Date: 2026-10-16
-- Description: Allows transaction_type = 'ingest' (the debit for a Transcription API
--              ingest job) and adds a nullable token_transactions.ingest_job_id FK.
--
--              transaction_type is VARCHAR(50) + CHECK, NOT a Postgres enum, so this is
--              drop-and-recreate of the CHECK, not ALTER TYPE ... ADD VALUE (deviation 1
--              in docs/milestones/T1_BASELINE.md). The CHECK is declared inline and
--              unnamed in init.sql, so Postgres named it
--              token_transactions_transaction_type_check; it is re-added under that name.
--
--              Depends on 015 (ingest_jobs). Purely additive: no existing row changes.
--
--              Validated in a disposable Docker Postgres by
--              scripts/validate-migration-015-016.sh.

ALTER TABLE token_transactions DROP CONSTRAINT IF EXISTS token_transactions_transaction_type_check;
ALTER TABLE token_transactions ADD CONSTRAINT token_transactions_transaction_type_check
    CHECK (transaction_type IN ('purchase', 'consumption', 'refund', 'trial_grant', 'adjustment',
                                'adjustment_shortfall', 'subscription_grant', 'subscription_renewal',
                                'ingest'));

ALTER TABLE token_transactions ADD COLUMN IF NOT EXISTS ingest_job_id UUID
    REFERENCES ingest_jobs(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_token_transactions_ingest_job_id
    ON token_transactions(ingest_job_id)
    WHERE ingest_job_id IS NOT NULL;

COMMENT ON COLUMN token_transactions.ingest_job_id IS
    'Ingest job this transaction debits or refunds (transaction_type ''ingest'' / ''refund''). NULL for every other transaction.';
