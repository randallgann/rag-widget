import { CompanyDataAgent } from './agents/companyDataAgent';
import { MarketResearchAgent } from './agents/marketResearchAgent';
import { USPWriterAgent } from './agents/uspWriterAgent';
import { createLogger } from '../../utils/logger';
import Widget from '../../db/models/Widget';
import WidgetUsp from '../../db/models/WidgetUsp';

const logger = createLogger('USP_GENERATOR');

export interface GenerationResult {
  success: boolean;
  uspText?: string;
  metadata?: Record<string, any>;
  error?: string;
}

export class USPGenerator {
  private readonly companyDataAgent: CompanyDataAgent;
  private readonly marketResearchAgent: MarketResearchAgent;
  private readonly uspWriterAgent: USPWriterAgent;

  constructor() {
    this.companyDataAgent = new CompanyDataAgent();
    this.marketResearchAgent = new MarketResearchAgent();
    this.uspWriterAgent = new USPWriterAgent();
  }

  async generate(widgetId: string): Promise<GenerationResult> {
    const startTime = Date.now();

    try {
      const widget = await Widget.findByPk(widgetId);
      if (!widget) {
        throw new Error(`Widget ${widgetId} not found`);
      }

      logger.info(`Starting USP generation for widget ${widgetId}`);

      // Archive any previously active USPs
      await WidgetUsp.update(
        { status: 'archived' },
        { where: { widgetId, status: 'active' } }
      );

      // Create a placeholder record in 'generating' status
      const generatingRecord = await WidgetUsp.create({
        widgetId,
        uspText: '',
        status: 'generating',
        generationMetadata: {
          promptVersion: '1.0',
        },
      });

      try {
        // Step 1: Gather company data from Qdrant
        logger.debug('Fetching company data from Qdrant...');
        const companyData = await this.companyDataAgent.gatherData(widget);

        if (!companyData.success || !companyData.content) {
          throw new Error(`Failed to gather company data: ${companyData.error}`);
        }

        // Step 2: Get market research data (pass company context for more specific insights)
        logger.debug('Fetching market research data...');
        const marketData = await this.marketResearchAgent.research(
          widget.businessSector || 'general business',
          companyData.content
        );

        // Step 3: Generate USP using LLM
        logger.debug('Generating USP text...');
        const uspResult = await this.uspWriterAgent.write({
          businessName: widget.name || 'Your Business',
          companyContext: companyData.content,
          marketInsights: marketData.insights,
          targetAudience: 'website visitors seeking solutions',
        });

        if (!uspResult.success || !uspResult.uspText) {
          throw new Error(`Failed to generate USP: ${uspResult.error}`);
        }

        // Step 4: Get the next version number
        const previousVersion = await WidgetUsp.max('version', {
          where: { widgetId },
        }) || 0;

        // Step 5: Update the generating record with success
        const generationDurationMs = Date.now() - startTime;

        // Calculate expiration date (7 days from now for weekly regeneration)
        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

        await generatingRecord.update({
          uspText: uspResult.uspText,
          status: 'active',
          version: (previousVersion as number) + 1,
          generatedAt: new Date(),
          expiresAt,
          generationMetadata: {
            sourceDocCount: companyData.documentCount,
            marketDataSource: marketData.source,
            llmModel: uspResult.model,
            generationDurationMs,
            promptVersion: '1.0',
          },
        });

        logger.info(`USP generated successfully for widget ${widgetId}: "${uspResult.uspText}"`);

        return {
          success: true,
          uspText: uspResult.uspText,
          metadata: {
            sourceDocCount: companyData.documentCount,
            marketDataSource: marketData.source,
            llmModel: uspResult.model,
            generationDurationMs,
          },
        };

      } catch (innerError: any) {
        // Update the generating record as failed
        await generatingRecord.update({
          status: 'failed',
          generationMetadata: {
            ...generatingRecord.generationMetadata,
            error: innerError.message,
            generationDurationMs: Date.now() - startTime,
          },
        });
        throw innerError;
      }

    } catch (error: any) {
      logger.error(`USP generation failed for widget ${widgetId}:`, error);

      return {
        success: false,
        error: error.message,
      };
    }
  }

  /**
   * Close any open connections
   */
  async close(): Promise<void> {
    await this.companyDataAgent.close();
  }
}
