-- Migration: Programmatic API keys for the /v1 programmatic access layer
-- Version: 012
-- Date: 2026-07-03
-- Description: Adds the channel-scoped programmatic API key tables (B3/B4):
--              programmatic_api_keys (owner, deterministic key_id lookup, hashed
--              secret, action scopes, token period budget), api_key_channels
--              (least-privilege channel allowlist), programmatic_api_key_audit
--              (issue/rotate/revoke/use trail), and a nullable api_key_id column
--              on token_transactions for per-key cost attribution (B5).
--              This is a NEW concept, separate from the widget-locked api_keys
--              table and the BYOK user_api_keys table.

-- Programmatic API keys: owned by a user (the tenant), scoped to channels + actions.
-- Full key format: llm_live_<key_id>_<secret>. Only the secret's SHA-256 hash is
-- stored; key_id is public and indexed for deterministic O(1) lookup.
CREATE TABLE IF NOT EXISTS programmatic_api_keys (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL DEFAULT 'default',
    key_id VARCHAR(32) NOT NULL UNIQUE,
    secret_hash VARCHAR(64) NOT NULL,
    key_prefix VARCHAR(64) NOT NULL,
    scopes TEXT[] NOT NULL DEFAULT ARRAY['query', 'read'],
    all_channels BOOLEAN NOT NULL DEFAULT FALSE,
    token_budget_period INTEGER CHECK (token_budget_period IS NULL OR token_budget_period > 0),
    rate_limit_per_minute INTEGER NOT NULL DEFAULT 60 CHECK (rate_limit_per_minute > 0),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    expires_at TIMESTAMP WITH TIME ZONE,
    last_used_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_programmatic_api_keys_user_id ON programmatic_api_keys(user_id);

-- Channel allowlist join table (least-privilege; all_channels=TRUE opts into all owner channels)
CREATE TABLE IF NOT EXISTS api_key_channels (
    api_key_id UUID NOT NULL REFERENCES programmatic_api_keys(id) ON DELETE CASCADE,
    channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (api_key_id, channel_id)
);

CREATE INDEX IF NOT EXISTS idx_api_key_channels_channel_id ON api_key_channels(channel_id);

-- Key lifecycle + usage audit trail (G6)
CREATE TABLE IF NOT EXISTS programmatic_api_key_audit (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    api_key_id UUID NOT NULL REFERENCES programmatic_api_keys(id) ON DELETE CASCADE,
    action VARCHAR(20) NOT NULL CHECK (action IN ('issue', 'rotate', 'revoke', 'use')),
    ip INET,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_programmatic_api_key_audit_key
    ON programmatic_api_key_audit(api_key_id, created_at DESC);

-- Per-key cost attribution on the token engine (B5)
ALTER TABLE token_transactions
    ADD COLUMN IF NOT EXISTS api_key_id UUID REFERENCES programmatic_api_keys(id) ON DELETE SET NULL;

-- Partial index: period-budget checks aggregate consumption per key by time window
CREATE INDEX IF NOT EXISTS idx_token_transactions_api_key
    ON token_transactions(api_key_id, created_at DESC)
    WHERE api_key_id IS NOT NULL;

COMMENT ON TABLE programmatic_api_keys IS
    'Channel-scoped programmatic API keys for /v1 (B4). Separate concept from the widget-locked api_keys table.';
COMMENT ON COLUMN programmatic_api_keys.key_id IS
    'Public key identifier embedded in llm_live_<key_id>_<secret>; indexed for deterministic lookup (no O(n) hash scan).';
COMMENT ON COLUMN programmatic_api_keys.secret_hash IS
    'SHA-256 hex digest of the secret half of the key. The plaintext secret is shown once at issuance and never stored.';
COMMENT ON COLUMN programmatic_api_keys.token_budget_period IS
    'Per-key spend cap for the current billing period, in native platform tokens (B5). NULL = no per-key cap (wallet still applies).';
COMMENT ON COLUMN token_transactions.api_key_id IS
    'Programmatic key that incurred this transaction, for per-key metering (B5). NULL for non-programmatic consumption.';
