-- Migration: Create eval scenario tables
-- Version: 004
-- Date: 2026-02-26
--
-- Creates eval_suites and eval_scenarios tables for the RAG evaluation system.
-- eval_suites group evaluation scenarios per widget.
-- eval_scenarios define individual question/expected-answer pairs with scoring configuration.

-- Eval suites table: groups evaluation scenarios per widget
CREATE TABLE IF NOT EXISTS eval_suites (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    widget_id UUID NOT NULL REFERENCES widgets(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    description TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- Prevent duplicate suite names per widget
    CONSTRAINT eval_suites_widget_name_unique UNIQUE (widget_id, name)
);

-- Indexes for eval_suites
CREATE INDEX IF NOT EXISTS idx_eval_suites_widget_id ON eval_suites(widget_id);

-- Eval scenarios table: individual question/expected-answer pairs with scoring config
CREATE TABLE IF NOT EXISTS eval_scenarios (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    suite_id UUID NOT NULL REFERENCES eval_suites(id) ON DELETE CASCADE,
    question TEXT NOT NULL,
    expected_answers JSONB NOT NULL DEFAULT '[]',
    scoring_strategy VARCHAR(20) NOT NULL CHECK (scoring_strategy IN ('keyword', 'semantic', 'llm-judge')),
    pass_threshold NUMERIC(3,2) DEFAULT 0.70 CHECK (pass_threshold >= 0 AND pass_threshold <= 1),
    metadata JSONB DEFAULT '{}',
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for eval_scenarios
CREATE INDEX IF NOT EXISTS idx_eval_scenarios_suite_id ON eval_scenarios(suite_id);

-- Documentation comments
COMMENT ON TABLE eval_suites IS 'Groups evaluation scenarios per widget for RAG quality testing';
COMMENT ON TABLE eval_scenarios IS 'Individual question/expected-answer pairs with scoring configuration for RAG evaluation';
COMMENT ON COLUMN eval_scenarios.expected_answers IS 'JSON array of acceptable answer strings';
COMMENT ON COLUMN eval_scenarios.scoring_strategy IS 'Scoring method: keyword (exact match), semantic (embedding cosine), or llm-judge (LLM evaluation)';
COMMENT ON COLUMN eval_scenarios.pass_threshold IS 'Minimum score (0.00-1.00) for a scenario to pass; defaults to 0.70';
COMMENT ON COLUMN eval_scenarios.metadata IS 'Extensible JSON field for tags, forkedFrom, source tracking, etc.';
