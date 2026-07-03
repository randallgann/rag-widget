-- Rollback for 012_programmatic_api_keys.sql

DROP INDEX IF EXISTS idx_token_transactions_api_key;
ALTER TABLE token_transactions DROP COLUMN IF EXISTS api_key_id;

DROP TABLE IF EXISTS programmatic_api_key_audit;
DROP TABLE IF EXISTS api_key_channels;
DROP TABLE IF EXISTS programmatic_api_keys;
