import { logger } from '../../../config/logger';
import { ScoringStrategy } from '../../../types/eval';
import { Scorer, ScoringInput, StrategyResult, CompositeResult } from './types';
import { keywordScorer } from './keywordScorer';
import { semanticScorer } from './semanticScorer';
import { llmJudgeScorer } from './llmJudgeScorer';

/**
 * Registry mapping scoring strategy names to their scorer implementations.
 * Exported for testing purposes.
 */
export const scorerRegistry: Record<ScoringStrategy, Scorer> = {
  'keyword': keywordScorer,
  'semantic': semanticScorer,
  'llm-judge': llmJudgeScorer,
};

/**
 * Run scoring strategies in parallel and aggregate results into a composite score.
 *
 * This is the single entry point for Phase 3's eval runner. It:
 * 1. Validates the strategy list (non-empty, all recognized)
 * 2. Runs all specified strategies in parallel via Promise.allSettled
 * 3. Computes a simple-average composite score from successful strategies
 * 4. Handles partial failures: uses remaining scores and marks result as partial
 * 5. Returns individual StrategyResult[] alongside the composite
 *
 * @param input - The scoring input (response, expectedAnswers, question, metadata)
 * @param strategies - Array of strategy names to execute
 * @param passThreshold - Score threshold for pass/fail determination
 * @returns CompositeResult with individual and aggregated scores
 */
export async function runScoring(
  input: ScoringInput,
  strategies: ScoringStrategy[],
  passThreshold: number
): Promise<CompositeResult> {
  const startTime = Date.now();

  // Validation: at least one strategy required
  if (!strategies || strategies.length === 0) {
    throw new Error('At least one scoring strategy is required');
  }

  // Validation: all strategy names must be in the registry
  for (const strategy of strategies) {
    if (!(strategy in scorerRegistry)) {
      throw new Error(`Unknown scoring strategy: "${strategy}". Valid strategies: ${Object.keys(scorerRegistry).join(', ')}`);
    }
  }

  logger.info('Scoring pipeline: starting', {
    strategies,
    question: input.question.substring(0, 100),
  });

  // Run all strategies in parallel using Promise.allSettled
  const settled = await Promise.allSettled(
    strategies.map(strategy => scorerRegistry[strategy].score(input, passThreshold))
  );

  const successfulResults: StrategyResult[] = [];
  const failedStrategies: string[] = [];

  for (let i = 0; i < settled.length; i++) {
    const result = settled[i];
    const strategyName = strategies[i];

    if (result.status === 'fulfilled') {
      successfulResults.push(result.value);
    } else {
      failedStrategies.push(strategyName);
      logger.warn('Scoring pipeline: strategy failed', {
        strategy: strategyName,
        error: result.reason?.message || String(result.reason),
      });
    }
  }

  // Compute composite score as simple average of successful strategy scores
  let compositeScore: number;
  if (successfulResults.length > 0) {
    const scoreSum = successfulResults.reduce((sum, r) => sum + r.score, 0);
    compositeScore = scoreSum / successfulResults.length;
  } else {
    // All strategies failed
    compositeScore = 0;
  }

  const partial = failedStrategies.length > 0;
  const passed = compositeScore >= passThreshold;
  const duration_ms = Date.now() - startTime;

  logger.info('Scoring pipeline: completed', {
    compositeScore,
    passed,
    partial,
    successCount: successfulResults.length,
    failedCount: failedStrategies.length,
    duration_ms,
  });

  return {
    compositeScore,
    passed,
    strategies: successfulResults,
    partial,
    failedStrategies,
    duration_ms,
  };
}
