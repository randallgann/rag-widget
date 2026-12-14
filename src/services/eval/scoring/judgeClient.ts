import { logger } from '../../../config/logger';
import { JudgeVerdict } from './types';
import { openaiProvider, LLMJudgeProvider } from './providers/openaiProvider';
import { anthropicProvider } from './providers/anthropicProvider';

/**
 * The judge call shared by the two judge strategies, llm-judge and faithfulness (EVAL_FIX_1 R3).
 *
 * The judge answers JSON with the keys in this order: {"reasoning": "...", "verdict": "pass" | "fail"}.
 * The verdict is case-insensitive and must be one of the two words; anything else is a failed attempt.
 * One retry after two seconds; a second failure throws, and the scoring pipeline records the strategy
 * as errored (R2). A judge failure is never a score of 0.
 */

export interface JudgeOutcome {
  reasoning: string;
  verdict: JudgeVerdict;
  provider: string;
  model: string;
  retried: boolean;
}

/** Wait before the one retry; a variable so tests can set it to 0. */
export const judgeRetryDelay = { ms: 2000 };

/**
 * Select the judge provider from EVAL_LLM_JUDGE_PROVIDER (openai | anthropic); OpenAI when unset or unknown.
 */
export function getJudgeProvider(): LLMJudgeProvider {
  const provider = process.env.EVAL_LLM_JUDGE_PROVIDER || 'openai';
  switch (provider) {
    case 'anthropic':
      return anthropicProvider;
    case 'openai':
    default:
      return openaiProvider;
  }
}

function judgeModelName(provider: LLMJudgeProvider): string {
  return provider.name === 'anthropic'
    ? (process.env.EVAL_LLM_JUDGE_ANTHROPIC_MODEL || 'claude-sonnet-4-5-20250929')
    : (process.env.EVAL_LLM_JUDGE_MODEL || 'gpt-4o');
}

/**
 * Parse the judge's text into reasoning and verdict. Accepts the JSON object alone or wrapped in other
 * text (Anthropic has no JSON mode). Throws on anything that is not {"reasoning": string, "verdict": pass|fail}.
 */
export function parseJudgeOutput(text: string): { reasoning: string; verdict: JudgeVerdict } {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) {
    throw new Error('Judge reply has no JSON object');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    throw new Error('Judge reply is not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Judge reply is not a JSON object');
  }
  const record = parsed as Record<string, unknown>;
  const verdict = typeof record.verdict === 'string' ? record.verdict.trim().toLowerCase() : '';
  if (verdict !== 'pass' && verdict !== 'fail') {
    throw new Error(`Judge verdict must be "pass" or "fail", got ${JSON.stringify(record.verdict ?? null)}`);
  }
  if (typeof record.reasoning !== 'string') {
    throw new Error('Judge reply has no reasoning string');
  }
  return { reasoning: record.reasoning.trim(), verdict };
}

/**
 * Send one prompt to the configured judge, parse the verdict, retry once on any failure, then throw.
 */
export async function runJudge(prompt: string, strategy: string): Promise<JudgeOutcome> {
  const provider = getJudgeProvider();
  const model = judgeModelName(provider);
  let lastError = 'unknown judge error';

  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) {
      logger.warn('Judge: retrying after failure', { strategy, provider: provider.name, attempt: attempt + 1 });
      if (judgeRetryDelay.ms > 0) {
        await new Promise(resolve => setTimeout(resolve, judgeRetryDelay.ms));
      }
    }
    try {
      const text = await provider.judge(prompt);
      const { reasoning, verdict } = parseJudgeOutput(text);
      return { reasoning, verdict, provider: provider.name, model, retried: attempt > 0 };
    } catch (error: unknown) {
      lastError = error instanceof Error ? error.message : String(error);
      logger.error('Judge: attempt failed', { strategy, provider: provider.name, attempt: attempt + 1, error: lastError });
    }
  }

  throw new Error(`${strategy} judge failed after one retry: ${lastError}`);
}
