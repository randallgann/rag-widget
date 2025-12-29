-- Migration: Add compound indexes for token_transactions table
-- Issue: 005 - Missing Compound Index on token_transactions Table
-- Date: 2025-12-27
--
-- This migration adds compound indexes to optimize the common query patterns
-- for token reconciliation lookups. Without these indexes, queries would
-- require full table scans or inefficient index merges at scale.
--
-- Query pattern being optimized:
--   SELECT * FROM token_transactions
--   WHERE user_id = ? AND chat_session_id = ? AND transaction_type = 'consumption'
--   ORDER BY created_at DESC
--   LIMIT 1

-- ============================================================================
-- STEP 1: ADD COMPOUND INDEXES
-- ============================================================================

-- Primary compound index matching the exact query pattern for reconciliation
-- Column order optimized for: equality filters first, then ordering column
CREATE INDEX IF NOT EXISTS idx_token_transactions_reconciliation
  ON token_transactions(user_id, chat_session_id, transaction_type, created_at DESC);

-- Secondary index for session-based lookups (when user_id is not known)
-- Useful for queries that look up transactions by session and type
CREATE INDEX IF NOT EXISTS idx_token_transactions_session_lookup
  ON token_transactions(chat_session_id, transaction_type, created_at DESC);

-- ============================================================================
-- STEP 2: VERIFY INDEXES WERE CREATED
-- ============================================================================

-- Verify compound indexes exist
SELECT
    indexname,
    indexdef
FROM pg_indexes
WHERE tablename = 'token_transactions'
AND indexname IN (
    'idx_token_transactions_reconciliation',
    'idx_token_transactions_session_lookup'
);

-- ============================================================================
-- STEP 3: ANALYZE TABLE TO UPDATE STATISTICS
-- ============================================================================

-- Update table statistics so the query planner uses the new indexes
ANALYZE token_transactions;

-- ============================================================================
-- VERIFICATION QUERIES (Optional - run manually to confirm index usage)
-- ============================================================================

-- To verify the index is being used, run EXPLAIN ANALYZE on a sample query:
--
-- EXPLAIN ANALYZE
-- SELECT * FROM token_transactions
-- WHERE user_id = '00000000-0000-0000-0000-000000000001'
--   AND chat_session_id = '00000000-0000-0000-0000-000000000001'
--   AND transaction_type = 'consumption'
-- ORDER BY created_at DESC
-- LIMIT 1;
--
-- Expected: Should show "Index Scan using idx_token_transactions_reconciliation"
-- instead of "Seq Scan" or multiple index scans with Bitmap operations
