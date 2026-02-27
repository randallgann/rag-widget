import { Op } from 'sequelize';
import EvalRun from '../../db/models/EvalRun';
import { EvalRunStatus } from '../../types/eval';
import { logger } from '../../config/logger';

/**
 * CRUD service for eval_runs table.
 * Handles run lifecycle, summary aggregation, startup recovery, and retention purge.
 */

/**
 * Create a new eval run with status='pending'.
 */
async function createRun({ widgetId, userId, suiteIds }: {
  widgetId: string;
  userId: string;
  suiteIds: string[];
}): Promise<EvalRun> {
  const run = await EvalRun.create({
    widgetId,
    userId,
    suiteIds,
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
 * Recover runs stuck in 'running' state (e.g., after service restart).
 * Sets them to 'failed' with a descriptive error message.
 * Returns count of recovered runs.
 */
async function recoverStuckRuns(): Promise<number> {
  const [count] = await EvalRun.update(
    {
      status: 'failed' as EvalRunStatus,
      errorMessage: 'Service restarted during execution',
      completedAt: new Date(),
      updatedAt: new Date(),
    },
    {
      where: { status: 'running' },
    }
  );
  return count;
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
