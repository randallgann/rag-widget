-- Migration: Create eval run and eval run result tables
-- Version: 006
-- Date: 2026-02-27
--
-- Creates eval_runs and eval_run_results tables for tracking evaluation run
-- execution state and per-scenario results in the RAG evaluation system.
-- eval_runs tracks overall run lifecycle (pending -> running -> completed/failed/cancelled).
-- eval_run_results stores individual scenario outcomes with scoring details.

-- Eval runs table: tracks evaluation run lifecycle and aggregate results
CREATE TABLE IF NOT EXISTS eval_runs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    widget_id UUID NOT NULL REFERENCES widgets(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'running', 'completed', 'failed', 'cancelled')),
    suite_ids JSONB NOT NULL DEFAULT '[]',
    total_scenarios INTEGER DEFAULT 0,
    passed_count INTEGER DEFAULT 0,
    failed_count INTEGER DEFAULT 0,
    error_count INTEGER DEFAULT 0,
    average_score NUMERIC(5,4),
    started_at TIMESTAMP WITH TIME ZONE,
    completed_at TIMESTAMP WITH TIME ZONE,
    duration_ms INTEGER,
    error_message TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for eval_runs
CREATE INDEX IF NOT EXISTS idx_eval_runs_widget_id ON eval_runs(widget_id);
CREATE INDEX IF NOT EXISTS idx_eval_runs_user_id ON eval_runs(user_id);
CREATE INDEX IF NOT EXISTS idx_eval_runs_status ON eval_runs(status);
CREATE INDEX IF NOT EXISTS idx_eval_runs_created_at ON eval_runs(created_at DESC);

-- Eval run results table: per-scenario outcome with scoring details
CREATE TABLE IF NOT EXISTS eval_run_results (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    run_id UUID NOT NULL REFERENCES eval_runs(id) ON DELETE CASCADE,
    scenario_id VARCHAR(255) NOT NULL,
    suite_id VARCHAR(255),
    question TEXT NOT NULL,
    expected_answers JSONB NOT NULL DEFAULT '[]',
    actual_response TEXT,
    score NUMERIC(5,4),
    passed BOOLEAN,
    scoring_strategy JSONB NOT NULL DEFAULT '[]',
    strategy_results JSONB DEFAULT '[]',
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'running', 'completed', 'error', 'skipped')),
    error_message TEXT,
    duration_ms INTEGER,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for eval_run_results
CREATE INDEX IF NOT EXISTS idx_eval_run_results_run_id ON eval_run_results(run_id);
CREATE INDEX IF NOT EXISTS idx_eval_run_results_status ON eval_run_results(status);

-- Documentation comments
COMMENT ON TABLE eval_runs IS 'Tracks evaluation run lifecycle and aggregate results per widget';
COMMENT ON TABLE eval_run_results IS 'Per-scenario evaluation results with scoring details and response snapshots';
COMMENT ON COLUMN eval_runs.suite_ids IS 'JSON array of suite UUIDs included in this run';
COMMENT ON COLUMN eval_runs.average_score IS 'Average composite score across all completed scenarios; NULL until run completes';
COMMENT ON COLUMN eval_run_results.scenario_id IS 'UUID for DB scenarios, composite string for file-based scenarios';
COMMENT ON COLUMN eval_run_results.expected_answers IS 'Snapshot of expected answers at execution time';
COMMENT ON COLUMN eval_run_results.scoring_strategy IS 'JSON array of scoring strategies used for this scenario';
COMMENT ON COLUMN eval_run_results.strategy_results IS 'Array of StrategyResult objects from the scoring pipeline';
