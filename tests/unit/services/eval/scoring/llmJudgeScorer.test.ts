import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';

// EVAL_FIX_1 R3/R4: binary verdict with reasoning first, score 1/0, the default rubric, and a judge
// that fails twice throws (the pipeline records an error, never a 0).

// A loosely typed async mock, without `any`.
type AsyncMock = (...args: unknown[]) => Promise<unknown>;
const mockOpenAiJudge = jest.fn<AsyncMock>();
const mockAnthropicJudge = jest.fn<AsyncMock>();

jest.mock('@/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@/services/eval/scoring/providers/openaiProvider', () => ({
  __esModule: true,
  openaiProvider: { name: 'openai', judge: mockOpenAiJudge },
}));
jest.mock('@/services/eval/scoring/providers/anthropicProvider', () => ({
  __esModule: true,
  anthropicProvider: { name: 'anthropic', judge: mockAnthropicJudge },
}));

import { llmJudgeScorer, DEFAULT_JUDGE_PROMPT } from '@/services/eval/scoring/llmJudgeScorer';
import { judgeRetryDelay, parseJudgeOutput } from '@/services/eval/scoring/judgeClient';

const input = {
  response: 'It was presented in Amsterdam at KubeCon Europe 2026.',
  expectedAnswers: ['The talk was given at KubeCon EU 2026 in Amsterdam'],
  question: 'Where was the talk given?',
};

describe('parseJudgeOutput (EVAL_FIX_1 R3)', () => {
  it('reads reasoning and verdict, case-insensitive', () => {
    expect(parseJudgeOutput('{"reasoning": "States both facts.", "verdict": "PASS"}'))
      .toEqual({ reasoning: 'States both facts.', verdict: 'pass' });
  });

  it('extracts the object from surrounding text (Anthropic has no JSON mode)', () => {
    expect(parseJudgeOutput('Here you go:\n{"reasoning": "Wrong city.", "verdict": "fail"}\nThanks'))
      .toEqual({ reasoning: 'Wrong city.', verdict: 'fail' });
  });

  it.each([
    ['a numeric score instead of a verdict', '{"reasoning": "ok", "score": 0.9}'],
    ['a verdict outside pass/fail', '{"reasoning": "ok", "verdict": "partial"}'],
    ['no reasoning', '{"verdict": "pass"}'],
    ['no JSON', 'pass'],
    ['broken JSON', '{"reasoning": "ok", "verdict": }'],
  ])('rejects %s', (_label, text) => {
    expect(() => parseJudgeOutput(text)).toThrow();
  });
});

describe('llmJudgeScorer (EVAL_FIX_1 R3, R4)', () => {
  const savedProvider = process.env.EVAL_LLM_JUDGE_PROVIDER;

  beforeEach(() => {
    jest.clearAllMocks();
    judgeRetryDelay.ms = 0;
    delete process.env.EVAL_LLM_JUDGE_PROVIDER;
  });

  afterEach(() => {
    if (savedProvider === undefined) delete process.env.EVAL_LLM_JUDGE_PROVIDER;
    else process.env.EVAL_LLM_JUDGE_PROVIDER = savedProvider;
  });

  it('a pass is score 1 with the reasoning and verdict promoted to the top level', async () => {
    mockOpenAiJudge.mockResolvedValue('{"reasoning": "Both the event and the city match.", "verdict": "pass"}');

    const out = await llmJudgeScorer.score(input, 0.7);

    expect(out).toMatchObject({
      strategy: 'llm-judge',
      score: 1,
      passed: true,
      verdict: 'pass',
      reasoning: 'Both the event and the city match.',
    });
    expect(out.details).not.toHaveProperty('reasoning');
    expect(out.details).toMatchObject({ provider: 'openai' });
  });

  it('a fail is score 0 and does not pass, whatever the threshold', async () => {
    mockOpenAiJudge.mockResolvedValue('{"reasoning": "Names a different city.", "verdict": "fail"}');

    const out = await llmJudgeScorer.score(input, 0);

    expect(out.score).toBe(0);
    expect(out.passed).toBe(false);
    expect(out.verdict).toBe('fail');
  });

  it('uses the R4 default rubric, hydrated, with the expected answers joined by OR', async () => {
    mockOpenAiJudge.mockResolvedValue('{"reasoning": "ok", "verdict": "pass"}');

    await llmJudgeScorer.score({ ...input, expectedAnswers: ['A', 'B'] }, 0.7);

    const prompt = mockOpenAiJudge.mock.calls[0][0] as string;
    expect(DEFAULT_JUDGE_PROMPT).toContain('Decide whether the answer is **correct** against the expected answer.');
    expect(prompt).toContain(`Question: ${input.question}  Expected answer: A OR B  Answer: ${input.response}`);
    expect(prompt).toContain('Reply with JSON only: {"reasoning": "...", "verdict": "pass" or "fail"}.');
    expect(prompt).not.toContain('{question}');
  });

  it('uses the suite judgePrompt when set', async () => {
    mockOpenAiJudge.mockResolvedValue('{"reasoning": "ok", "verdict": "pass"}');

    await llmJudgeScorer.score(
      { ...input, metadata: { judgePrompt: 'Q={question} E={expectedAnswer} R={response}' } },
      0.7
    );

    expect(mockOpenAiJudge.mock.calls[0][0]).toBe(`Q=${input.question} E=${input.expectedAnswers[0]} R=${input.response}`);
  });

  it('retries once after an unparsable reply and marks the result retried', async () => {
    mockOpenAiJudge
      .mockResolvedValueOnce('{"reasoning": "ok", "score": 0.8}')
      .mockResolvedValueOnce('{"reasoning": "ok", "verdict": "pass"}');

    const out = await llmJudgeScorer.score(input, 0.7);

    expect(mockOpenAiJudge).toHaveBeenCalledTimes(2);
    expect(out.passed).toBe(true);
    expect(out.details).toMatchObject({ retried: true });
  });

  it('throws after the retry also fails, instead of returning a score of 0', async () => {
    mockOpenAiJudge.mockRejectedValue(new Error('OpenAI API error: 500'));

    await expect(llmJudgeScorer.score(input, 0.7)).rejects.toThrow('llm-judge judge failed after one retry: OpenAI API error: 500');
    expect(mockOpenAiJudge).toHaveBeenCalledTimes(2);
  });

  it('uses the Anthropic provider when configured', async () => {
    process.env.EVAL_LLM_JUDGE_PROVIDER = 'anthropic';
    mockAnthropicJudge.mockResolvedValue('Verdict below.\n{"reasoning": "ok", "verdict": "fail"}');

    const out = await llmJudgeScorer.score(input, 0.7);

    expect(mockOpenAiJudge).not.toHaveBeenCalled();
    expect(out.verdict).toBe('fail');
    expect(out.details).toMatchObject({ provider: 'anthropic' });
  });
});
