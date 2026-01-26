-- Migration: Create chat_telemetry table
-- Version: 001
-- Date: 2026-01-24
--
-- This table stores telemetry data for chat interactions, including
-- round-trip time (RTT) and time-to-first-token (TTFT) metrics for
-- performance analysis and model comparison.

-- Create the chat_telemetry table
CREATE TABLE IF NOT EXISTS chat_telemetry (
  id SERIAL PRIMARY KEY,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  channel_id UUID REFERENCES channels(id) ON DELETE CASCADE,  -- Optional for widget-centric telemetry
  widget_id UUID REFERENCES widgets(id) ON DELETE CASCADE,    -- Optional for channel-based telemetry
  message_id UUID NOT NULL,

  -- Timing metrics (milliseconds)
  rtt_ms INTEGER NOT NULL,
  ttft_ms INTEGER,

  -- Context
  model_name VARCHAR(100) NOT NULL,
  region VARCHAR(50),

  -- Status flags
  is_error BOOLEAN DEFAULT FALSE,
  is_partial BOOLEAN DEFAULT FALSE,
  error_message TEXT,

  -- Metadata
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Indexes for fast dashboard queries
CREATE INDEX IF NOT EXISTS idx_chat_telemetry_channel_created ON chat_telemetry (channel_id, created_at);
CREATE INDEX IF NOT EXISTS idx_chat_telemetry_widget_created ON chat_telemetry (widget_id, created_at);
CREATE INDEX IF NOT EXISTS idx_chat_telemetry_model_created ON chat_telemetry (model_name, created_at);
CREATE INDEX IF NOT EXISTS idx_chat_telemetry_region_created ON chat_telemetry (region, created_at);
CREATE INDEX IF NOT EXISTS idx_chat_telemetry_created ON chat_telemetry (created_at);
CREATE INDEX IF NOT EXISTS idx_chat_telemetry_user_created ON chat_telemetry (user_id, created_at);

-- Add comment for documentation
COMMENT ON TABLE chat_telemetry IS 'Stores timing telemetry for chat interactions to enable performance analysis';
COMMENT ON COLUMN chat_telemetry.rtt_ms IS 'Round-trip time in milliseconds from send to response complete';
COMMENT ON COLUMN chat_telemetry.ttft_ms IS 'Time to first token in milliseconds from send to first chunk received';
COMMENT ON COLUMN chat_telemetry.model_name IS 'AI model used for the interaction (e.g., gpt-4, gpt-3.5-turbo)';
COMMENT ON COLUMN chat_telemetry.region IS 'Deployment region handling the request (optional)';
COMMENT ON COLUMN chat_telemetry.is_partial IS 'True if response was interrupted before completion';
COMMENT ON COLUMN chat_telemetry.widget_id IS 'Widget ID for widget-centric chat telemetry (optional)';
