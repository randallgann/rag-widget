import { Op } from 'sequelize';
import EvalSuite from '../../db/models/EvalSuite';
import { logger } from '../../config/logger';

/**
 * Service for managing eval suites.
 * Handles CRUD operations and default suite auto-creation.
 */
class EvalSuiteService {
  /**
   * Get all suites for a widget, ordered by name ascending.
   */
  async getSuitesForWidget(widgetId: string): Promise<EvalSuite[]> {
    return EvalSuite.findAll({
      where: { widgetId },
      order: [['name', 'ASC']],
    });
  }

  /**
   * Get a single suite by ID.
   */
  async getSuiteById(suiteId: string): Promise<EvalSuite | null> {
    return EvalSuite.findByPk(suiteId);
  }

  /**
   * Create a new suite for a widget.
   */
  async createSuite(
    widgetId: string,
    name: string,
    description?: string,
    judgePrompt?: string | null,
    minPassRate?: number
  ): Promise<EvalSuite> {
    const suite = await EvalSuite.create({
      widgetId,
      name,
      description: description || null,
      judgePrompt: judgePrompt || null,
      ...(minPassRate !== undefined ? { minPassRate } : {}),
    });
    logger.info(`Created eval suite "${name}" for widget ${widgetId}`);
    return suite;
  }

  /**
   * Update an existing suite.
   */
  async updateSuite(
    suiteId: string,
    data: { name?: string; description?: string; judgePrompt?: string | null; minPassRate?: number }
  ): Promise<EvalSuite> {
    const suite = await EvalSuite.findByPk(suiteId);
    if (!suite) {
      throw new Error('Suite not found');
    }

    if (data.name !== undefined) suite.name = data.name;
    if (data.description !== undefined) suite.description = data.description;
    if (data.judgePrompt !== undefined) suite.judgePrompt = data.judgePrompt || null;
    if (data.minPassRate !== undefined) suite.minPassRate = data.minPassRate;
    await suite.save();

    logger.info(`Updated eval suite ${suiteId}`);
    return suite;
  }

  /**
   * The minimum pass rate of each suite id given (EVAL_FIX_1 R6), as numbers. Ids that are not suite
   * UUIDs (file scenarios store an empty or null suite id) are left out; callers treat them as 1.0.
   */
  async getMinPassRates(suiteIds: Array<string | null>): Promise<Map<string, number>> {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const ids = [...new Set(suiteIds.filter((id): id is string => !!id && uuid.test(id)))];
    if (ids.length === 0) return new Map();
    const suites = await EvalSuite.findAll({ where: { id: { [Op.in]: ids } }, attributes: ['id', 'minPassRate'] });
    return new Map(suites.map(s => [s.id, Number(s.minPassRate ?? 1)]));
  }

  /**
   * Delete a suite by ID. Cascade delete handles scenarios.
   */
  async deleteSuite(suiteId: string): Promise<void> {
    const suite = await EvalSuite.findByPk(suiteId);
    if (!suite) {
      throw new Error('Suite not found');
    }

    await suite.destroy();
    logger.info(`Deleted eval suite ${suiteId}`);
  }

  /**
   * Ensure a Default suite exists for a widget (findOrCreate pattern).
   * Used when creating a scenario without specifying a suiteId.
   */
  async ensureDefaultSuite(widgetId: string): Promise<EvalSuite> {
    const [suite] = await EvalSuite.findOrCreate({
      where: { widgetId, name: 'Default' },
      defaults: {
        widgetId,
        name: 'Default',
        description: 'Default evaluation suite',
      },
    });
    return suite;
  }
}

const evalSuiteService = new EvalSuiteService();
export { evalSuiteService };
