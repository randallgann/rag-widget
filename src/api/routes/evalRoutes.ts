import { Router } from 'express';
import { validateAuth0Token, requireAuth } from '../middlewares/auth';
import { validate, createScenarioSchema, updateScenarioSchema, createSuiteSchema, updateSuiteSchema, triggerRunSchema } from '../middlewares/validate';
import * as evalController from '../controllers/evalController';
import * as evalRunController from '../controllers/evalRunController';

const router = Router();

// ---------------------------------------------------------------------------
// Suite Routes
// ---------------------------------------------------------------------------

/**
 * @route   GET /api/widgets/:widgetId/eval/suites
 * @desc    Get all eval suites for a widget
 * @access  Private
 */
router.get('/:widgetId/eval/suites', validateAuth0Token, requireAuth, evalController.getSuites);

/**
 * @route   POST /api/widgets/:widgetId/eval/suites
 * @desc    Create a new eval suite
 * @access  Private
 */
router.post('/:widgetId/eval/suites', validateAuth0Token, requireAuth, validate(createSuiteSchema), evalController.createSuite);

/**
 * @route   PUT /api/widgets/:widgetId/eval/suites/:suiteId
 * @desc    Update an eval suite
 * @access  Private
 */
router.put('/:widgetId/eval/suites/:suiteId', validateAuth0Token, requireAuth, validate(updateSuiteSchema), evalController.updateSuite);

/**
 * @route   DELETE /api/widgets/:widgetId/eval/suites/:suiteId
 * @desc    Delete an eval suite
 * @access  Private
 */
router.delete('/:widgetId/eval/suites/:suiteId', validateAuth0Token, requireAuth, evalController.deleteSuite);

// ---------------------------------------------------------------------------
// Scenario Routes
// IMPORTANT: /fork route MUST come before /:scenarioId to avoid "fork" being
// matched as a scenarioId parameter.
// ---------------------------------------------------------------------------

/**
 * @route   GET /api/widgets/:widgetId/eval/scenarios
 * @desc    Get all eval scenarios for a widget (merged DB + file-based)
 * @access  Private
 */
router.get('/:widgetId/eval/scenarios', validateAuth0Token, requireAuth, evalController.getScenarios);

/**
 * @route   POST /api/widgets/:widgetId/eval/scenarios
 * @desc    Create a new eval scenario
 * @access  Private
 */
router.post('/:widgetId/eval/scenarios', validateAuth0Token, requireAuth, validate(createScenarioSchema), evalController.createScenario);

/**
 * @route   POST /api/widgets/:widgetId/eval/scenarios/fork
 * @desc    Fork a file-based scenario into the DB as an editable copy
 * @access  Private
 */
router.post('/:widgetId/eval/scenarios/fork', validateAuth0Token, requireAuth, evalController.forkScenario);

/**
 * @route   GET /api/widgets/:widgetId/eval/scenarios/:scenarioId
 * @desc    Get a single eval scenario by ID
 * @access  Private
 */
router.get('/:widgetId/eval/scenarios/:scenarioId', validateAuth0Token, requireAuth, evalController.getScenario);

/**
 * @route   PUT /api/widgets/:widgetId/eval/scenarios/:scenarioId
 * @desc    Update an eval scenario
 * @access  Private
 */
router.put('/:widgetId/eval/scenarios/:scenarioId', validateAuth0Token, requireAuth, validate(updateScenarioSchema), evalController.updateScenario);

/**
 * @route   DELETE /api/widgets/:widgetId/eval/scenarios/:scenarioId
 * @desc    Delete an eval scenario
 * @access  Private
 */
router.delete('/:widgetId/eval/scenarios/:scenarioId', validateAuth0Token, requireAuth, evalController.deleteScenario);

// ---------------------------------------------------------------------------
// Collection Info Routes
// ---------------------------------------------------------------------------

/**
 * @route   GET /api/widgets/:widgetId/eval/collection-info
 * @desc    Get Qdrant collection metadata (document count, last modified)
 * @access  Private
 */
router.get('/:widgetId/eval/collection-info', validateAuth0Token, requireAuth, evalRunController.getCollectionInfo);

// ---------------------------------------------------------------------------
// Run Routes
// ---------------------------------------------------------------------------

/**
 * @route   POST /api/widgets/:widgetId/eval/runs
 * @desc    Trigger a new eval run for selected suites
 * @access  Private
 */
router.post('/:widgetId/eval/runs', validateAuth0Token, requireAuth, validate(triggerRunSchema), evalRunController.triggerRun);

/**
 * @route   GET /api/widgets/:widgetId/eval/runs
 * @desc    List eval runs for a widget
 * @access  Private
 */
router.get('/:widgetId/eval/runs', validateAuth0Token, requireAuth, evalRunController.listRuns);

/**
 * @route   GET /api/widgets/:widgetId/eval/runs/:runId
 * @desc    Get eval run status and progress
 * @access  Private
 */
router.get('/:widgetId/eval/runs/:runId', validateAuth0Token, requireAuth, evalRunController.getRunStatus);

/**
 * @route   POST /api/widgets/:widgetId/eval/runs/:runId/cancel
 * @desc    Cancel an in-progress eval run
 * @access  Private
 */
router.post('/:widgetId/eval/runs/:runId/cancel', validateAuth0Token, requireAuth, evalRunController.cancelRun);

/**
 * @route   GET /api/widgets/:widgetId/eval/runs/:runId/results
 * @desc    Get per-scenario results for an eval run
 * @access  Private
 */
router.get('/:widgetId/eval/runs/:runId/results', validateAuth0Token, requireAuth, evalRunController.getRunResults);

export default router;
