import { logger } from '../../config/logger';
import { config } from '../../config/environment';
import { evalRunService } from './evalRunService';
import { evalRunResultService } from './evalRunResultService';
import { evalScenarioService } from './evalScenarioService';
import { runScoring } from './scoring/scoringPipeline';
import { widgetService } from '../widget/widgetService';
import Widget from '../../db/models/Widget';
import { UnifiedScenario } from '../../types/eval';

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

    // 5. Pre-create all result records (status='pending') for progress tracking
    const resultIds: string[] = [];
    for (const scenario of scenarios) {
      const result = await evalRunResultService.createResult({
        runId,
        scenarioId: scenario.id,
        suiteId: scenario.suiteId || null,
        question: scenario.question,
        expectedAnswers: scenario.expectedAnswers,
        scoringStrategy: scenario.scoringStrategy,
      });
      resultIds.push(result.id);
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

    // 8. Execute scenarios sequentially
    for (let i = 0; i < scenarios.length; i++) {
      const scenario = scenarios[i];
      const resultId = resultIds[i];

      // Check cancellation flag
      if (cancelledRuns.has(runId)) {
        await evalRunService.updateStatus(runId, 'cancelled', {
          completedAt: new Date(),
          durationMs: Date.now() - startedAt.getTime(),
        });
        logger.info(`Eval run ${runId} cancelled at scenario ${i + 1}/${scenarios.length}`);
        break;
      }

      // Mark result as running
      await evalRunResultService.updateResult(resultId, { status: 'running' });

      // Execute single scenario with retry
      await executeSingleScenario(runId, resultId, scenario, widget, i + 1, scenarios.length);

      // Inter-scenario delay (skip after last scenario)
      if (delayMs > 0 && i < scenarios.length - 1 && !cancelledRuns.has(runId)) {
        await new Promise(resolve => setTimeout(resolve, delayMs));
      }
    }

    // 9. Finalize: compute summary stats from actual results
    if (!cancelledRuns.has(runId)) {
      await finalizeRun(runId, startedAt);
    } else {
      // Even for cancelled runs, compute partial summary
      await finalizeRun(runId, startedAt);
    }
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
 * Execute a single scenario: create session, send question, score response.
 * Retries once on failure with a 2-second delay.
 */
async function executeSingleScenario(
  runId: string,
  resultId: string,
  scenario: UnifiedScenario,
  widget: Widget,
  index: number,
  total: number
): Promise<void> {
  const scenarioStart = Date.now();
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      // Create a fresh chat session via widgetService
      const session = await widgetService.createSession({
        widget,
        channel: undefined,
        apiKeyId: 'eval-runner',
        sessionOrigin: 'api',
      });

      // Send the question
      const queryResult = await widgetService.executeQuery({
        widget,
        channel: undefined,
        question: scenario.question,
        sessionId: session.id,
        streaming: false,
      });

      // Extract the response text
      const actualResponse = queryResult.answer || '';

      // Score the response
      const scoringResult = await runScoring(
        {
          response: actualResponse,
          expectedAnswers: scenario.expectedAnswers,
          question: scenario.question,
          metadata: scenario.metadata || {},
        },
        scenario.scoringStrategy,
        scenario.passThreshold
      );

      // Round score to 4 decimal places
      const roundedScore = Math.round(scoringResult.compositeScore * 10000) / 10000;

      // Update the result record
      await evalRunResultService.updateResult(resultId, {
        actualResponse,
        score: roundedScore,
        passed: scoringResult.passed,
        strategyResults: scoringResult.strategies as Record<string, any>[],
        status: 'completed',
        durationMs: Date.now() - scenarioStart,
      });

      logger.info(`Eval run ${runId}: scenario ${index}/${total} completed (score: ${roundedScore}, passed: ${scoringResult.passed})`);
      return; // Success, no retry needed

    } catch (error: any) {
      lastError = error;
      if (attempt === 0) {
        logger.warn(`Eval run ${runId}: scenario ${index}/${total} failed on first attempt, retrying in 2s:`, error.message);
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
    }
  }

  // Both attempts failed
  const durationMs = Date.now() - scenarioStart;
  logger.warn(`Eval run ${runId}: scenario ${index}/${total} failed after retry:`, lastError?.message);
  await evalRunResultService.updateResult(resultId, {
    status: 'error',
    errorMessage: lastError?.message || 'Unknown scenario error',
    durationMs,
  });
}

/**
 * Compute summary stats from results and finalize the run.
 */
async function finalizeRun(runId: string, startedAt: Date): Promise<void> {
  const results = await evalRunResultService.getResultsByRunId(runId);

  let passedCount = 0;
  let failedCount = 0;
  let errorCount = 0;
  let scoreSum = 0;
  let scoredCount = 0;

  for (const result of results) {
    if (result.status === 'completed' && result.passed === true) {
      passedCount++;
    } else if (result.status === 'completed' && result.passed === false) {
      failedCount++;
    } else if (result.status === 'error') {
      errorCount++;
    }
    // Count scored results for average
    if (result.status === 'completed' && result.score !== null) {
      scoreSum += Number(result.score);
      scoredCount++;
    }
  }

  const averageScore = scoredCount > 0
    ? Math.round((scoreSum / scoredCount) * 10000) / 10000
    : null;

  const durationMs = Date.now() - startedAt.getTime();
  const completedAt = new Date();

  // Check current status -- don't overwrite 'cancelled'
  const run = await evalRunService.getRunById(runId);
  const finalStatus = run?.status === 'cancelled' ? 'cancelled' : 'completed';

  await evalRunService.updateSummary(runId, {
    totalScenarios: results.length,
    passedCount,
    failedCount,
    errorCount,
    averageScore,
  });

  if (finalStatus !== 'cancelled') {
    await evalRunService.updateStatus(runId, finalStatus, {
      completedAt,
      durationMs,
    });
  }

  logger.info(`Eval run ${runId} ${finalStatus}: ${passedCount} passed, ${failedCount} failed, ${errorCount} errors, avg score: ${averageScore}`);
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
