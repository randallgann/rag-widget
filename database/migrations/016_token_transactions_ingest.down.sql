-- Rollback for 016_token_transactions_ingest.sql
--
-- Run BEFORE 015's rollback. Restoring the eight-value CHECK fails if any row already has
-- transaction_type = 'ingest'. That is deliberate: those rows are real money movements and
-- a rollback must not silently delete or rewrite them.

DROP INDEX IF EXISTS idx_token_transactions_ingest_job_id;
ALTER TABLE token_transactions DROP COLUMN IF EXISTS ingest_job_id;

ALTER TABLE token_transactions DROP CONSTRAINT IF EXISTS token_transactions_transaction_type_check;
ALTER TABLE token_transactions ADD CONSTRAINT token_transactions_transaction_type_check
    CHECK (transaction_type IN ('purchase', 'consumption', 'refund', 'trial_grant', 'adjustment',
                                'adjustment_shortfall', 'subscription_grant', 'subscription_renewal'));
