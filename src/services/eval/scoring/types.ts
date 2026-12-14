import { EvalSource, ScoringStrategy } from '../../../types/eval';

/**
 * Input shape -- everything a scorer needs.
 * Scorers are pure functions: they receive all context via ScoringInput
 * and return results with no side effects or database access.
 */
export interface ScoringInput {
  /** Actual RAG response text to evaluate */
  response: string;
  /** Acceptable answer strings from the scenario definition */
  expectedAnswers: string[];
  /** Original question (provides context for LLM-judge) */
  question: string;
  /** Suite-level config (e.g., custom judge prompt, model overrides) */
  metadata?: Record<string, any>;
  /**
   * The passages the widget retrieved for this answer (queryResult.sources). The runner always sets it;
   * the faithfulness grader reads it (EVAL_FIX_1 R5).
   */
  sources?: EvalSource[];
}

/** A judge's binary label (EVAL_FIX_1 R3). */
export type JudgeVerdict = 'pass' | 'fail';

/**
 * Output shape -- common across all scoring strategies.
 * Every scorer returns this structure regardless of implementation.
 */
export interface StrategyResult {
  /** Which scoring strategy produced this result */
  strategy: ScoringStrategy;
  /** Normalized score between 0.0 and 1.0 */
  score: number;
  /** Whether this strategy passed: its verdict for a judge, its score against the threshold otherwise */
  passed: boolean;
  /** The judge's reasoning, written before its verdict; null for keyword and semantic (EVAL_FIX_1 R1) */
  reasoning: string | null;
  /** The judge's label; null for keyword and semantic (EVAL_FIX_1 R1) */
  verdict: JudgeVerdict | null;
  /** Wall-clock execution time in milliseconds */
  duration_ms: number;
  /** Strategy-specific match details (e.g., keyword matches, reasoning) */
  details: Record<string, any>;
}

/**
 * Composite result from running multiple scoring strategies on a single scenario.
 * Produced by the scoring pipeline when a scenario specifies multiple strategies.
 */
export interface CompositeResult {
  /** Mean of the graded strategies' scores: a display figure, not the verdict */
  compositeScore: number;
  /** The AND of every graded strategy's own pass (EVAL_FIX_1 R2); meaningless when errored is non-empty */
  passed: boolean;
  /** Individual results from each strategy that graded */
  strategies: StrategyResult[];
  /** Strategies that could not grade (a thrown scorer, or a judge that failed after its retry), with the cause */
  errored: Array<{ strategy: ScoringStrategy; error: string }>;
  /** Total wall-clock time for all strategies */
  duration_ms: number;
}

/**
 * Scorer interface -- strategy pattern.
 * All scoring strategy implementations must satisfy this contract.
 * Scorers are registered in a registry and selected by name at runtime.
 */
export interface Scorer {
  /** The strategy name this scorer implements */
  readonly name: ScoringStrategy;
  /** Execute scoring against the provided input, comparing to passThreshold */
  score(input: ScoringInput, passThreshold: number): Promise<StrategyResult>;
}

/**
 * Detail record for a single keyword match attempt.
 * Used by the keyword scorer to report which keywords were found/missed.
 */
export interface KeywordMatchDetail {
  /** The original keyword being searched for */
  keyword: string;
  /** Whether the keyword was found in the response */
  found: boolean;
  /** How the keyword was matched, if found */
  matchedAs?: 'exact' | 'stemmed';
}
