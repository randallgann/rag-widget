-- Migration: widget evals, per-dimension results, faithfulness and trials (EVAL_FIX_1)
-- Version: 023
-- Date: 2026-12-14
-- Description: docs/milestones/EVAL_FIX_1.md §1.2 in llmexpert-platform.
--
--                eval_run_results.sources   the retrieved passages for the answer, on every row (R5)
--                eval_run_results.trial     1..N; one row per scenario per trial (R6)
--                eval_runs.trials           1..5, default 1 (R6)
--                eval_suites.min_pass_rate  0.00..1.00, default 1.00 (R6)
--
--              Judge reasoning and verdict live inside each strategy_results entry, not in a
--              column (R1). The faithfulness strategy needs no schema change: scoring_strategy is
--              JSONB, so only its column comment is updated.
--
--              Idempotent: columns use IF NOT EXISTS; the two CHECKs are dropped and re-added
--              under their names. Every existing row takes the defaults (trial 1, trials 1,
--              min_pass_rate 1.00, sources []), which reproduce today's behaviour. No Qdrant
--              collection is touched.
--
--              Validated in a disposable Docker Postgres by
--              scripts/validate-migration-023.sh.

ALTER TABLE eval_run_results ADD COLUMN IF NOT EXISTS sources JSONB DEFAULT '[]';
ALTER TABLE eval_run_results ADD COLUMN IF NOT EXISTS trial SMALLINT NOT NULL DEFAULT 1;

ALTER TABLE eval_runs ADD COLUMN IF NOT EXISTS trials SMALLINT NOT NULL DEFAULT 1;
ALTER TABLE eval_runs DROP CONSTRAINT IF EXISTS eval_runs_trials_check;
ALTER TABLE eval_runs ADD CONSTRAINT eval_runs_trials_check CHECK (trials BETWEEN 1 AND 5);

ALTER TABLE eval_suites ADD COLUMN IF NOT EXISTS min_pass_rate NUMERIC(3,2) NOT NULL DEFAULT 1.00;
ALTER TABLE eval_suites DROP CONSTRAINT IF EXISTS eval_suites_min_pass_rate_check;
ALTER TABLE eval_suites ADD CONSTRAINT eval_suites_min_pass_rate_check
    CHECK (min_pass_rate >= 0 AND min_pass_rate <= 1);

COMMENT ON COLUMN eval_run_results.sources IS
    'The passages the widget retrieved for this answer (queryResult.sources), uncut; stored on every run so judge verdicts can be audited (EVAL_FIX_1 R5).';
COMMENT ON COLUMN eval_run_results.trial IS
    'Which trial of the scenario this row is, 1..N; a run stores one row per scenario per trial (EVAL_FIX_1 R6).';
COMMENT ON COLUMN eval_runs.trials IS
    'How many times each scenario runs, 1..5; run counts are per scenario (EVAL_FIX_1 R6).';
COMMENT ON COLUMN eval_suites.min_pass_rate IS
    'Share of a scenario''s trials that must pass for the scenario to pass, 0.00..1.00; 1.00 = every trial (EVAL_FIX_1 R6).';
COMMENT ON COLUMN eval_scenarios.scoring_strategy IS
    'JSON array of scoring strategies to apply: keyword, semantic, llm-judge, faithfulness. Example: ["keyword", "llm-judge"]. A scenario passes only if every strategy passes (EVAL_FIX_1 R2).';
COMMENT ON COLUMN eval_runs.average_score IS
    'Mean over scenarios of the mean of their trials'' strategy scores; a display figure, not the verdict. NULL until run completes';
