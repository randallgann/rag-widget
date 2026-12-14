import { Op } from 'sequelize';
import EvalRunResult from '../../db/models/EvalRunResult';
import { EvalRunResultStatus, EvalSource, ScoringStrategy } from '../../types/eval';

/**
 * CRUD service for eval_run_results table.
 * Handles per-scenario result creation, updates, and queries.
 */

/**
 * Create a result record with status='pending' (pre-created before execution).
 */
async function createResult(data: {
  runId: string;
  scenarioId: string;
  suiteId: string | null;
  question: string;
  expectedAnswers: string[];
  scoringStrategy: ScoringStrategy[];
  /** Which trial of the scenario, 1..N (EVAL_FIX_1 R6) */
  trial?: number;
}): Promise<EvalRunResult> {
  const result = await EvalRunResult.create({
    runId: data.runId,
    scenarioId: data.scenarioId,
    suiteId: data.suiteId,
    question: data.question,
    expectedAnswers: data.expectedAnswers,
    scoringStrategy: data.scoringStrategy,
    strategyResults: [],
    sources: [],
    trial: data.trial ?? 1,
    status: 'pending',
  });
  return result;
}

/**
 * Update a result after scenario execution with scoring data.
 */
async function updateResult(
  resultId: string,
  updates: {
    actualResponse?: string;
    score?: number | null;
    passed?: boolean | null;
    strategyResults?: Record<string, any>[];
    sources?: EvalSource[];
    status?: EvalRunResultStatus;
    errorMessage?: string;
    durationMs?: number;
  }
): Promise<void> {
  const updateData: Record<string, any> = {};
  if (updates.actualResponse !== undefined) updateData.actualResponse = updates.actualResponse;
  if (updates.score !== undefined) updateData.score = updates.score;
  if (updates.passed !== undefined) updateData.passed = updates.passed;
  if (updates.strategyResults !== undefined) updateData.strategyResults = updates.strategyResults;
  if (updates.sources !== undefined) updateData.sources = updates.sources;
  if (updates.status !== undefined) updateData.status = updates.status;
  if (updates.errorMessage !== undefined) updateData.errorMessage = updates.errorMessage;
  if (updates.durationMs !== undefined) updateData.durationMs = updates.durationMs;

  await EvalRunResult.update(updateData, { where: { id: resultId } });
}

/**
 * Get all results for a run, ordered by createdAt ASC.
 */
async function getResultsByRunId(runId: string): Promise<EvalRunResult[]> {
  return EvalRunResult.findAll({
    where: { runId },
    // Pre-creation inserts scenario by scenario, trial 1..N, so createdAt keeps that order; trial breaks ties.
    order: [['createdAt', 'ASC'], ['trial', 'ASC']],
  });
}

/**
 * Count results that are no longer 'pending' (for progress tracking).
 */
async function countCompletedByRunId(runId: string): Promise<number> {
  return EvalRunResult.count({
    where: {
      runId,
      status: { [Op.ne]: 'pending' },
    },
  });
}

export const evalRunResultService = {
  createResult,
  updateResult,
  getResultsByRunId,
  countCompletedByRunId,
};
