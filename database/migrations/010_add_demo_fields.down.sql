-- Rollback: Remove demo fields from widgets and demo system account
-- Version: 010
-- Date: 2026-05-20
-- Description: Reverses 010_add_demo_fields.sql.
--              Deletes the demo system account row, then drops the is_demo
--              and expires_at columns from widgets.

-- Remove the demo system account seed row
DELETE FROM users WHERE auth0_id = 'system|demo-account';

-- Drop demo-related columns from widgets
ALTER TABLE widgets DROP COLUMN IF EXISTS expires_at;
ALTER TABLE widgets DROP COLUMN IF EXISTS is_demo;
