import { logger } from '../../../../config/logger';
import { secretManagerService } from '../../../gcp/secretManagerService';

/**
 * Interface for LLM-judge providers.
 * Each provider implements the same contract for sending a judge prompt
 * and receiving a structured score + reasoning response.
 */
export interface LLMJudgeProvider {
  readonly name: string;
  judge(prompt: string): Promise<{ score: number; reasoning: string }>;
}

/** Cached API key (resolved once, reused) */
let cachedApiKey: string | null = null;

/**
 * Resolve OpenAI API key: Secret Manager first, env var fallback, cached.
 */
async function getApiKey(): Promise<string> {
  if (cachedApiKey) {
    return cachedApiKey;
  }

  try {
    const secret = await secretManagerService.getSecret('OPENAI_API_KEY');
    if (secret) {
      cachedApiKey = secret;
      return secret;
    }
  } catch (error: any) {
    logger.warn('OpenAI LLM-judge provider: Secret Manager unavailable, falling back to env var', {
      error: error.message,
    });
  }

  const envKey = process.env.OPENAI_API_KEY;
  if (!envKey) {
    throw new Error('OpenAI API key not available: neither Secret Manager nor OPENAI_API_KEY env var provided');
  }

  cachedApiKey = envKey;
  return envKey;
}

/**
 * OpenAI chat completions provider for LLM-judge.
 *
 * Uses temperature=0 and json_object response format for deterministic,
 * structured output. Model is configurable via EVAL_LLM_JUDGE_MODEL env var.
 */
export const openaiProvider: LLMJudgeProvider = {
  name: 'openai',

  async judge(prompt: string): Promise<{ score: number; reasoning: string }> {
    const apiKey = await getApiKey();
    const model = process.env.EVAL_LLM_JUDGE_MODEL || 'gpt-4o';

    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0,
        response_format: { type: 'json_object' },
      }),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(
        `OpenAI API error: ${response.status} - ${(errorData as any).error?.message || response.statusText}`
      );
    }

    const data = await response.json();
    const content = (data as any).choices?.[0]?.message?.content;
    if (!content) {
      throw new Error('No response content from OpenAI LLM judge');
    }

    const parsed = JSON.parse(content);
    return {
      score: Math.max(0, Math.min(1, Number(parsed.score))),
      reasoning: String(parsed.reasoning || ''),
    };
  },
};
