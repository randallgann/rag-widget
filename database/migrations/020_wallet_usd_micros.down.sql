-- Rollback for 020_wallet_usd_micros.sql
--
-- REFUSES (raises, nothing is changed) once the app has moved money in micros only: any
-- chat_fee, widget_fee or topup row, or any row with tokens NULL that 020 did not write
-- itself. Those balances exist only in balance_usd_micros, and dropping it would lose them
-- silently. Rolling back past real spend must be a conscious decision.
--
-- Otherwise it deletes the rows 020 wrote (one balance_conversion per user and the R1
-- signup_credit top-ups), restores the transaction_type CHECK and tokens NOT NULL, and drops
-- the new columns. users.token_balance and users.trial_tokens_remaining were never changed,
-- so the old balances are intact. A subscription_status 020 cleared from 'payment_required'
-- stays 'none'.

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM token_transactions
         WHERE transaction_type IN ('chat_fee', 'widget_fee', 'topup')
            OR (tokens IS NULL
                AND NOT (transaction_type = 'signup_credit'
                         AND description = 'Starting balance topped up to $5.00 (Issue #34)'))
    ) THEN
        RAISE EXCEPTION 'refusing to roll back 020: the ledger has dollar-only rows (spend or credit after 020)';
    END IF;
END $$;

DELETE FROM token_transactions
 WHERE transaction_type IN ('balance_conversion', 'signup_credit');

ALTER TABLE token_transactions DROP CONSTRAINT IF EXISTS token_transactions_transaction_type_check;
ALTER TABLE token_transactions ADD CONSTRAINT token_transactions_transaction_type_check
    CHECK (transaction_type IN ('purchase', 'consumption', 'refund', 'trial_grant', 'adjustment',
                                'adjustment_shortfall', 'subscription_grant', 'subscription_renewal',
                                'ingest', 'x402_credit'));

ALTER TABLE token_transactions ALTER COLUMN tokens SET NOT NULL;

DROP INDEX IF EXISTS uq_token_transactions_stripe_checkout_session;
DROP INDEX IF EXISTS uq_token_transactions_idempotency_key;
DROP INDEX IF EXISTS idx_token_transactions_widget;

ALTER TABLE token_transactions DROP COLUMN IF EXISTS idempotency_key;
ALTER TABLE token_transactions DROP COLUMN IF EXISTS stripe_checkout_session_id;
ALTER TABLE token_transactions DROP COLUMN IF EXISTS widget_id;
ALTER TABLE token_transactions DROP COLUMN IF EXISTS amount_usd_micros;

ALTER TABLE widgets DROP COLUMN IF EXISTS daily_cap_usd_micros;
ALTER TABLE programmatic_api_keys DROP COLUMN IF EXISTS budget_usd_micros_period;
ALTER TABLE users DROP COLUMN IF EXISTS balance_usd_micros;
