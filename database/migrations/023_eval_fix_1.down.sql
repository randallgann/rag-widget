-- Rollback for 023_eval_fix_1.sql
--
-- Drops the four columns and their CHECKs and restores the two column comments. A run made with
-- trials > 1 keeps its extra rows (they are ordinary result rows without a trial number), and the
-- stored sources are lost. Strategy entries with a "faithfulness" strategy, a top-level reasoning or
-- verdict stay in strategy_results JSONB; the pre-023 code ignores the keys it does not read.

ALTER TABLE eval_suites DROP CONSTRAINT IF EXISTS eval_suites_min_pass_rate_check;
ALTER TABLE eval_suites DROP COLUMN IF EXISTS min_pass_rate;

ALTER TABLE eval_runs DROP CONSTRAINT IF EXISTS eval_runs_trials_check;
ALTER TABLE eval_runs DROP COLUMN IF EXISTS trials;

ALTER TABLE eval_run_results DROP COLUMN IF EXISTS trial;
ALTER TABLE eval_run_results DROP COLUMN IF EXISTS sources;

COMMENT ON COLUMN eval_scenarios.scoring_strategy IS 'JSON array of scoring strategies to apply: keyword, semantic, llm-judge. Example: ["keyword", "llm-judge"]';
COMMENT ON COLUMN eval_runs.average_score IS 'Average composite score across all completed scenarios; NULL until run completes';
