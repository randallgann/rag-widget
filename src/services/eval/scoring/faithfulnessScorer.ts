import { EvalSource } from '../../../types/eval';
import { Scorer, ScoringInput, StrategyResult } from './types';
import { runJudge } from './judgeClient';

/**
 * Faithfulness grader (EVAL_FIX_1 R5, R5a): is every claim in the answer supported by the passages the
 * widget retrieved for it? No expected answer is needed. Same judge provider, model and output contract
 * as llm-judge (R3).
 *
 * The prompt lists at most MAX_SOURCES passages, each cut at MAX_SNIPPET_CHARS (a guard: a chunk plus its
 * import header stays under it). The result row stores every source uncut, so the verdict can be audited.
 */
export const MAX_SOURCES = 20;
export const MAX_SNIPPET_CHARS = 4000;

const NO_PASSAGES = 'No passages were retrieved';

const FAITHFULNESS_PROMPT = `You check answers from a question-answering assistant against the passages it retrieved. Decide whether the answer is **faithful** to those passages. Pass when every factual claim in the answer is supported by at least one passage, or when the answer says it cannot answer from the sources. Fail when any claim is not supported by the passages or contradicts them, even if the claim is true elsewhere.
Question: {question}
Passages:
{passages}
Answer: {response}
Reply with JSON only: {"reasoning": "...", "verdict": "pass" or "fail"}. Write the reasoning first, two to five sentences, each pointing at a claim in the answer and the passage that supports or fails it.`;

/** Render the passages for the prompt: "[n] <title>: <snippet>", capped and cut. */
export function formatPassages(sources: EvalSource[] | undefined): string {
  const list = (sources || []).slice(0, MAX_SOURCES);
  if (list.length === 0) {
    return NO_PASSAGES;
  }
  return list
    .map((source, i) => {
      const snippet = (source.snippet || '').slice(0, MAX_SNIPPET_CHARS);
      const title = source.title || source.documentId || 'untitled';
      return `[${i + 1}] ${title}: ${snippet}`;
    })
    .join('\n');
}

export const faithfulnessScorer: Scorer = {
  name: 'faithfulness',

  async score(input: ScoringInput, _passThreshold: number): Promise<StrategyResult> {
    const startTime = Date.now();
    // Replacer functions, so a "$" in an answer or passage is taken literally.
    const prompt = FAITHFULNESS_PROMPT
      .replace('{question}', () => input.question)
      .replace('{passages}', () => formatPassages(input.sources))
      .replace('{response}', () => input.response);

    const outcome = await runJudge(prompt, 'faithfulness');

    return {
      strategy: 'faithfulness',
      score: outcome.verdict === 'pass' ? 1 : 0,
      passed: outcome.verdict === 'pass',
      reasoning: outcome.reasoning,
      verdict: outcome.verdict,
      duration_ms: Date.now() - startTime,
      details: {
        provider: outcome.provider,
        model: outcome.model,
        sourceCount: (input.sources || []).length,
        ...(outcome.retried ? { retried: true } : {}),
      },
    };
  },
};
