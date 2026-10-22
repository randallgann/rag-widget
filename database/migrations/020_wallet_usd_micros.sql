-- Migration: one prepaid wallet in USD micros (Issue #34 P1)
-- Version: 020
-- Date: 2026-10-21
-- Description: Every price is in dollars (owner D1-D6), so the wallet becomes one integer balance
--              of USD micros (1 USD = 1,000,000) and the ledger records exact micros. No token
--              conversion is left in the money path (it overcharged the $0.02 fee by 1.1%).
--
--                users.balance_usd_micros               the one balance (trial merged in)
--                token_transactions.amount_usd_micros   signed micros per ledger row
--                token_transactions.tokens              nullable from now on (new rows: NULL)
--                token_transactions.transaction_type    += signup_credit, topup, chat_fee,
--                                                          widget_fee, balance_conversion
--                token_transactions.widget_id           the widget a widget_fee is for (P3)
--                token_transactions.stripe_checkout_session_id   top-up idempotency (P2)
--                token_transactions.idempotency_key     one fee per answer (chat_fee, R5)
--                programmatic_api_keys.budget_usd_micros_period   per-key cap in micros
--                widgets.daily_cap_usd_micros           per-widget daily cap (P3); NULL = default
--
--              The old token columns (users.token_balance, users.trial_tokens_remaining,
--              token_transactions.tokens, programmatic_api_keys.token_budget_period) stay,
--              unread. Dropping them is a later issue.
--
--              BACKFILL (owner-gated at deploy; this touches live balances):
--                * every row's amount_usd_micros = tokens * 316 (0.316 USD per 1,000 tokens,
--                  the rate the app charged at: exact, nothing rounds);
--                * every user without a balance_conversion row: balance_usd_micros =
--                  (token_balance + trial_tokens_remaining) * 316, recorded as one
--                  balance_conversion row of amount 0 (R6: the converted rows already carry
--                  the money; the description states the value);
--                * R1: the same users, unless x402 payers or the demo account, are topped up to
--                  $5 (5,000,000 micros) with one signup_credit row for the difference; nobody
--                  is lowered;
--                * a user left with a balance > 0 and subscription_status 'payment_required'
--                  is set to 'none' (a credit clears the debt flag).
--              Idempotent: a user who already has a balance_conversion or signup_credit row is
--              skipped, so a rerun grants nothing twice; the other backfills only fill NULLs.
--
--              Plan: docs/milestones/ISSUE_34_BILLING_DOLLARS.md §1.2, §3 R1, §4 R5 in
--              llmexpert-platform. Validated in a disposable Docker Postgres by
--              scripts/validate-migration-020.sh.

-- ---------------------------------------------------------------------------
-- Schema
-- ---------------------------------------------------------------------------

ALTER TABLE users ADD COLUMN IF NOT EXISTS balance_usd_micros BIGINT NOT NULL DEFAULT 0
    CONSTRAINT users_balance_usd_micros_check CHECK (balance_usd_micros >= 0);

COMMENT ON COLUMN users.balance_usd_micros IS
    'The prepaid wallet in USD micros (1 USD = 1,000,000), Issue #34. token_balance and trial_tokens_remaining are no longer read.';

ALTER TABLE token_transactions ADD COLUMN IF NOT EXISTS amount_usd_micros BIGINT;
ALTER TABLE token_transactions ALTER COLUMN tokens DROP NOT NULL;
ALTER TABLE token_transactions ADD COLUMN IF NOT EXISTS widget_id UUID
    REFERENCES widgets(id) ON DELETE SET NULL;
ALTER TABLE token_transactions ADD COLUMN IF NOT EXISTS stripe_checkout_session_id VARCHAR(255);
ALTER TABLE token_transactions ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(255);

ALTER TABLE token_transactions DROP CONSTRAINT IF EXISTS token_transactions_transaction_type_check;
ALTER TABLE token_transactions ADD CONSTRAINT token_transactions_transaction_type_check
    CHECK (transaction_type IN ('purchase', 'consumption', 'refund', 'trial_grant', 'adjustment',
                                'adjustment_shortfall', 'subscription_grant', 'subscription_renewal',
                                'ingest', 'x402_credit',
                                'signup_credit', 'topup', 'chat_fee', 'widget_fee', 'balance_conversion'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_token_transactions_stripe_checkout_session
    ON token_transactions(stripe_checkout_session_id)
    WHERE stripe_checkout_session_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_token_transactions_idempotency_key
    ON token_transactions(transaction_type, idempotency_key)
    WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_token_transactions_widget
    ON token_transactions(widget_id, created_at)
    WHERE widget_id IS NOT NULL;

COMMENT ON COLUMN token_transactions.amount_usd_micros IS
    'Signed amount in USD micros: credits positive, debits negative (Issue #34). Rows before 020 are backfilled as tokens * 316.';
COMMENT ON COLUMN token_transactions.idempotency_key IS
    'One row per (transaction_type, key), e.g. a chat_fee per chat-copilot message id (Issue #34 R5). NULL when the row needs none.';

ALTER TABLE programmatic_api_keys ADD COLUMN IF NOT EXISTS budget_usd_micros_period BIGINT
    CONSTRAINT programmatic_api_keys_budget_usd_micros_period_check
        CHECK (budget_usd_micros_period IS NULL OR budget_usd_micros_period > 0);

COMMENT ON COLUMN programmatic_api_keys.budget_usd_micros_period IS
    'Per-key spend cap for the billing period in USD micros; NULL = no key-level cap (Issue #34). Replaces token_budget_period.';

ALTER TABLE widgets ADD COLUMN IF NOT EXISTS daily_cap_usd_micros BIGINT
    CONSTRAINT widgets_daily_cap_usd_micros_check
        CHECK (daily_cap_usd_micros IS NULL OR daily_cap_usd_micros > 0);

COMMENT ON COLUMN widgets.daily_cap_usd_micros IS
    'Daily (UTC) spend cap for this widget''s visitor chats in USD micros; NULL = the default (Issue #34 P3).';

-- ---------------------------------------------------------------------------
-- Backfill (fills NULLs only; reruns change nothing)
-- ---------------------------------------------------------------------------

UPDATE token_transactions
   SET amount_usd_micros = tokens::bigint * 316
 WHERE amount_usd_micros IS NULL
   AND tokens IS NOT NULL;

UPDATE programmatic_api_keys
   SET budget_usd_micros_period = token_budget_period::bigint * 316
 WHERE budget_usd_micros_period IS NULL
   AND token_budget_period IS NOT NULL;

WITH todo AS (
    SELECT u.id,
           (u.token_balance::bigint + u.trial_tokens_remaining::bigint)       AS tokens,
           (u.token_balance::bigint + u.trial_tokens_remaining::bigint) * 316 AS converted,
           (u.user_kind <> 'x402_payer'
            AND u.id <> '00000000-0000-0000-0000-000000000001')               AS eligible
      FROM users u
     WHERE NOT EXISTS (
               SELECT 1 FROM token_transactions t
                WHERE t.user_id = u.id
                  AND t.transaction_type IN ('balance_conversion', 'signup_credit'))
),
plan AS (
    SELECT id, tokens, converted,
           CASE WHEN eligible AND converted < 5000000 THEN 5000000 - converted ELSE 0 END AS top_up
      FROM todo
),
conversion_rows AS (
    INSERT INTO token_transactions (user_id, transaction_type, tokens, amount_usd_micros, description)
    -- R6: the row records the conversion, not money. The converted rows are already in the
    -- ledger at tokens * 316, so the amount is 0; tokens keeps the count and the description
    -- the value (floored to the cent, as balances are shown).
    SELECT id, 'balance_conversion', tokens, 0,
           'Balance of ' || tokens || ' tokens converted to $'
             || to_char((converted / 10000) / 100.0, 'FM999999999990.00') || ' (Issue #34)'
      FROM plan
    RETURNING user_id
),
credit_rows AS (
    INSERT INTO token_transactions (user_id, transaction_type, tokens, amount_usd_micros, description)
    SELECT id, 'signup_credit', NULL, top_up, 'Starting balance topped up to $5.00 (Issue #34)'
      FROM plan
     WHERE top_up > 0
    RETURNING user_id
)
UPDATE users u
   SET balance_usd_micros = p.converted + p.top_up,
       subscription_status = CASE
           WHEN p.converted + p.top_up > 0 AND u.subscription_status = 'payment_required' THEN 'none'
           ELSE u.subscription_status
       END
  FROM plan p
 WHERE u.id = p.id;
