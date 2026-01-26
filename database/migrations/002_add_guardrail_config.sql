-- Migration: Add guardrail configuration for widget token efficiency
-- Version: 002
-- Date: 2025-01-25
-- Description: Adds guardrail mode, config JSONB, and telemetry table for tracking
--              off-topic query rejections and token savings.

-- Add guardrail configuration columns to widgets table
ALTER TABLE widgets
ADD COLUMN IF NOT EXISTS guardrail_mode VARCHAR(20) DEFAULT 'balanced'
    CHECK (guardrail_mode IN ('strict', 'balanced', 'permissive', 'disabled'));

ALTER TABLE widgets
ADD COLUMN IF NOT EXISTS guardrail_config JSONB DEFAULT '{
    "relevanceThreshold": 0.70,
    "customRejectionMessage": null,
    "blockedPatterns": [],
    "allowedTopics": [],
    "enablePostLLMValidation": false
}'::jsonb;

-- Create guardrail_events table for telemetry
CREATE TABLE IF NOT EXISTS guardrail_events (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    widget_id UUID NOT NULL REFERENCES widgets(id) ON DELETE CASCADE,
    session_id VARCHAR(255),
    query_text TEXT NOT NULL,
    classification_result JSONB NOT NULL,
    rejection_reason VARCHAR(50),
    relevance_scores JSONB,
    tokens_saved INTEGER DEFAULT 0,
    processing_time_ms INTEGER,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Create indexes for efficient querying
CREATE INDEX IF NOT EXISTS idx_guardrail_events_widget_id ON guardrail_events(widget_id);
CREATE INDEX IF NOT EXISTS idx_guardrail_events_created_at ON guardrail_events(created_at);
CREATE INDEX IF NOT EXISTS idx_guardrail_events_rejection_reason ON guardrail_events(rejection_reason);
CREATE INDEX IF NOT EXISTS idx_guardrail_events_widget_created ON guardrail_events(widget_id, created_at);

-- Index on widgets for guardrail mode filtering
CREATE INDEX IF NOT EXISTS idx_widgets_guardrail_mode ON widgets(guardrail_mode);

-- Create a view for guardrail analytics aggregation
CREATE OR REPLACE VIEW guardrail_analytics AS
SELECT
    widget_id,
    DATE_TRUNC('day', created_at) as date,
    COUNT(*) as total_queries,
    COUNT(*) FILTER (WHERE rejection_reason IS NOT NULL) as rejected_queries,
    COUNT(*) FILTER (WHERE rejection_reason = 'off_topic') as off_topic_rejections,
    COUNT(*) FILTER (WHERE rejection_reason = 'injection') as injection_attempts,
    COUNT(*) FILTER (WHERE rejection_reason = 'low_relevance') as low_relevance_rejections,
    COUNT(*) FILTER (WHERE rejection_reason = 'no_documents') as no_document_rejections,
    COALESCE(SUM(tokens_saved), 0) as total_tokens_saved,
    ROUND(AVG(processing_time_ms)::numeric, 2) as avg_processing_time_ms
FROM guardrail_events
GROUP BY widget_id, DATE_TRUNC('day', created_at);

-- Add comment for documentation
COMMENT ON TABLE guardrail_events IS 'Telemetry table for tracking guardrail decisions and token savings';
COMMENT ON COLUMN widgets.guardrail_mode IS 'Guardrail strictness: strict, balanced, permissive, or disabled';
COMMENT ON COLUMN widgets.guardrail_config IS 'JSON configuration for guardrail behavior including thresholds and patterns';
