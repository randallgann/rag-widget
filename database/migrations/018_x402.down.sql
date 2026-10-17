-- Rollback for 018_x402.sql
--
-- REFUSES (raises, nothing is changed) while any users row has user_kind = 'x402_payer':
-- those are the shadow users of wallets that paid real money, and dropping the column
-- would make them indistinguishable from signed-up users. That is deliberate, as 015's
-- rollback refuses on origin = 'collection': rolling back past live payers must be a
-- conscious decision, not a silent data rewrite. Restoring the 016 CHECK likewise fails
-- if any token_transactions row has transaction_type = 'x402_credit'.
--
-- ingest_jobs.x402_payment_id VALUES are left in place: the column predates 018 (015,
-- nullable, no FK). Re-applying 018 nulls ids that then dangle before it re-adds the FK.
--
-- No Qdrant collection is touched; nothing was renamed on the way up.

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'user_kind') THEN
        IF EXISTS (SELECT 1 FROM users WHERE user_kind = 'x402_payer') THEN
            RAISE EXCEPTION 'refusing to roll back 018: users has x402_payer rows (shadow users of paying wallets)';
        END IF;
    END IF;
END $$;

DROP INDEX IF EXISTS idx_token_transactions_x402_payment_id;
ALTER TABLE token_transactions DROP COLUMN IF EXISTS x402_payment_id;

ALTER TABLE token_transactions DROP CONSTRAINT IF EXISTS token_transactions_transaction_type_check;
ALTER TABLE token_transactions ADD CONSTRAINT token_transactions_transaction_type_check
    CHECK (transaction_type IN ('purchase', 'consumption', 'refund', 'trial_grant', 'adjustment',
                                'adjustment_shortfall', 'subscription_grant', 'subscription_renewal',
                                'ingest'));

DROP TABLE IF EXISTS collection_tokens;

ALTER TABLE ingest_jobs DROP CONSTRAINT IF EXISTS fk_ingest_jobs_x402_payment;
COMMENT ON COLUMN ingest_jobs.x402_payment_id IS NULL;

DROP TABLE IF EXISTS x402_payments;

DROP INDEX IF EXISTS idx_channels_kind_last_accessed;
ALTER TABLE channels DROP COLUMN IF EXISTS last_accessed_at;

DROP INDEX IF EXISTS idx_users_user_kind;
ALTER TABLE users DROP COLUMN IF EXISTS user_kind;
