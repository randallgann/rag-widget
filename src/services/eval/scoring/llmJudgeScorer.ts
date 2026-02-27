import { logger } from '../../../config/logger';
import { Scorer, ScoringInput, StrategyResult } from './types';
import { openaiProvider, LLMJudgeProvider } from './providers/openaiProvider';
import { anthropicProvider } from './providers/anthropicProvider';

/**
 * Default LLM-judge prompt template.
 * Used when input.metadata?.judgePrompt is not provided.
 * Placeholders: {question}, {expectedAnswer}, {response}
 */
const DEFAULT_JUDGE_PROMPT = `You are an expert evaluator for a RAG (Retrieval-Augmented Generation) system.

Your task is to evaluate how well a generated response answers the question, compared to the expected answer.

**Question:** {question}

**Expected Answer:** {expectedAnswer}

**Actual Response:** {response}

Evaluate the response on these criteria:
1. Does it contain the key information from the expected answer?
2. Is the information accurate and not contradicted?
3. Is it relevant to the question asked?

Respond with ONLY a JSON object (no markdown, no explanation outside the JSON):
{
  "score": <number between 0.0 and 1.0>,
  "reasoning": "<brief explanation of the score>"
}

Scoring guide:
- 1.0: Response fully covers the expected answer with accurate information
- 0.7-0.9: Response covers most key points but may miss minor details
- 0.4-0.6: Response is partially correct but misses significant information
- 0.1-0.3: Response is mostly incorrect or irrelevant
- 0.0: Response completely fails to address the question`;

/**
 * Select LLM-judge provider based on EVAL_LLM_JUDGE_PROVIDER env var.
 * Defaults to OpenAI if not set or unrecognized.
 */
function getJudgeProvider(): LLMJudgeProvider {
  const provider = process.env.EVAL_LLM_JUDGE_PROVIDER || 'openai';
  switch (provider) {
    case 'anthropic':
      return anthropicProvider;
    case 'openai':
    default:
      return openaiProvider;
  }
}

/**
 * Hydrate a prompt template by replacing placeholders with actual values.
 */
function hydratePrompt(
  template: string,
  question: string,
  expectedAnswer: string,
  response: string
): string {
  return template
    .replace(/\{question\}/g, question)
    .replace(/\{expectedAnswer\}/g, expectedAnswer)
    .replace(/\{response\}/g, response);
}

/**
 * LLM-as-judge scorer.
 *
 * Sends a structured prompt to an LLM provider (OpenAI or Anthropic)
 * and extracts a 0-1 score with free-text reasoning.
 *
 * Features:
 * - Provider configurable via EVAL_LLM_JUDGE_PROVIDER env var (openai | anthropic)
 * - Custom prompt per suite via input.metadata.judgePrompt
 * - Sensible default prompt template with {question}, {expectedAnswer}, {response} placeholders
 * - Single retry on failure with 2-second delay
 * - Temperature=0 for deterministic output
 * - Multi-answer: joins expectedAnswers with " OR " for the judge
 */
export const llmJudgeScorer: Scorer = {
  name: 'llm-judge',

  async score(input: ScoringInput, passThreshold: number): Promise<StrategyResult> {
    const startTime = Date.now();

    const { response, expectedAnswers, question, metadata } = input;
    const provider = getJudgeProvider();

    // Use custom judge prompt from suite metadata, or the default
    const promptTemplate = metadata?.judgePrompt || DEFAULT_JUDGE_PROMPT;

    // For multi-answer, join all expected answers with " OR "
    const expectedAnswer = expectedAnswers.join(' OR ');

    // Hydrate the prompt template with actual values
    const prompt = hydratePrompt(promptTemplate, question, expectedAnswer, response);

    let lastError: string | null = null;
    let retried = false;

    // Attempt up to 2 times (initial + 1 retry)
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (attempt > 0) {
          retried = true;
          logger.warn('LLM-judge scorer: retrying after failure', {
            provider: provider.name,
            attempt: attempt + 1,
          });
          // Wait 2 seconds before retry
          await new Promise(r => setTimeout(r, 2000));
        }

        const result = await provider.judge(prompt);

        const duration_ms = Date.now() - startTime;
        const providerModel = provider.name === 'anthropic'
          ? (process.env.EVAL_LLM_JUDGE_ANTHROPIC_MODEL || 'claude-sonnet-4-5-20250929')
          : (process.env.EVAL_LLM_JUDGE_MODEL || 'gpt-4o');

        return {
          strategy: 'llm-judge',
          score: result.score,
          passed: result.score >= passThreshold,
          duration_ms,
          details: {
            reasoning: result.reasoning,
            provider: provider.name,
            model: providerModel,
            ...(retried ? { retried: true } : {}),
          },
        };
      } catch (error: any) {
        lastError = error.message || String(error);
        logger.error('LLM-judge scorer: attempt failed', {
          provider: provider.name,
          attempt: attempt + 1,
          error: lastError,
        });
      }
    }

    // Both attempts failed -- return error result
    const duration_ms = Date.now() - startTime;
    return {
      strategy: 'llm-judge',
      score: 0,
      passed: false,
      duration_ms,
      details: {
        error: lastError,
        retried: true,
        provider: provider.name,
        model: provider.name === 'anthropic'
          ? (process.env.EVAL_LLM_JUDGE_ANTHROPIC_MODEL || 'claude-sonnet-4-5-20250929')
          : (process.env.EVAL_LLM_JUDGE_MODEL || 'gpt-4o'),
      },
    };
  },
};
