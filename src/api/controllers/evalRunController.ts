import { Request, Response, NextFunction } from 'express';
import { QdrantClient } from '@qdrant/js-client-rest';
import { logger } from '../../config/logger';
import { evalRunnerService } from '../../services/eval/evalRunnerService';
import { evalRunService } from '../../services/eval/evalRunService';
import { evalRunResultService } from '../../services/eval/evalRunResultService';
import { summarizeScenarios } from '../../services/eval/scenarioOutcomes';
import { authenticateAndVerifyOwnership } from './evalController';
import { collectionNameForWidget } from '../../services/context/knowledgeContextResolver';
import Widget from '../../db/models/Widget';

// ---------------------------------------------------------------------------
// Run Controllers
// ---------------------------------------------------------------------------

/**
 * POST /:widgetId/eval/runs
 * Trigger a new eval run for the specified suites.
 * Returns 202 Accepted immediately; execution runs in background.
 */
export const triggerRun = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId } = req.params;
    const auth = await authenticateAndVerifyOwnership(req, res, widgetId);
    if (!auth) return;

    // trials defaults to 1 in triggerRunSchema (EVAL_FIX_1 R6).
    const { suiteIds, trials } = req.body;

    // Check concurrency limits
    const canStart = evalRunnerService.canStartRun(widgetId);
    if (!canStart.allowed) {
      res.status(429).json({
        status: 'error',
        message: canStart.reason,
        retryAfter: 60,
      });
      return;
    }

    // Pre-flight: verify chat-copilot is reachable
    const healthCheck = await evalRunnerService.checkChatServiceHealth();
    if (!healthCheck.healthy) {
      logger.error('Pre-flight health check failed: chat-copilot service is unreachable');
      res.status(503).json({
        status: 'error',
        code: 'SERVICE_UNAVAILABLE',
        message: 'The evaluation service is currently unavailable. Please try again later.',
      });
      return;
    }

    // Create the run record
    const run = await evalRunService.createRun({
      widgetId,
      userId: auth.userId,
      suiteIds,
      trials: trials ?? 1,
    });

    // Return 202 immediately
    res.status(202).json({
      status: 'success',
      data: { run: { id: run.id, status: run.status } },
    });

    // Fire and forget: execute in background
    setImmediate(() => {
      evalRunnerService.executeRun(run.id, auth.userId, widgetId).catch(err => {
        logger.error(`Eval run ${run.id} failed:`, err);
      });
    });
  } catch (error: any) {
    logger.error('Error triggering eval run:', error);
    next(error);
  }
};

/**
 * GET /:widgetId/eval/runs/:runId
 * Get the status and progress of a specific eval run.
 */
export const getRunStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId, runId } = req.params;
    const auth = await authenticateAndVerifyOwnership(req, res, widgetId);
    if (!auth) return;

    const run = await evalRunService.getRunById(runId);
    if (!run || run.widgetId !== widgetId) {
      res.status(404).json({ status: 'error', message: 'Run not found' });
      return;
    }

    const completedResults = await evalRunResultService.countCompletedByRunId(run.id);

    res.status(200).json({
      status: 'success',
      data: {
        run: {
          id: run.id,
          widgetId: run.widgetId,
          status: run.status,
          suiteIds: run.suiteIds,
          trials: run.trials ?? 1,
          totalScenarios: run.totalScenarios,
          passedCount: run.passedCount,
          failedCount: run.failedCount,
          errorCount: run.errorCount,
          averageScore: run.averageScore !== null ? Number(run.averageScore) : null,
          startedAt: run.startedAt,
          completedAt: run.completedAt,
          durationMs: run.durationMs,
          createdAt: run.createdAt,
        },
        completedResults,
        // Rows to run: scenarios x trials (EVAL_FIX_1 R6). completedResults counts rows.
        totalResults: run.totalScenarios * (run.trials ?? 1),
      },
    });
  } catch (error: any) {
    logger.error('Error fetching eval run status:', error);
    next(error);
  }
};

/**
 * POST /:widgetId/eval/runs/:runId/cancel
 * Request cancellation of an in-progress eval run.
 */
export const cancelRun = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId, runId } = req.params;
    const auth = await authenticateAndVerifyOwnership(req, res, widgetId);
    if (!auth) return;

    const run = await evalRunService.getRunById(runId);
    if (!run || run.widgetId !== widgetId) {
      res.status(404).json({ status: 'error', message: 'Run not found' });
      return;
    }

    if (run.status !== 'pending' && run.status !== 'running') {
      res.status(400).json({
        status: 'error',
        message: 'Run is not in a cancellable state',
      });
      return;
    }

    evalRunnerService.cancelRun(run.id);

    res.status(200).json({
      status: 'success',
      message: 'Cancellation requested',
    });
  } catch (error: any) {
    logger.error('Error cancelling eval run:', error);
    next(error);
  }
};

/**
 * GET /:widgetId/eval/runs
 * List eval runs for a widget with optional limit.
 */
export const listRuns = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId } = req.params;
    const auth = await authenticateAndVerifyOwnership(req, res, widgetId);
    if (!auth) return;

    const limit = parseInt(req.query.limit as string) || 20;
    const runs = await evalRunService.listRunsByWidget(widgetId, Math.min(limit, 100));

    // Normalize averageScore from PostgreSQL NUMERIC string to JS number
    const normalizedRuns = runs.map((run: any) => ({
      id: run.id,
      widgetId: run.widgetId,
      status: run.status,
      totalScenarios: run.totalScenarios,
      passedCount: run.passedCount,
      failedCount: run.failedCount,
      errorCount: run.errorCount,
      averageScore: run.averageScore !== null ? Number(run.averageScore) : null,
      trials: run.trials ?? 1,
      durationMs: run.durationMs,
      startedAt: run.startedAt,
      completedAt: run.completedAt,
      createdAt: run.createdAt,
    }));

    res.status(200).json({
      status: 'success',
      data: { runs: normalizedRuns },
    });
  } catch (error: any) {
    logger.error('Error listing eval runs:', error);
    next(error);
  }
};

/**
 * GET /:widgetId/eval/runs/:runId/results
 * Get per-scenario results for a specific eval run.
 */
export const getRunResults = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId, runId } = req.params;
    const auth = await authenticateAndVerifyOwnership(req, res, widgetId);
    if (!auth) return;

    const run = await evalRunService.getRunById(runId);
    if (!run || run.widgetId !== widgetId) {
      res.status(404).json({ status: 'error', message: 'Run not found' });
      return;
    }

    const results = await evalRunResultService.getResultsByRunId(run.id);

    // Per-scenario outcome across trials, by the same rule as the run's counts (EVAL_FIX_1 R6)
    // Lazy: a static model import breaks the suites that mock config/db.
    const { evalSuiteService } = await import('../../services/eval/evalSuiteService');
    const minPassRates = await evalSuiteService.getMinPassRates(results.map(r => r.suiteId));
    const suiteOf = new Map(results.map(r => [r.scenarioId, r.suiteId]));
    const { scenarios } = summarizeScenarios(results, id => minPassRates.get(suiteOf.get(id) || '') ?? 1);

    res.status(200).json({
      status: 'success',
      data: { results, scenarios },
    });
  } catch (error: any) {
    logger.error('Error fetching eval run results:', error);
    next(error);
  }
};

// ---------------------------------------------------------------------------
// Collection Info Controller
// ---------------------------------------------------------------------------

/**
 * GET /:widgetId/eval/collection-info
 * Get Qdrant collection metadata (document count, last modified) for a widget.
 */
export const getCollectionInfo = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId } = req.params;
    const auth = await authenticateAndVerifyOwnership(req, res, widgetId);
    if (!auth) return;

    const widget = await Widget.findByPk(widgetId);
    if (!widget) {
      res.status(404).json({ status: 'error', message: 'Widget not found' });
      return;
    }

    // KC-10: a null stored name used to short-circuit to a HARDCODED ZERO — a false "0 documents"
    // on a widget that actually had content, because the stored column is a CACHE, not a
    // precondition. Fall back to the resolver, which always knows where the points live. This site
    // is READ-ONLY (Qdrant getCollection), so the fallback carries no destructive risk.
    //
    // `Widget.findByPk(widgetId)` above has NO attribute projection, so `channelId` and `slug`
    // reach the resolver — without them it reads a null channelId, misclassifies a channel-bound
    // widget as standalone, and reports the count of the wrong (stale, empty) collection: F-02.
    let collectionName: string;
    try {
      collectionName = await collectionNameForWidget(widget, 'default');
    } catch (resolveError: any) {
      // A resolver throw (e.g. a channel-bound widget whose channel row is gone) must NEVER 500 a
      // dashboard render. Degrade to the same empty answer the old skip produced.
      logger.warn(`Failed to resolve collection for widget ${widgetId}:`, resolveError?.message);
      res.status(200).json({
        status: 'success',
        data: { documentCount: 0, lastModified: null },
      });
      return;
    }

    if (!widget.qdrantCollectionName) {
      logger.info('[knowledge-context] eval collection resolved (no stored name)', {
        widgetId,
        target: collectionName,
      });
    }

    let documentCount = 0;
    try {
      const qdrantUrl = process.env.QDRANT_URL || 'http://localhost:6333';
      const url = new URL(qdrantUrl);
      const client = new QdrantClient({
        host: url.hostname,
        port: parseInt(url.port || '6333', 10),
      });
      const info = await client.getCollection(collectionName);
      documentCount = info.points_count || 0;
    } catch (qdrantError: any) {
      // A genuinely missing collection in Qdrant stays a 0, not a 500 — unchanged behavior.
      logger.warn(`Failed to fetch Qdrant collection info for ${collectionName}:`, qdrantError.message);
    }

    res.status(200).json({
      status: 'success',
      data: {
        documentCount,
        lastModified: widget.qdrantCollectionLastUpdated || null,
      },
    });
  } catch (error: any) {
    logger.error('Error fetching collection info:', error);
    next(error);
  }
};
