import { logger } from '../../../../config/logger';
import { secretManagerService } from '../../../gcp/secretManagerService';
import { LLMJudgeProvider } from './openaiProvider';

/** Cached API key (resolved once, reused) */
let cachedApiKey: string | null = null;

/**
 * Resolve Anthropic API key: Secret Manager first, env var fallback, cached.
 */
async function getApiKey(): Promise<string> {
  if (cachedApiKey) {
    return cachedApiKey;
  }

  try {
    const secret = await secretManagerService.getSecret('ANTHROPIC_API_KEY');
    if (secret) {
      cachedApiKey = secret;
      return secret;
    }
  } catch (error: any) {
    logger.warn('Anthropic LLM-judge provider: Secret Manager unavailable, falling back to env var', {
      error: error.message,
    });
  }

  const envKey = process.env.ANTHROPIC_API_KEY;
  if (!envKey) {
    throw new Error('Anthropic API key not available: neither Secret Manager nor ANTHROPIC_API_KEY env var provided');
  }

  cachedApiKey = envKey;
  return envKey;
}

/**
 * Anthropic messages API provider for LLM-judge.
 *
 * Uses temperature=0 for deterministic output. Since Anthropic has no
 * json_object response format mode, we extract JSON from the response
 * text using regex. Model is configurable via EVAL_LLM_JUDGE_ANTHROPIC_MODEL env var.
 *
 * NOTE: Anthropic uses x-api-key header (NOT Authorization: Bearer).
 */
export const anthropicProvider: LLMJudgeProvider = {
  name: 'anthropic',

  async judge(prompt: string): Promise<{ score: number; reasoning: string }> {
    const apiKey = await getApiKey();
    const model = process.env.EVAL_LLM_JUDGE_ANTHROPIC_MODEL || 'claude-sonnet-4-5-20250929';

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 1024,
        temperature: 0,
        messages: [{ role: 'user', content: prompt }],
      }),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(
        `Anthropic API error: ${response.status} - ${(errorData as any).error?.message || response.statusText}`
      );
    }

    const data = await response.json();
    const content = (data as any).content?.[0]?.text;
    if (!content) {
      throw new Error('No response content from Anthropic LLM judge');
    }

    // Extract JSON block from response text (Anthropic has no json_object mode)
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      throw new Error('Could not extract JSON from Anthropic response');
    }

    const parsed = JSON.parse(jsonMatch[0]);
    return {
      score: Math.max(0, Math.min(1, Number(parsed.score))),
      reasoning: String(parsed.reasoning || ''),
    };
  },
};
