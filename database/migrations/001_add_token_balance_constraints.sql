-- Migration: Add database-level constraints for token balances
-- Issue: 004 - Missing Database-Level Constraints for Token Balances
-- Date: 2025-12-27
--
-- This migration adds:
-- 1. NOT NULL constraints on token_balance and trial_tokens_remaining
-- 2. CHECK constraints to ensure non-negative values
-- 3. UNIQUE constraint on stripe_charge_id in token_transactions
--
-- IMPORTANT: Run the validation queries first to check for data issues.

-- ============================================================================
-- STEP 1: DATA VALIDATION (Run these first to check for issues)
-- ============================================================================

-- Check for NULL values in token balance fields
SELECT 'NULL token_balance' as issue, COUNT(*) as count
FROM users WHERE token_balance IS NULL
UNION ALL
SELECT 'NULL trial_tokens_remaining' as issue, COUNT(*) as count
FROM users WHERE trial_tokens_remaining IS NULL;

-- Check for negative values (would violate CHECK constraints)
SELECT 'Negative token_balance' as issue, COUNT(*) as count
FROM users WHERE token_balance < 0
UNION ALL
SELECT 'Negative trial_tokens_remaining' as issue, COUNT(*) as count
FROM users WHERE trial_tokens_remaining < 0;

-- Check for duplicate stripe_charge_ids (excluding NULLs)
SELECT 'Duplicate stripe_charge_id' as issue, COUNT(*) as count
FROM (
    SELECT stripe_charge_id
    FROM token_transactions
    WHERE stripe_charge_id IS NOT NULL
    GROUP BY stripe_charge_id
    HAVING COUNT(*) > 1
) duplicates;

-- ============================================================================
-- STEP 2: FIX NULL VALUES (Safe - these should be 0 anyway per defaults)
-- ============================================================================

-- Set NULL token_balance to 0 (the default value)
UPDATE users SET token_balance = 0 WHERE token_balance IS NULL;

-- Set NULL trial_tokens_remaining to 0 (conservative default)
UPDATE users SET trial_tokens_remaining = 0 WHERE trial_tokens_remaining IS NULL;

-- ============================================================================
-- STEP 3: ADD CONSTRAINTS (Only run if validation passes)
-- ============================================================================

-- Add NOT NULL constraint to token_balance
ALTER TABLE users ALTER COLUMN token_balance SET NOT NULL;

-- Add NOT NULL constraint to trial_tokens_remaining
ALTER TABLE users ALTER COLUMN trial_tokens_remaining SET NOT NULL;

-- Add CHECK constraint for non-negative token_balance
-- Use DO block to check if constraint exists first
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'check_token_balance_non_negative'
    ) THEN
        ALTER TABLE users ADD CONSTRAINT check_token_balance_non_negative
            CHECK (token_balance >= 0);
    END IF;
END $$;

-- Add CHECK constraint for non-negative trial_tokens_remaining
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'check_trial_tokens_non_negative'
    ) THEN
        ALTER TABLE users ADD CONSTRAINT check_trial_tokens_non_negative
            CHECK (trial_tokens_remaining >= 0);
    END IF;
END $$;

-- Add UNIQUE constraint on stripe_charge_id
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'token_transactions_stripe_charge_id_key'
    ) THEN
        ALTER TABLE token_transactions
            ADD CONSTRAINT token_transactions_stripe_charge_id_key
            UNIQUE (stripe_charge_id);
    END IF;
END $$;

-- ============================================================================
-- STEP 4: VERIFY CONSTRAINTS WERE APPLIED
-- ============================================================================

-- Verify NOT NULL constraints
SELECT
    column_name,
    is_nullable
FROM information_schema.columns
WHERE table_name = 'users'
AND column_name IN ('token_balance', 'trial_tokens_remaining');

-- Verify CHECK constraints exist
SELECT conname, pg_get_constraintdef(oid) as constraint_definition
FROM pg_constraint
WHERE conrelid = 'users'::regclass
AND contype = 'c'
AND conname LIKE 'check_%';

-- Verify UNIQUE constraint on stripe_charge_id
SELECT conname, pg_get_constraintdef(oid) as constraint_definition
FROM pg_constraint
WHERE conrelid = 'token_transactions'::regclass
AND contype = 'u';
