import { Op } from 'sequelize';
import EvalRun from '../../db/models/EvalRun';
import EvalRunResult from '../../db/models/EvalRunResult';
import { EvalRunStatus, EvalRunResultStatus } from '../../types/eval';
import { logger } from '../../config/logger';
import { summarizeScenarios } from './scenarioOutcomes';

/**
 * CRUD service for eval_runs table.
 * Handles run lifecycle, summary aggregation, startup recovery, and retention purge.
 */

/**
 * Create a new eval run with status='pending'.
 */
async function createRun({ widgetId, userId, suiteIds, trials = 1 }: {
  widgetId: string;
  userId: string;
  suiteIds: string[];
  /** Times each scenario runs, 1..5 (EVAL_FIX_1 R6) */
  trials?: number;
}): Promise<EvalRun> {
  const run = await EvalRun.create({
    widgetId,
    userId,
    suiteIds,
    trials,
    status: 'pending',
  });
  logger.info(`Created eval run ${run.id} for widget ${widgetId}`);
  return run;
}

/**
 * Get a single run by primary key.
 */
async function getRunById(runId: string): Promise<EvalRun | null> {
  return EvalRun.findByPk(runId);
}

/**
 * List runs for a widget, ordered by createdAt DESC.
 */
async function listRunsByWidget(widgetId: string, limit: number = 20): Promise<EvalRun[]> {
  return EvalRun.findAll({
    where: { widgetId },
    order: [['createdAt', 'DESC']],
    limit,
  });
}

/**
 * Update run status and optional timing/error fields.
 */
async function updateStatus(
  runId: string,
  status: EvalRunStatus,
  extras?: {
    startedAt?: Date;
    completedAt?: Date;
    durationMs?: number;
    errorMessage?: string;
  }
): Promise<void> {
  const updates: Record<string, any> = { status, updatedAt: new Date() };
  if (extras?.startedAt !== undefined) updates.startedAt = extras.startedAt;
  if (extras?.completedAt !== undefined) updates.completedAt = extras.completedAt;
  if (extras?.durationMs !== undefined) updates.durationMs = extras.durationMs;
  if (extras?.errorMessage !== undefined) updates.errorMessage = extras.errorMessage;

  await EvalRun.update(updates, { where: { id: runId } });
}

/**
 * Update aggregate summary stats on a run.
 */
async function updateSummary(
  runId: string,
  summary: {
    totalScenarios: number;
    passedCount: number;
    failedCount: number;
    errorCount: number;
    averageScore: number | null;
  }
): Promise<void> {
  await EvalRun.update(
    {
      totalScenarios: summary.totalScenarios,
      passedCount: summary.passedCount,
      failedCount: summary.failedCount,
      errorCount: summary.errorCount,
      averageScore: summary.averageScore,
      updatedAt: new Date(),
    },
    { where: { id: runId } }
  );
}

/**
 * Per-run recovery info returned by recoverStuckRuns().
 */
interface RecoveredRunInfo {
  runId: string;
  previousStatus: string;
  totalScenarios: number;
  completedCount: number;
  skippedCount: number;
}

/**
 * Recover a single stuck run: mark orphaned results as 'skipped',
 * recalculate counts, and set the run to 'failed' with a descriptive message.
 */
async function recoverSingleRun(run: EvalRun, recoveryTimestamp: Date): Promise<void> {
  // Fetch all results for this run
  const results = await EvalRunResult.findAll({ where: { runId: run.id } });

  // Count results by status
  let completedCount = 0;
  let orphanedCount = 0;

  for (const result of results) {
    if (result.status === 'completed') {
      completedCount++;
    } else if (result.status === 'pending' || result.status === 'running') {
      orphanedCount++;
    }
  }

  // Passed, failed and error counts are per scenario across its trials, by the same function as
  // the runner's finalize step (EVAL_FIX_1 R6, R12b). A scenario with an unfinished trial is neither.
  // Lazy: a static model import breaks the suites that mock config/db.
  const { evalSuiteService } = await import('./evalSuiteService');
  const minPassRates = await evalSuiteService.getMinPassRates(results.map(r => r.suiteId));
  const suiteOf = new Map(results.map(r => [r.scenarioId, r.suiteId]));
  const { passedCount, failedCount, errorCount } = summarizeScenarios(
    results,
    id => minPassRates.get(suiteOf.get(id) || '') ?? 1
  );

  // For total scenarios: use results.length if > 0, otherwise fall back to run.totalScenarios
  const totalScenarios = results.length > 0 ? results.length : run.totalScenarios;

  // Mark orphaned results as 'skipped' (only if there are any)
  if (orphanedCount > 0) {
    await EvalRunResult.update(
      {
        status: 'skipped' as EvalRunResultStatus,
        errorMessage: 'Skipped due to service restart',
      },
      {
        where: {
          runId: run.id,
          status: { [Op.in]: ['pending', 'running'] },
        },
      }
    );
  }

  // Build descriptive error message with formatted timestamp
  const formattedTimestamp = recoveryTimestamp
    .toISOString()
    .replace('T', ' ')
    .replace(/\.\d{3}Z$/, ' UTC');

  let errorMessage: string;
  if (run.status === 'running') {
    errorMessage = `Run was in progress when service restarted at ${formattedTimestamp}. ${completedCount} of ${totalScenarios} scenarios completed before restart. ${orphanedCount} scenarios skipped.`;
  } else {
    // pending
    errorMessage = `Run was queued when service restarted at ${formattedTimestamp}. 0 of ${totalScenarios} scenarios were evaluated. ${totalScenarios} scenarios skipped.`;
  }

  // Update the run to failed with recalculated counts
  await EvalRun.update(
    {
      status: 'failed' as EvalRunStatus,
      errorMessage,
      completedAt: recoveryTimestamp,
      passedCount,
      failedCount,
      errorCount,
      updatedAt: new Date(),
    },
    { where: { id: run.id } }
  );
}

/**
 * Recover runs stuck in 'running' or 'pending' state (e.g., after service restart).
 * Marks orphaned results as 'skipped', recalculates progress counts, and produces
 * per-run error messages with recovery timestamp and scenario breakdown.
 * Returns array of recovered run info for structured logging by the orchestrator.
 */
async function recoverStuckRuns(): Promise<RecoveredRunInfo[]> {
  const recoveryTimestamp = new Date();
  const recoveredRuns: RecoveredRunInfo[] = [];

  // Find ALL stuck runs (both 'running' and 'pending')
  const stuckRuns = await EvalRun.findAll({
    where: { status: { [Op.in]: ['running', 'pending'] } },
  });

  for (const run of stuckRuns) {
    // Get result counts before recovery for the return info
    const results = await EvalRunResult.findAll({ where: { runId: run.id } });
    let completedCount = 0;
    let orphanedCount = 0;
    for (const result of results) {
      if (result.status === 'completed') {
        completedCount++;
      } else if (result.status === 'pending' || result.status === 'running') {
        orphanedCount++;
      }
    }
    const totalScenarios = results.length > 0 ? results.length : run.totalScenarios;

    await recoverSingleRun(run, recoveryTimestamp);

    recoveredRuns.push({
      runId: run.id,
      previousStatus: run.status,
      totalScenarios,
      completedCount,
      skippedCount: orphanedCount,
    });
  }

  return recoveredRuns;
}

/**
 * Purge old completed/failed/cancelled runs older than retentionDays.
 * CASCADE deletes associated eval_run_results.
 * Returns count of deleted runs.
 */
async function purgeOldRuns(retentionDays: number): Promise<number> {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - retentionDays);

  const count = await EvalRun.destroy({
    where: {
      createdAt: { [Op.lt]: cutoff },
      status: { [Op.in]: ['completed', 'failed', 'cancelled'] },
    },
  });
  return count;
}

export const evalRunService = {
  createRun,
  getRunById,
  listRunsByWidget,
  updateStatus,
  updateSummary,
  recoverStuckRuns,
  purgeOldRuns,
};
