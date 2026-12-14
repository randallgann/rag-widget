import { Request, Response, NextFunction } from 'express';
import { logger } from '../../config/logger';
import { userService } from '../../services/userService';
import Widget from '../../db/models/Widget';
import Channel from '../../db/models/Channel';
import EvalSuite from '../../db/models/EvalSuite';
import EvalScenario from '../../db/models/EvalScenario';
import { evalScenarioService } from '../../services/eval/evalScenarioService';
import { evalSuiteService } from '../../services/eval/evalSuiteService';

// ---------------------------------------------------------------------------
// Helper: Authenticate user and verify widget ownership
// ---------------------------------------------------------------------------

/**
 * Authenticate user from request and verify they own the specified widget.
 * Returns the internal user ID and widget, or sends an error response and returns null.
 */
export async function authenticateAndVerifyOwnership(
  req: Request,
  res: Response,
  widgetId: string
): Promise<{ userId: string; widget: any } | null> {
  if (!req.user || !req.user.userId) {
    res.status(401).json({ status: 'error', message: 'Unauthorized' });
    return null;
  }

  const user = await userService.getUserByAuth0Id(req.user.userId);
  if (!user) {
    res.status(401).json({ status: 'error', message: 'User not found' });
    return null;
  }

  const widget = await Widget.findByPk(widgetId, {
    include: [{
      model: Channel,
      as: 'channel',
      attributes: ['userId'],
    }],
  });

  if (!widget) {
    res.status(404).json({ status: 'error', message: 'Widget not found' });
    return null;
  }

  // Verify ownership (handle both widget-centric and legacy channel-based ownership)
  const channel = (widget as any).channel;
  const isOwner = widget.userId === user.id || (channel && channel.userId === user.id);
  if (!isOwner) {
    // Return 404 to avoid leaking existence (SECR-03)
    res.status(404).json({ status: 'error', message: 'Widget not found' });
    return null;
  }

  return { userId: user.id, widget };
}

// ---------------------------------------------------------------------------
// Scenario Controllers
// ---------------------------------------------------------------------------

/**
 * GET /:widgetId/eval/scenarios
 * Get all scenarios for a widget (merged DB + file-based).
 */
export const getScenarios = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId } = req.params;
    const auth = await authenticateAndVerifyOwnership(req, res, widgetId);
    if (!auth) return;

    const scenarios = await evalScenarioService.getAllForWidget(widgetId);

    res.status(200).json({
      status: 'success',
      data: { scenarios },
    });
  } catch (error: any) {
    logger.error('Error fetching eval scenarios:', error);
    next(error);
  }
};

/**
 * GET /:widgetId/eval/scenarios/:scenarioId
 * Get a single scenario by ID.
 */
export const getScenario = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId, scenarioId } = req.params;
    const auth = await authenticateAndVerifyOwnership(req, res, widgetId);
    if (!auth) return;

    const scenario = await evalScenarioService.getScenarioById(scenarioId);
    if (!scenario) {
      res.status(404).json({ status: 'error', message: 'Scenario not found' });
      return;
    }

    // Verify scenario belongs to this widget via its suite
    const suite = (scenario as any).suite;
    if (!suite || suite.widgetId !== widgetId) {
      res.status(404).json({ status: 'error', message: 'Scenario not found' });
      return;
    }

    res.status(200).json({
      status: 'success',
      data: { scenario },
    });
  } catch (error: any) {
    logger.error('Error fetching eval scenario:', error);
    next(error);
  }
};

/**
 * POST /:widgetId/eval/scenarios
 * Create a new eval scenario.
 */
export const createScenario = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId } = req.params;
    const auth = await authenticateAndVerifyOwnership(req, res, widgetId);
    if (!auth) return;

    const { suiteId, question, expectedAnswers, scoringStrategy, passThreshold, metadata } = req.body;

    const scenario = await evalScenarioService.createScenario({
      widgetId,
      suiteId,
      question,
      expectedAnswers,
      scoringStrategy,
      passThreshold,
      metadata,
    });

    res.status(201).json({
      status: 'success',
      data: { scenario },
    });
  } catch (error: any) {
    logger.error('Error creating eval scenario:', error);
    next(error);
  }
};

/**
 * PUT /:widgetId/eval/scenarios/:scenarioId
 * Update an existing eval scenario.
 */
export const updateScenario = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId, scenarioId } = req.params;
    const auth = await authenticateAndVerifyOwnership(req, res, widgetId);
    if (!auth) return;

    // Verify scenario belongs to this widget
    const existing = await EvalScenario.findByPk(scenarioId, {
      include: [{ model: EvalSuite, as: 'suite' }],
    });
    if (!existing) {
      res.status(404).json({ status: 'error', message: 'Scenario not found' });
      return;
    }
    const suite = (existing as any).suite;
    if (!suite || suite.widgetId !== widgetId) {
      res.status(404).json({ status: 'error', message: 'Scenario not found' });
      return;
    }

    const { question, expectedAnswers, scoringStrategy, passThreshold, metadata } = req.body;

    const updated = await evalScenarioService.updateScenario(scenarioId, {
      question,
      expectedAnswers,
      scoringStrategy,
      passThreshold,
      metadata,
    });

    res.status(200).json({
      status: 'success',
      data: { scenario: updated },
    });
  } catch (error: any) {
    logger.error('Error updating eval scenario:', error);
    next(error);
  }
};

/**
 * DELETE /:widgetId/eval/scenarios/:scenarioId
 * Delete an eval scenario.
 */
export const deleteScenario = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId, scenarioId } = req.params;
    const auth = await authenticateAndVerifyOwnership(req, res, widgetId);
    if (!auth) return;

    // Verify scenario belongs to this widget
    const existing = await EvalScenario.findByPk(scenarioId, {
      include: [{ model: EvalSuite, as: 'suite' }],
    });
    if (!existing) {
      res.status(404).json({ status: 'error', message: 'Scenario not found' });
      return;
    }
    const suite = (existing as any).suite;
    if (!suite || suite.widgetId !== widgetId) {
      res.status(404).json({ status: 'error', message: 'Scenario not found' });
      return;
    }

    await evalScenarioService.deleteScenario(scenarioId);

    res.status(204).send();
  } catch (error: any) {
    logger.error('Error deleting eval scenario:', error);
    next(error);
  }
};

/**
 * POST /:widgetId/eval/scenarios/fork
 * Fork a file-based scenario into the DB as an editable copy.
 */
export const forkScenario = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId } = req.params;
    const auth = await authenticateAndVerifyOwnership(req, res, widgetId);
    if (!auth) return;

    const { question, expectedAnswers, scoringStrategy, passThreshold, sourceFile, suiteId } = req.body;

    if (!question || !expectedAnswers || !scoringStrategy || !sourceFile) {
      res.status(400).json({
        status: 'error',
        message: 'question, expectedAnswers, scoringStrategy, and sourceFile are required',
      });
      return;
    }

    const scenario = await evalScenarioService.forkFileScenario({
      widgetId,
      question,
      expectedAnswers,
      scoringStrategy,
      passThreshold,
      sourceFile,
      suiteId,
    });

    res.status(201).json({
      status: 'success',
      data: { scenario },
    });
  } catch (error: any) {
    logger.error('Error forking eval scenario:', error);
    next(error);
  }
};

// ---------------------------------------------------------------------------
// Suite Controllers
// ---------------------------------------------------------------------------

/**
 * GET /:widgetId/eval/suites
 * Get all suites for a widget.
 */
export const getSuites = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId } = req.params;
    const auth = await authenticateAndVerifyOwnership(req, res, widgetId);
    if (!auth) return;

    const suites = await evalSuiteService.getSuitesForWidget(widgetId);

    res.status(200).json({
      status: 'success',
      data: { suites },
    });
  } catch (error: any) {
    logger.error('Error fetching eval suites:', error);
    next(error);
  }
};

/**
 * POST /:widgetId/eval/suites
 * Create a new eval suite.
 */
export const createSuite = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId } = req.params;
    const auth = await authenticateAndVerifyOwnership(req, res, widgetId);
    if (!auth) return;

    const { name, description, judgePrompt, minPassRate } = req.body;

    const suite = await evalSuiteService.createSuite(widgetId, name, description, judgePrompt, minPassRate);

    res.status(201).json({
      status: 'success',
      data: { suite },
    });
  } catch (error: any) {
    logger.error('Error creating eval suite:', error);
    next(error);
  }
};

/**
 * PUT /:widgetId/eval/suites/:suiteId
 * Update an existing eval suite.
 */
export const updateSuite = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId, suiteId } = req.params;
    const auth = await authenticateAndVerifyOwnership(req, res, widgetId);
    if (!auth) return;

    // Verify suite belongs to this widget
    const existing = await EvalSuite.findByPk(suiteId);
    if (!existing || existing.widgetId !== widgetId) {
      res.status(404).json({ status: 'error', message: 'Suite not found' });
      return;
    }

    const { name, description, judgePrompt, minPassRate } = req.body;

    const updated = await evalSuiteService.updateSuite(suiteId, { name, description, judgePrompt, minPassRate });

    res.status(200).json({
      status: 'success',
      data: { suite: updated },
    });
  } catch (error: any) {
    logger.error('Error updating eval suite:', error);
    next(error);
  }
};

/**
 * DELETE /:widgetId/eval/suites/:suiteId
 * Delete an eval suite.
 */
export const deleteSuite = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId, suiteId } = req.params;
    const auth = await authenticateAndVerifyOwnership(req, res, widgetId);
    if (!auth) return;

    // Verify suite belongs to this widget
    const existing = await EvalSuite.findByPk(suiteId);
    if (!existing || existing.widgetId !== widgetId) {
      res.status(404).json({ status: 'error', message: 'Suite not found' });
      return;
    }

    await evalSuiteService.deleteSuite(suiteId);

    res.status(204).send();
  } catch (error: any) {
    logger.error('Error deleting eval suite:', error);
    next(error);
  }
};
