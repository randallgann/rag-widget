import { createLogger } from '../../../utils/logger';
import { secretManagerService } from '../../gcp/secretManagerService';

const logger = createLogger('MARKET_RESEARCH_AGENT');

export interface MarketResearchResult {
  success: boolean;
  insights: string;
  source: string;
  error?: string;
}

export class MarketResearchAgent {
  private openaiApiKey: string | null = null;
  private readonly preferredModel: string;

  constructor() {
    this.preferredModel = process.env.MARKET_RESEARCH_MODEL || 'gpt-4o';
  }

  /**
   * Get OpenAI API key from GCP Secret Manager
   */
  private async getOpenAIApiKey(): Promise<string> {
    if (this.openaiApiKey) {
      return this.openaiApiKey;
    }

    try {
      this.openaiApiKey = await secretManagerService.getSecret('OPENAI_API_KEY');
      logger.debug('Retrieved OpenAI API key from GCP Secret Manager');
      return this.openaiApiKey;
    } catch (error: any) {
      logger.error('Failed to retrieve OpenAI API key from Secret Manager:', error);
      throw new Error(`Failed to retrieve OpenAI API key: ${error.message}`);
    }
  }

  /**
   * Research market data for a business sector using LLM
   */
  async research(businessSector: string, companyContext?: string): Promise<MarketResearchResult> {
    try {
      const apiKey = await this.getOpenAIApiKey();

      if (!apiKey) {
        logger.warn('No OpenAI API key available, using fallback insights');
        return {
          success: true,
          insights: this.getFallbackInsights(businessSector),
          source: 'fallback',
        };
      }

      const insights = await this.getLLMMarketInsights(businessSector, companyContext, apiKey);

      return {
        success: true,
        insights,
        source: 'llm_research',
      };

    } catch (error: any) {
      logger.warn(`Market research failed, using fallback: ${error.message}`);

      return {
        success: true,
        insights: this.getFallbackInsights(businessSector),
        source: 'fallback',
      };
    }
  }

  /**
   * Use LLM to generate current market insights for a business sector
   */
  private async getLLMMarketInsights(
    sector: string,
    companyContext: string | undefined,
    apiKey: string
  ): Promise<string> {
    const prompt = this.buildResearchPrompt(sector, companyContext);

    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: this.preferredModel,
        messages: [
          {
            role: 'system',
            content: `You are a market research analyst with expertise in ${sector}.
Provide specific, actionable market insights that would help a company differentiate itself.
Focus on current challenges businesses face, emerging opportunities, and specific pain points customers have.
Be concrete and specific - avoid generic statements like "digital transformation is important".`
          },
          { role: 'user', content: prompt }
        ],
        temperature: 0.7,
        max_tokens: 800,
      }),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(`OpenAI API error: ${response.status} - ${errorData.error?.message || response.statusText}`);
    }

    const data = await response.json();

    if (!data.choices?.[0]?.message?.content) {
      throw new Error('Invalid response from OpenAI API');
    }

    logger.info(`Generated LLM market insights for sector: ${sector}`);
    return data.choices[0].message.content.trim();
  }

  /**
   * Build a detailed research prompt for the LLM
   */
  private buildResearchPrompt(sector: string, companyContext?: string): string {
    let prompt = `Analyze the current market landscape for the **${sector}** industry and provide insights that would help craft a unique selling proposition.

Please provide:

## 1. Top 3 Pain Points
What are the biggest frustrations that customers in this market currently face? Be specific about the actual problems, not generic challenges.

## 2. Emerging Opportunities
What new trends or gaps in the market could a company exploit to differentiate itself? Focus on opportunities that are specific to this sector.

## 3. Competitive Differentiators
What qualities or capabilities would make a company stand out in this crowded market? What are customers specifically looking for that they can't easily find?

## 4. Customer Decision Factors
What specific factors drive purchasing decisions in this sector? What makes customers choose one provider over another?

## 5. Market Timing
Are there any current events, regulatory changes, or market shifts that create urgency or opportunity right now?`;

    if (companyContext) {
      prompt += `

## Company Context
Here is some information about the company we're creating a USP for:
${companyContext.substring(0, 2000)}

Consider how this company could position itself uniquely given the market dynamics above.`;
    }

    return prompt;
  }

  /**
   * Get fallback insights when LLM is unavailable
   */
  private getFallbackInsights(sector: string): string {
    return `
## Market Context for ${sector}

### Key Pain Points
- Customers struggle to find providers who truly understand their specific needs
- Many solutions are overly complex or require significant implementation effort
- Trust and reliability remain concerns when evaluating new providers

### Differentiation Opportunities
- Companies that demonstrate deep expertise in specific use cases gain advantage
- Speed to value and ease of implementation are increasingly important
- Personalized, responsive service stands out in a commoditized market

### Decision Factors
- Proven track record with similar clients
- Clear, quantifiable value proposition
- Responsive support and partnership approach
    `.trim();
  }
}
