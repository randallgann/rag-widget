import { logger } from '../../../config/logger';
import { ScoringStrategy } from '../../../types/eval';
import { Scorer, ScoringInput, StrategyResult, CompositeResult } from './types';
import { keywordScorer } from './keywordScorer';
import { semanticScorer } from './semanticScorer';
import { llmJudgeScorer } from './llmJudgeScorer';
import { faithfulnessScorer } from './faithfulnessScorer';

/**
 * Registry mapping scoring strategy names to their scorer implementations.
 * Exported for testing purposes.
 */
export const scorerRegistry: Record<ScoringStrategy, Scorer> = {
  'keyword': keywordScorer,
  'semantic': semanticScorer,
  'llm-judge': llmJudgeScorer,
  'faithfulness': faithfulnessScorer,
};

/**
 * Run scoring strategies in parallel and aggregate them (EVAL_FIX_1 R2).
 *
 * - Every selected strategy grades on its own terms: a judge by its verdict, keyword and semantic by
 *   their score against passThreshold.
 * - passed is the AND of every strategy's own pass. compositeScore is the mean of the graded scores,
 *   kept for the trend chart and labelled as a mean, never used for the verdict.
 * - A strategy that throws (including a judge that failed after its one retry) is listed in errored with
 *   its cause. The caller records the scenario as an error; the graded strategies are still returned so
 *   the reader sees what did grade.
 *
 * @param input - The scoring input (response, expectedAnswers, question, metadata, sources)
 * @param strategies - Array of strategy names to execute
 * @param passThreshold - Score threshold for keyword and semantic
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

  const settled = await Promise.allSettled(
    strategies.map(strategy => scorerRegistry[strategy].score(input, passThreshold))
  );

  const graded: StrategyResult[] = [];
  const errored: CompositeResult['errored'] = [];

  for (let i = 0; i < settled.length; i++) {
    const result = settled[i];
    if (result.status === 'fulfilled') {
      graded.push(result.value);
    } else {
      const error = result.reason?.message || String(result.reason);
      errored.push({ strategy: strategies[i], error });
      logger.warn('Scoring pipeline: strategy errored', { strategy: strategies[i], error });
    }
  }

  const compositeScore = graded.length > 0
    ? graded.reduce((sum, r) => sum + r.score, 0) / graded.length
    : 0;
  const passed = errored.length === 0 && graded.length > 0 && graded.every(r => r.passed);
  const duration_ms = Date.now() - startTime;

  logger.info('Scoring pipeline: completed', {
    compositeScore,
    passed,
    gradedCount: graded.length,
    erroredCount: errored.length,
    duration_ms,
  });

  return {
    compositeScore,
    passed,
    strategies: graded,
    errored,
    duration_ms,
  };
}
