import { logger } from '../../config/logger';
import { config } from '../../config/environment';
import { evalRunService } from './evalRunService';
import { evalRunResultService } from './evalRunResultService';
import { evalScenarioService } from './evalScenarioService';
import { runScoring } from './scoring/scoringPipeline';
import { widgetService } from '../widget/widgetService';
import Widget from '../../db/models/Widget';
import { EvalSource, UnifiedScenario } from '../../types/eval';
import { summarizeScenarios } from './scenarioOutcomes';

// ---------------------------------------------------------------------------
// In-memory concurrency tracking
// ---------------------------------------------------------------------------

const activeRunsByWidget = new Map<string, string>(); // widgetId -> runId
let activeRunCount = 0;
const MAX_CONCURRENT_RUNS = parseInt(process.env.EVAL_MAX_CONCURRENT_RUNS || '3', 10);
const cancelledRuns = new Set<string>();

// ---------------------------------------------------------------------------
// Concurrency gating
// ---------------------------------------------------------------------------

/**
 * Check whether a new run can be started for the given widget.
 * Returns { allowed: true } or { allowed: false, reason: string }.
 */
function canStartRun(widgetId: string): { allowed: boolean; reason?: string } {
  if (activeRunsByWidget.has(widgetId)) {
    return { allowed: false, reason: 'A run is already in progress for this widget' };
  }
  if (activeRunCount >= MAX_CONCURRENT_RUNS) {
    return { allowed: false, reason: 'System concurrent run limit reached. Try again later.' };
  }
  return { allowed: true };
}

// ---------------------------------------------------------------------------
// Pre-flight health check
// ---------------------------------------------------------------------------

/**
 * Check if the chat-copilot service is reachable by probing its /healthz endpoint.
 * Returns { healthy: true } if the service responds with 2xx within 5 seconds.
 * Returns { healthy: false } for any failure: connection refused, timeout, 5xx.
 * All failure modes are treated identically per design decision.
 */
async function checkChatServiceHealth(): Promise<{ healthy: boolean }> {
  const baseUrl = config.kernelApi?.baseUrl || 'http://localhost:3080';
  const healthUrl = `${baseUrl}/healthz`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(healthUrl, { method: 'GET', signal: controller.signal });
    clearTimeout(timeout);
    return { healthy: response.ok };
  } catch (_error: any) {
    clearTimeout(timeout);
    logger.error(`Pre-flight health check failed: chat-copilot unreachable at ${healthUrl}`);
    return { healthy: false };
  }
}

// ---------------------------------------------------------------------------
// Cooperative cancellation
// ---------------------------------------------------------------------------

/**
 * Request cancellation of a run. The execution loop checks this flag
 * before each scenario and transitions the run to 'cancelled' when seen.
 */
function cancelRun(runId: string): boolean {
  cancelledRuns.add(runId);
  logger.info(`Cancellation requested for eval run ${runId}`);
  return true;
}

// ---------------------------------------------------------------------------
// Core execution loop
// ---------------------------------------------------------------------------

/**
 * Execute an eval run: load scenarios, create result records, iterate through
 * each scenario sequentially, score responses, and persist results.
 *
 * This method runs in-process (fire-and-forget via setImmediate from controller).
 * All state cleanup is guaranteed via finally blocks.
 */
async function executeRun(runId: string, userId: string, widgetId: string): Promise<void> {
  // Register the run for concurrency tracking
  activeRunsByWidget.set(widgetId, runId);
  activeRunCount++;

  const startedAt = new Date();

  try {
    // 1. Mark run as running
    await evalRunService.updateStatus(runId, 'running', { startedAt });
    logger.info(`Eval run ${runId} started for widget ${widgetId}`);

    // 2. Load and validate the widget
    const widget = await Widget.findByPk(widgetId);
    if (!widget || widget.qdrantCollectionStatus !== 'created') {
      await evalRunService.updateStatus(runId, 'failed', {
        errorMessage: 'Widget not found or collection not ready',
        completedAt: new Date(),
        durationMs: Date.now() - startedAt.getTime(),
      });
      logger.error(`Eval run ${runId} failed: widget not found or collection not ready`);
      return;
    }

    // 3. Load the run record to get suiteIds
    const run = await evalRunService.getRunById(runId);
    if (!run) {
      logger.error(`Eval run ${runId} not found after creation`);
      return;
    }
    const suiteIds = run.suiteIds;

    // 4. Load all scenarios for this widget, filter by selected suiteIds
    const allScenarios = await evalScenarioService.getAllForWidget(widgetId);
    const scenarios = allScenarios.filter(s => {
      // DB scenarios: suiteId must be in the selected suiteIds
      if (s.source === 'database') {
        return suiteIds.includes(s.suiteId);
      }
      // File-based scenarios: include if no suiteId filter (they have empty suiteId)
      // or if their suite name matches. For now, include all file-based scenarios
      // when running any suite (they are always included as supplemental).
      return true;
    });

    if (scenarios.length === 0) {
      await evalRunService.updateStatus(runId, 'completed', {
        completedAt: new Date(),
        durationMs: Date.now() - startedAt.getTime(),
      });
      await evalRunService.updateSummary(runId, {
        totalScenarios: 0,
        passedCount: 0,
        failedCount: 0,
        errorCount: 0,
        averageScore: null,
      });
      logger.info(`Eval run ${runId} completed with 0 scenarios`);
      return;
    }

    // 5. Pre-create one result record per scenario per trial (status='pending') for progress tracking
    //    (EVAL_FIX_1 R6): scenario by scenario, trial 1..N.
    const trials = Math.min(5, Math.max(1, Number(run.trials) || 1));
    const work: Array<{ scenario: UnifiedScenario; trial: number; resultId: string }> = [];
    for (const scenario of scenarios) {
      for (let trial = 1; trial <= trials; trial++) {
        const result = await evalRunResultService.createResult({
          runId,
          scenarioId: scenario.id,
          suiteId: scenario.suiteId || null,
          question: scenario.question,
          expectedAnswers: scenario.expectedAnswers,
          scoringStrategy: scenario.scoringStrategy,
          trial,
        });
        work.push({ scenario, trial, resultId: result.id });
      }
    }

    // 6. Update total scenarios count
    await evalRunService.updateSummary(runId, {
      totalScenarios: scenarios.length,
      passedCount: 0,
      failedCount: 0,
      errorCount: 0,
      averageScore: null,
    });

    // 7. Read inter-scenario delay from environment
    const delayMs = parseInt(process.env.EVAL_DELAY_MS || '1000', 10);

    // 8. Execute every trial of every scenario sequentially; each trial is its own session
    for (let i = 0; i < work.length; i++) {
      const { scenario, trial, resultId } = work[i];

      // Check cancellation flag
      if (cancelledRuns.has(runId)) {
        await evalRunService.updateStatus(runId, 'cancelled', {
          completedAt: new Date(),
          durationMs: Date.now() - startedAt.getTime(),
        });
        logger.info(`Eval run ${runId} cancelled at result ${i + 1}/${work.length}`);
        break;
      }

      // Mark result as running
      await evalRunResultService.updateResult(resultId, { status: 'running' });

      const label = trials > 1 ? `${i + 1}/${work.length} (trial ${trial}/${trials})` : `${i + 1}/${work.length}`;
      await executeSingleScenario(runId, resultId, scenario, widget, label);

      // Inter-scenario delay (skip after last scenario)
      if (delayMs > 0 && i < work.length - 1 && !cancelledRuns.has(runId)) {
        await new Promise(resolve => setTimeout(resolve, delayMs));
      }
    }

    // 9. Finalize: compute summary stats per scenario (also for a cancelled run's partial summary)
    await finalizeRun(runId, startedAt, scenarios);
  } catch (error: any) {
    // Uncaught error in the execution loop
    logger.error(`Eval run ${runId} failed with uncaught error:`, error);
    try {
      await evalRunService.updateStatus(runId, 'failed', {
        errorMessage: error.message || 'Unknown error during execution',
        completedAt: new Date(),
        durationMs: Date.now() - startedAt.getTime(),
      });
    } catch (updateError: any) {
      logger.error(`Failed to update run ${runId} status after error:`, updateError);
    }
  } finally {
    // Always clean up concurrency state
    activeRunsByWidget.delete(widgetId);
    activeRunCount--;
    cancelledRuns.delete(runId);
  }
}

/**
 * Execute one trial of a scenario: create a session, send the question, score the answer.
 *
 * The query is retried once on failure, with a 2-second delay. Grading is not: a judge has already
 * retried inside its scorer, and a strategy that still cannot grade makes this row an error (EVAL_FIX_1
 * R2, R12a), with the strategies that did grade kept in strategy_results. The retrieved sources are
 * stored on every row (R5).
 */
async function executeSingleScenario(
  runId: string,
  resultId: string,
  scenario: UnifiedScenario,
  widget: Widget,
  label: string
): Promise<void> {
  const scenarioStart = Date.now();
  let queryResult: { answer: string; sources?: EvalSource[] } | null = null;
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < 2 && !queryResult; attempt++) {
    try {
      // Create a fresh chat session via widgetService
      const session = await widgetService.createSession({
        widget,
        channel: undefined,
        apiKeyId: 'eval-runner',
        sessionOrigin: 'api',
      });

      // Send the question
      queryResult = await widgetService.executeQuery({
        widget,
        channel: undefined,
        question: scenario.question,
        sessionId: session.id,
        streaming: false,
      });
    } catch (error: any) {
      lastError = error;
      if (attempt === 0) {
        logger.warn(`Eval run ${runId}: result ${label} query failed on first attempt, retrying in 2s:`, error.message);
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
    }
  }

  if (!queryResult) {
    logger.warn(`Eval run ${runId}: result ${label} query failed after retry:`, lastError?.message);
    await evalRunResultService.updateResult(resultId, {
      status: 'error',
      errorMessage: lastError?.message || 'Unknown scenario error',
      durationMs: Date.now() - scenarioStart,
    });
    return;
  }

  const actualResponse = queryResult.answer || '';
  const sources: EvalSource[] = Array.isArray(queryResult.sources) ? queryResult.sources : [];

  try {
    const scoringResult = await runScoring(
      {
        response: actualResponse,
        expectedAnswers: scenario.expectedAnswers,
        question: scenario.question,
        metadata: scenario.metadata || {},
        sources,
      },
      scenario.scoringStrategy,
      scenario.passThreshold
    );

    if (scoringResult.errored.length > 0) {
      const errorMessage = 'Could not grade: ' + scoringResult.errored
        .map(e => `${e.strategy} (${e.error})`)
        .join('; ');
      await evalRunResultService.updateResult(resultId, {
        actualResponse,
        sources,
        score: null,
        passed: null,
        strategyResults: scoringResult.strategies as unknown as Record<string, unknown>[],
        status: 'error',
        errorMessage,
        durationMs: Date.now() - scenarioStart,
      });
      logger.warn(`Eval run ${runId}: result ${label} errored: ${errorMessage}`);
      return;
    }

    // The mean of strategy scores, for the trend chart; the verdict is the AND (R2)
    const roundedScore = Math.round(scoringResult.compositeScore * 10000) / 10000;

    await evalRunResultService.updateResult(resultId, {
      actualResponse,
      sources,
      score: roundedScore,
      passed: scoringResult.passed,
      strategyResults: scoringResult.strategies as unknown as Record<string, unknown>[],
      status: 'completed',
      durationMs: Date.now() - scenarioStart,
    });

    logger.info(`Eval run ${runId}: result ${label} completed (mean score: ${roundedScore}, passed: ${scoringResult.passed})`);
  } catch (error: any) {
    // runScoring throws only on an invalid strategy list
    await evalRunResultService.updateResult(resultId, {
      actualResponse,
      sources,
      status: 'error',
      errorMessage: error?.message || 'Unknown scoring error',
      durationMs: Date.now() - scenarioStart,
    });
    logger.warn(`Eval run ${runId}: result ${label} could not be scored:`, error?.message);
  }
}

/**
 * Compute summary stats per scenario (EVAL_FIX_1 R6) and finalize the run.
 * Counts are scenarios, not rows; averageScore is the mean over scenarios of their trials' mean score.
 */
async function finalizeRun(runId: string, startedAt: Date, scenarios: UnifiedScenario[]): Promise<void> {
  const results = await evalRunResultService.getResultsByRunId(runId);
  const minPassRate = new Map(scenarios.map(s => [s.id, s.minPassRate]));
  const counts = summarizeScenarios(results, id => minPassRate.get(id) ?? 1);

  const durationMs = Date.now() - startedAt.getTime();
  const completedAt = new Date();

  // Check current status -- don't overwrite 'cancelled'
  const run = await evalRunService.getRunById(runId);
  const finalStatus = run?.status === 'cancelled' ? 'cancelled' : 'completed';

  await evalRunService.updateSummary(runId, {
    totalScenarios: counts.totalScenarios,
    passedCount: counts.passedCount,
    failedCount: counts.failedCount,
    errorCount: counts.errorCount,
    averageScore: counts.averageScore,
  });

  if (finalStatus !== 'cancelled') {
    await evalRunService.updateStatus(runId, finalStatus, {
      completedAt,
      durationMs,
    });
  }

  logger.info(`Eval run ${runId} ${finalStatus}: ${counts.passedCount} passed, ${counts.failedCount} failed, ${counts.errorCount} errors, mean score: ${counts.averageScore}`);
}

// ---------------------------------------------------------------------------
// Startup recovery and retention purge
// ---------------------------------------------------------------------------

/**
 * Recover runs stuck in 'running' or 'pending' state after service restart.
 * Logs each recovered run at WARN level and always logs recovery status at INFO level.
 */
async function recoverStuckRuns(): Promise<void> {
  const recoveredRuns = await evalRunService.recoverStuckRuns();

  if (recoveredRuns.length === 0) {
    logger.info('Crash recovery: 0 runs to recover');
    return;
  }

  for (const run of recoveredRuns) {
    logger.warn(
      `Crash recovery: recovered run ${run.runId} (was '${run.previousStatus}'). ${run.completedCount} of ${run.totalScenarios} scenarios completed, ${run.skippedCount} skipped.`
    );
  }

  logger.info(`Crash recovery complete: ${recoveredRuns.length} runs recovered`);
}

/**
 * Purge old completed/failed/cancelled runs past retention period.
 */
async function purgeOldRuns(): Promise<void> {
  const retentionDays = parseInt(process.env.EVAL_RETENTION_DAYS || '90', 10);
  const count = await evalRunService.purgeOldRuns(retentionDays);
  if (count > 0) {
    logger.info(`Purged ${count} old eval run(s) (retention: ${retentionDays} days)`);
  }
}

export const evalRunnerService = {
  canStartRun,
  checkChatServiceHealth,
  cancelRun,
  executeRun,
  recoverStuckRuns,
  purgeOldRuns,
};
