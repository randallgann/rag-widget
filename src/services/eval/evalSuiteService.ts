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
  async createSuite(widgetId: string, name: string, description?: string, judgePrompt?: string | null): Promise<EvalSuite> {
    const suite = await EvalSuite.create({
      widgetId,
      name,
      description: description || null,
      judgePrompt: judgePrompt || null,
    });
    logger.info(`Created eval suite "${name}" for widget ${widgetId}`);
    return suite;
  }

  /**
   * Update an existing suite.
   */
  async updateSuite(suiteId: string, data: { name?: string; description?: string; judgePrompt?: string | null }): Promise<EvalSuite> {
    const suite = await EvalSuite.findByPk(suiteId);
    if (!suite) {
      throw new Error('Suite not found');
    }

    if (data.name !== undefined) suite.name = data.name;
    if (data.description !== undefined) suite.description = data.description;
    if (data.judgePrompt !== undefined) suite.judgePrompt = data.judgePrompt || null;
    await suite.save();

    logger.info(`Updated eval suite ${suiteId}`);
    return suite;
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
