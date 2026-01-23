import { createLogger } from '../../../utils/logger';
import { secretManagerService } from '../../gcp/secretManagerService';

const logger = createLogger('USP_WRITER_AGENT');

export interface USPWriteInput {
  businessName: string;
  companyContext: string;
  marketInsights: string;
  targetAudience: string;
}

export interface USPWriteResult {
  success: boolean;
  uspText?: string;
  model?: string;
  error?: string;
}

export class USPWriterAgent {
  private openaiApiKey: string | null = null;
  private readonly preferredModel: string;

  constructor() {
    this.preferredModel = process.env.USP_LLM_MODEL || 'gpt-4o';
  }

  /**
   * Get OpenAI API key from GCP Secret Manager
   */
  private async getOpenAIApiKey(): Promise<string> {
    if (this.openaiApiKey) {
      return this.openaiApiKey;
    }

    try {
      // Retrieve from GCP Secret Manager (same source as chat-copilot)
      this.openaiApiKey = await secretManagerService.getSecret('OPENAI_API_KEY');
      logger.debug('Retrieved OpenAI API key from GCP Secret Manager');
      return this.openaiApiKey;
    } catch (error: any) {
      logger.error('Failed to retrieve OpenAI API key from Secret Manager:', error);
      throw new Error(`Failed to retrieve OpenAI API key: ${error.message}`);
    }
  }

  /**
   * Generate a USP using OpenAI (via GCP Secret Manager for API key)
   */
  async write(input: USPWriteInput): Promise<USPWriteResult> {
    try {
      const prompt = this.buildPrompt(input);

      let response: string;
      let model: string;

      // Get API key from GCP Secret Manager
      const apiKey = await this.getOpenAIApiKey();

      if (!apiKey) {
        throw new Error('No OpenAI API key found in GCP Secret Manager.');
      }

      response = await this.callOpenAI(prompt, apiKey);
      model = this.preferredModel;

      // Extract the USP from the response
      const uspText = this.extractUSP(response);

      if (!uspText) {
        throw new Error('Failed to extract USP from LLM response');
      }

      // Validate the USP
      this.validateUSP(uspText);

      logger.info(`USP generated successfully using ${model}: "${uspText}"`);

      return {
        success: true,
        uspText,
        model,
      };

    } catch (error: any) {
      logger.error('USP writing failed:', error);
      return {
        success: false,
        error: error.message,
      };
    }
  }

  /**
   * Build the prompt for USP generation
   */
  private buildPrompt(input: USPWriteInput): string {
    return `You are an expert marketing copywriter who creates HIGHLY SPECIFIC unique value propositions.

## CRITICAL: Avoid These Generic Patterns
NEVER use phrases like:
- "Transform [X] into [Y]"
- "Elevate your [experience/business/workflow]"
- "AI-driven/powered solutions"
- "Seamless integration"
- "Unlock [potential/value/insights]"
- "Cutting-edge technology"
- "Next-level [anything]"
- "Streamline your [process]"

## Business/Channel Name (MUST BE INCLUDED IN THE USP)
**${input.businessName}**

## Company Information (USE SPECIFIC DETAILS FROM THIS)
${input.companyContext}

## Market Research (INCORPORATE THESE PAIN POINTS)
${input.marketInsights}

## Target Audience
${input.targetAudience}

## Your Task
Create a USP for **${input.businessName}** that directly addresses ONE specific pain point from the market research, using CONCRETE details from the company information.

## Requirements
1. **MUST INCLUDE THE BUSINESS NAME**: The USP MUST mention "${input.businessName}" by name
2. **SPECIFICITY IS MANDATORY**: Include at least one specific detail (number, timeframe, feature name, or concrete outcome)
3. Exactly ONE sentence, maximum 25 words
4. Address a SPECIFIC pain point mentioned in the market research
5. Reference something UNIQUE about THIS company (not generic capabilities)
6. Use active voice and confident language
7. Avoid any buzzwords or jargon

## Formula to Follow
[Business Name] + [Specific problem you solve] + [How you're different] + [Concrete benefit/outcome]

## Examples of GOOD USPs (Notice the specificity and business name inclusion)
- "Acme Analytics cuts compliance audit prep from 3 weeks to 3 days with pre-built healthcare templates."
- "With DataBot, get expert answers from your 10,000+ page knowledge base in under 2 seconds."
- "CloudMetrics replaces 5 analytics tools with one dashboard that updates every 15 minutes."
- "QuoteGen stops lost deals from slow quotes - generate accurate proposals in 4 minutes flat."

## Examples of BAD USPs (Too generic, no business name - DO NOT write like this)
- "Transform your business with AI-powered solutions."
- "Elevate your customer experience with seamless technology."
- "Unlock the power of your data with intelligent insights."

## Output Format
Respond with ONLY the USP text, nothing else. No quotes, no explanation, no preamble.
The USP MUST include "${input.businessName}" somewhere in the sentence.
`;
  }

  /**
   * Call OpenAI's API
   */
  private async callOpenAI(prompt: string, apiKey: string): Promise<string> {
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: this.preferredModel,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.7,
        max_tokens: 100,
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

    return data.choices[0].message.content.trim();
  }

  /**
   * Extract the USP from the LLM response
   */
  private extractUSP(response: string): string {
    // Clean up the response - remove quotes, extra whitespace, any preamble
    let usp = response
      .replace(/^["']|["']$/g, '')  // Remove surrounding quotes
      .replace(/^(Here'?s?|The USP is:?|USP:?)\s*/i, '')  // Remove common preambles
      .replace(/\n/g, ' ')  // Replace newlines with spaces
      .replace(/\s+/g, ' ')  // Collapse multiple spaces
      .trim();

    // Ensure it ends with proper punctuation
    if (!/[.!?]$/.test(usp)) {
      usp += '.';
    }

    return usp;
  }

  /**
   * Validate the generated USP
   */
  private validateUSP(usp: string): void {
    // Check length
    if (usp.length > 200) {
      throw new Error('USP exceeds maximum length of 200 characters');
    }

    if (usp.length < 20) {
      throw new Error('USP is too short (minimum 20 characters)');
    }

    // Check word count (roughly 20 words max)
    const wordCount = usp.split(/\s+/).length;
    if (wordCount > 30) {
      throw new Error(`USP has too many words (${wordCount}). Maximum is approximately 20 words.`);
    }

    // Check for prohibited content
    const prohibited = ['xxx', 'free money', 'guaranteed', '100%', 'best in the world'];
    for (const word of prohibited) {
      if (usp.toLowerCase().includes(word)) {
        throw new Error(`USP contains prohibited content: ${word}`);
      }
    }
  }
}
