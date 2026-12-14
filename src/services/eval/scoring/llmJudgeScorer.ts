import { Scorer, ScoringInput, StrategyResult } from './types';
import { runJudge } from './judgeClient';

/**
 * Default correctness rubric (EVAL_FIX_1 R4), used when the suite sets no judgePrompt.
 * Placeholders: {question}, {expectedAnswer}, {response}. A custom judgePrompt must contain all three (R7).
 */
export const DEFAULT_JUDGE_PROMPT = `You grade answers from a question-answering assistant that reads a fixed set of documents. Decide whether the answer is **correct** against the expected answer. Pass when the answer states every fact the expected answer states, with no contradiction; wording, order and extra correct detail do not matter. Fail when a fact is missing, contradicted, or the answer declines although the expected answer exists.
Example, pass: expected "The talk was given at KubeCon EU 2026 in Amsterdam"; answer "It was presented in Amsterdam at KubeCon Europe 2026." Example, fail: expected "Retries stop after three attempts"; answer "The client retries until it succeeds."
Question: {question}  Expected answer: {expectedAnswer}  Answer: {response}
Reply with JSON only: {"reasoning": "...", "verdict": "pass" or "fail"}.`;

/**
 * Hydrate a prompt template by replacing placeholders with actual values.
 */
function hydratePrompt(
  template: string,
  question: string,
  expectedAnswer: string,
  response: string
): string {
  // Replacer functions, so a "$" in an answer is taken literally.
  return template
    .replace(/\{question\}/g, () => question)
    .replace(/\{expectedAnswer\}/g, () => expectedAnswer)
    .replace(/\{response\}/g, () => response);
}

/**
 * LLM-as-judge correctness scorer (EVAL_FIX_1 R3).
 *
 * Sends the rubric (the suite's judgePrompt or DEFAULT_JUDGE_PROMPT) to the configured judge and gets a
 * binary verdict with reasoning written first. Score is 1 for pass, 0 for fail; the scenario threshold
 * does not apply to a verdict. Multiple expected answers are joined with " OR ". A judge that fails after
 * its one retry throws (runJudge), so the pipeline records an error rather than a wrong answer.
 */
export const llmJudgeScorer: Scorer = {
  name: 'llm-judge',

  async score(input: ScoringInput, _passThreshold: number): Promise<StrategyResult> {
    const startTime = Date.now();
    const { response, expectedAnswers, question, metadata } = input;

    const promptTemplate = metadata?.judgePrompt || DEFAULT_JUDGE_PROMPT;
    const prompt = hydratePrompt(promptTemplate, question, expectedAnswers.join(' OR '), response);

    const outcome = await runJudge(prompt, 'llm-judge');

    return {
      strategy: 'llm-judge',
      score: outcome.verdict === 'pass' ? 1 : 0,
      passed: outcome.verdict === 'pass',
      reasoning: outcome.reasoning,
      verdict: outcome.verdict,
      duration_ms: Date.now() - startTime,
      details: {
        provider: outcome.provider,
        model: outcome.model,
        ...(outcome.retried ? { retried: true } : {}),
      },
    };
  },
};
