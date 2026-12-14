import { describe, it, expect, beforeEach, jest } from '@jest/globals';

// EVAL_FIX_1 R5/R5a: the faithfulness grader judges the answer against the retrieved passages,
// with the passages listed "[n] <title>: <snippet>", at most 20, each cut at 4,000 characters.

// A loosely typed async mock, without `any`.
type AsyncMock = (...args: unknown[]) => Promise<unknown>;
const mockJudge = jest.fn<AsyncMock>();

jest.mock('@/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@/services/eval/scoring/providers/openaiProvider', () => ({
  __esModule: true,
  openaiProvider: { name: 'openai', judge: mockJudge },
}));
jest.mock('@/services/eval/scoring/providers/anthropicProvider', () => ({
  __esModule: true,
  anthropicProvider: { name: 'anthropic', judge: jest.fn() },
}));

import { faithfulnessScorer, formatPassages, MAX_SNIPPET_CHARS, MAX_SOURCES } from '@/services/eval/scoring/faithfulnessScorer';
import { judgeRetryDelay } from '@/services/eval/scoring/judgeClient';

const source = (n: number, snippet = `Passage ${n} text.`) => ({
  documentId: `content_ref_${String(n).padStart(3, '0')}`,
  title: `Talk ${n}`,
  relevanceScore: 0.8,
  snippet,
});

describe('faithfulnessScorer (EVAL_FIX_1 R5)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    judgeRetryDelay.ms = 0;
    delete process.env.EVAL_LLM_JUDGE_PROVIDER;
  });

  it('sends the question, numbered passages and answer, and needs no expected answer', async () => {
    mockJudge.mockResolvedValue('{"reasoning": "The retry limit is in passage 2.", "verdict": "pass"}');

    const out = await faithfulnessScorer.score(
      {
        question: 'How many retries?',
        response: 'Three retries.',
        expectedAnswers: [],
        sources: [source(1), source(2, 'Retries stop after three attempts.')],
      },
      0.7
    );

    const prompt = mockJudge.mock.calls[0][0] as string;
    expect(prompt).toContain('Question: How many retries?');
    expect(prompt).toContain('[1] Talk 1: Passage 1 text.\n[2] Talk 2: Retries stop after three attempts.');
    expect(prompt).toContain('Answer: Three retries.');
    expect(out).toMatchObject({
      strategy: 'faithfulness',
      score: 1,
      passed: true,
      verdict: 'pass',
      reasoning: 'The retry limit is in passage 2.',
    });
    expect(out.details).toMatchObject({ sourceCount: 2, provider: 'openai' });
  });

  it('still runs with zero sources, saying no passages were retrieved', async () => {
    mockJudge.mockResolvedValue('{"reasoning": "Asserts a fact with no passage.", "verdict": "fail"}');

    const out = await faithfulnessScorer.score(
      { question: 'How many retries?', response: 'Three.', expectedAnswers: [], sources: [] },
      0.7
    );

    expect(mockJudge.mock.calls[0][0]).toContain('Passages:\nNo passages were retrieved\nAnswer: Three.');
    expect(out.passed).toBe(false);
    expect(out.details).toMatchObject({ sourceCount: 0 });
  });

  it('cuts each snippet at 4,000 characters and lists at most 20 sources', () => {
    expect(MAX_SNIPPET_CHARS).toBe(4000);
    expect(MAX_SOURCES).toBe(20);
    const long = 'x'.repeat(MAX_SNIPPET_CHARS + 500);
    const text = formatPassages([source(1, long), ...Array.from({ length: 24 }, (_, i) => source(i + 2))]);

    const lines = text.split('\n');
    expect(lines).toHaveLength(20);
    expect(lines[0]).toBe(`[1] Talk 1: ${'x'.repeat(MAX_SNIPPET_CHARS)}`);
    expect(lines[19].startsWith('[20] Talk 20:')).toBe(true);
  });

  it('takes a "$" in an answer literally', async () => {
    mockJudge.mockResolvedValue('{"reasoning": "ok", "verdict": "pass"}');

    await faithfulnessScorer.score(
      { question: 'Price?', response: 'It costs $& and $1.', expectedAnswers: [], sources: [source(1)] },
      0.7
    );

    expect(mockJudge.mock.calls[0][0]).toContain('Answer: It costs $& and $1.');
  });

  it('throws when the judge fails twice', async () => {
    mockJudge.mockResolvedValue('not json');

    await expect(
      faithfulnessScorer.score({ question: 'q?', response: 'a', expectedAnswers: [], sources: [] }, 0.7)
    ).rejects.toThrow('faithfulness judge failed after one retry');
    expect(mockJudge).toHaveBeenCalledTimes(2);
  });
});
