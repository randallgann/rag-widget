-- Migration: Convert scoring_strategy from VARCHAR to JSONB array
-- Version: 005
-- Date: 2026-02-27
--
-- Converts eval_scenarios.scoring_strategy from VARCHAR(20) to JSONB array
-- to support multiple scoring strategies per scenario (e.g., ['keyword', 'llm-judge']).
-- Existing single-string values are automatically converted to single-element arrays.

-- Drop the old CHECK constraint (it was for VARCHAR values)
ALTER TABLE eval_scenarios
  DROP CONSTRAINT IF EXISTS eval_scenarios_scoring_strategy_check;

-- Convert existing single-string values to JSONB arrays in one atomic operation
ALTER TABLE eval_scenarios
  ALTER COLUMN scoring_strategy TYPE JSONB
  USING jsonb_build_array(scoring_strategy);

-- Set default for new rows
ALTER TABLE eval_scenarios
  ALTER COLUMN scoring_strategy SET DEFAULT '["keyword"]';

-- Update column documentation
COMMENT ON COLUMN eval_scenarios.scoring_strategy IS 'JSON array of scoring strategies to apply: keyword, semantic, llm-judge. Example: ["keyword", "llm-judge"]';
