-- Migration: Add judge_prompt column to eval_suites
-- Version: 007
-- Date: 2026-02-28

ALTER TABLE eval_suites ADD COLUMN IF NOT EXISTS judge_prompt TEXT;

COMMENT ON COLUMN eval_suites.judge_prompt IS 'Optional custom LLM-judge prompt template. Replaces default prompt when provided. Must contain {question}, {expectedAnswer}, {response} placeholders.';
