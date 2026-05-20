-- Migration: Add demo fields to widgets + seed demo system account
-- Version: 010
-- Date: 2026-05-20
-- Description: Adds is_demo BOOLEAN and expires_at TIMESTAMPTZ to widgets table.
--              Seeds a demo system account row in users with synthetic auth0_id.
--              Idempotency: uses ADD COLUMN IF NOT EXISTS and WHERE NOT EXISTS guards.
--              Security note (T-17-01): The demo system account uses a synthetic
--              auth0_id 'system|demo-account' that can never authenticate via Auth0
--              (no real IdP entry). It only owns demo widget rows.

-- Add is_demo flag (idempotent)
ALTER TABLE widgets
ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN widgets.is_demo IS 'When true, widget bypasses API key requirement; owned by demo system account or ephemeral paste-URL session.';

-- Add expires_at for ephemeral demo widget TTL (idempotent)
ALTER TABLE widgets
ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NULL;

COMMENT ON COLUMN widgets.expires_at IS 'NULL = permanent. Non-null = ephemeral demo widget TTL; cleanup job deletes rows past this timestamp.';

-- Seed demo system account (idempotent)
-- DEMO_ACCOUNT_ID env var = '00000000-0000-0000-0000-000000000001'
INSERT INTO users (id, auth0_id, email, name, role, created_at, updated_at)
SELECT
  '00000000-0000-0000-0000-000000000001',  -- Fixed UUID for DEMO_ACCOUNT_ID env var
  'system|demo-account',                   -- Synthetic auth0_id; never logs in via Auth0
  'demo@system.internal',
  'Demo System Account',
  'admin',
  NOW(),
  NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM users WHERE auth0_id = 'system|demo-account'
);
