import fs from 'fs';
import path from 'path';
import EvalScenario from '../../db/models/EvalScenario';
import EvalSuite from '../../db/models/EvalSuite';
import { ScoringStrategy, FileScenario, UnifiedScenario } from '../../types/eval';
import { fileSchema } from '../../api/middlewares/validate';
import { evalSuiteService } from './evalSuiteService';
import { logger } from '../../config/logger';

const EVAL_SCENARIOS_DIR = path.join(__dirname, '../../../eval-scenarios');

/**
 * Service for managing eval scenarios.
 * Handles CRUD, file-based loading, merge logic, and fork operations.
 */
class EvalScenarioService {
  /**
   * Get all scenarios for a widget, merging DB-stored and file-based scenarios.
   * Each scenario is tagged with its source ('database' or 'file').
   */
  async getAllForWidget(widgetId: string): Promise<UnifiedScenario[]> {
    // Fetch DB scenarios with suite info
    const dbScenarios = await EvalScenario.findAll({
      include: [{
        model: EvalSuite,
        as: 'suite',
        where: { widgetId },
      }],
    });

    // Map DB scenarios to UnifiedScenario shape
    const dbUnified: UnifiedScenario[] = dbScenarios.map(scenario => {
      const suite = (scenario as any).suite;
      return {
        id: scenario.id,
        suiteId: scenario.suiteId,
        suiteName: suite ? suite.name : 'Unknown',
        question: scenario.question,
        expectedAnswers: scenario.expectedAnswers,
        scoringStrategy: scenario.scoringStrategy,
        passThreshold: Number(scenario.passThreshold),
        // NUMERIC(3,2) arrives as a string; a missing suite counts as every trial must pass (EVAL_FIX_1 R6).
        minPassRate: suite && suite.minPassRate !== undefined && suite.minPassRate !== null ? Number(suite.minPassRate) : 1,
        metadata: {
          ...(scenario.metadata || {}),
          ...(suite?.judgePrompt ? { judgePrompt: suite.judgePrompt } : {}),
        },
        source: 'database' as const,
        createdAt: scenario.createdAt,
        updatedAt: scenario.updatedAt,
      };
    });

    // Load file-based scenarios
    const fileScenarios = this.loadFileScenarios(widgetId);

    // Map file scenarios to UnifiedScenario shape (normalize scoringStrategy to array)
    const fileUnified: UnifiedScenario[] = fileScenarios.map((scenario, index) => ({
      id: `file-${scenario.sourceFile}-${index}`,
      suiteId: '',
      suiteName: scenario.suite || 'File-based',
      question: scenario.question,
      expectedAnswers: scenario.expectedAnswers,
      scoringStrategy: Array.isArray(scenario.scoringStrategy) ? scenario.scoringStrategy : [scenario.scoringStrategy],
      passThreshold: scenario.passThreshold ?? 0.70,
      // File scenarios have no suite row: every trial must pass (EVAL_FIX_1 R6).
      minPassRate: 1,
      metadata: {},
      source: 'file' as const,
      sourceFile: scenario.sourceFile,
      createdAt: new Date(),
      updatedAt: new Date(),
    }));

    return [...dbUnified, ...fileUnified];
  }

  /**
   * Get a single DB scenario by ID.
   */
  async getScenarioById(scenarioId: string): Promise<EvalScenario | null> {
    return EvalScenario.findByPk(scenarioId, {
      include: [{
        model: EvalSuite,
        as: 'suite',
      }],
    });
  }

  /**
   * Create a new DB scenario.
   * If no suiteId is provided, uses the Default suite (auto-created if needed).
   */
  async createScenario(data: {
    widgetId: string;
    suiteId?: string;
    question: string;
    expectedAnswers: string[];
    scoringStrategy: ScoringStrategy[];
    passThreshold?: number;
    metadata?: Record<string, any>;
  }): Promise<EvalScenario> {
    let { suiteId } = data;

    // If no suiteId, ensure Default suite exists and use it
    if (!suiteId) {
      const defaultSuite = await evalSuiteService.ensureDefaultSuite(data.widgetId);
      suiteId = defaultSuite.id;
    } else {
      // Verify suiteId belongs to the correct widget
      const suite = await EvalSuite.findByPk(suiteId);
      if (!suite || suite.widgetId !== data.widgetId) {
        throw new Error('Suite not found or does not belong to this widget');
      }
    }

    const scenario = await EvalScenario.create({
      suiteId,
      question: data.question,
      expectedAnswers: data.expectedAnswers,
      scoringStrategy: data.scoringStrategy,
      passThreshold: data.passThreshold,
      metadata: data.metadata || {},
    });

    logger.info(`Created eval scenario ${scenario.id} in suite ${suiteId}`);
    return scenario;
  }

  /**
   * Update an existing DB scenario.
   */
  async updateScenario(scenarioId: string, data: Partial<{
    question: string;
    expectedAnswers: string[];
    scoringStrategy: ScoringStrategy[];
    passThreshold: number;
    metadata: Record<string, any>;
  }>): Promise<EvalScenario> {
    const scenario = await EvalScenario.findByPk(scenarioId);
    if (!scenario) {
      throw new Error('Scenario not found');
    }

    if (data.question !== undefined) scenario.question = data.question;
    if (data.expectedAnswers !== undefined) scenario.expectedAnswers = data.expectedAnswers;
    if (data.scoringStrategy !== undefined) scenario.scoringStrategy = data.scoringStrategy;
    if (data.passThreshold !== undefined) scenario.passThreshold = data.passThreshold;
    if (data.metadata !== undefined) scenario.metadata = data.metadata;
    await scenario.save();

    logger.info(`Updated eval scenario ${scenarioId}`);
    return scenario;
  }

  /**
   * Delete a DB scenario.
   */
  async deleteScenario(scenarioId: string): Promise<void> {
    const scenario = await EvalScenario.findByPk(scenarioId);
    if (!scenario) {
      throw new Error('Scenario not found');
    }

    await scenario.destroy();
    logger.info(`Deleted eval scenario ${scenarioId}`);
  }

  /**
   * Fork a file-based scenario into the DB as an editable copy.
   * Stores { forkedFrom: sourceFile } in the metadata field.
   */
  async forkFileScenario(data: {
    widgetId: string;
    question: string;
    expectedAnswers: string[];
    scoringStrategy: ScoringStrategy[];
    passThreshold?: number;
    sourceFile: string;
    suiteId?: string;
  }): Promise<EvalScenario> {
    let { suiteId } = data;

    // If no suiteId, ensure Default suite exists and use it
    if (!suiteId) {
      const defaultSuite = await evalSuiteService.ensureDefaultSuite(data.widgetId);
      suiteId = defaultSuite.id;
    } else {
      // Verify suiteId belongs to the correct widget
      const suite = await EvalSuite.findByPk(suiteId);
      if (!suite || suite.widgetId !== data.widgetId) {
        throw new Error('Suite not found or does not belong to this widget');
      }
    }

    const scenario = await EvalScenario.create({
      suiteId,
      question: data.question,
      expectedAnswers: data.expectedAnswers,
      scoringStrategy: data.scoringStrategy,
      passThreshold: data.passThreshold,
      metadata: { forkedFrom: data.sourceFile },
    });

    logger.info(`Forked file scenario from "${data.sourceFile}" into DB scenario ${scenario.id}`);
    return scenario;
  }

  /**
   * Load file-based scenarios for a specific widget from the eval-scenarios/ directory.
   * Invalid files are skipped with a warning log.
   */
  private loadFileScenarios(widgetId: string): FileScenario[] {
    if (!fs.existsSync(EVAL_SCENARIOS_DIR)) {
      return [];
    }

    const results: FileScenario[] = [];

    let files: string[];
    try {
      files = fs.readdirSync(EVAL_SCENARIOS_DIR).filter(f => f.endsWith('.json'));
    } catch (error: any) {
      logger.warn(`Failed to read eval-scenarios directory: ${error.message}`);
      return [];
    }

    for (const filename of files) {
      try {
        const filePath = path.join(EVAL_SCENARIOS_DIR, filename);
        const raw = fs.readFileSync(filePath, 'utf-8');
        const parsed = JSON.parse(raw);

        // Validate against fileSchema
        const { error: validationError, value } = fileSchema.validate(parsed, { abortEarly: false });
        if (validationError) {
          logger.warn(`Skipping invalid eval scenario file ${filename}: ${validationError.message}`);
          continue;
        }

        // Only include scenarios matching the requested widgetId
        if (value.widgetId !== widgetId) {
          continue;
        }

        // Map each scenario in the file to a FileScenario
        for (const scenario of value.scenarios) {
          results.push({
            question: scenario.question,
            expectedAnswers: scenario.expectedAnswers,
            scoringStrategy: scenario.scoringStrategy,
            passThreshold: scenario.passThreshold,
            suite: scenario.suite,
            source: 'file',
            sourceFile: filename,
          });
        }
      } catch (error: any) {
        logger.warn(`Skipping invalid eval scenario file ${filename}: ${error.message}`);
        continue;
      }
    }

    return results;
  }
}

const evalScenarioService = new EvalScenarioService();
export { evalScenarioService };
