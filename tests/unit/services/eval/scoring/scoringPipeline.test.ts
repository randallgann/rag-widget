import { describe, it, expect, beforeEach, jest } from '@jest/globals';

// EVAL_FIX_1 R2: a scenario passes only if every strategy passes; a strategy that cannot grade is an
// error, not a 0; the mean is kept as a display figure.

// A loosely typed async mock, without `any`.
type AsyncMock = (...args: unknown[]) => Promise<unknown>;
const mockKeyword = jest.fn<AsyncMock>();
const mockSemantic = jest.fn<AsyncMock>();
const mockJudge = jest.fn<AsyncMock>();
const mockFaithfulness = jest.fn<AsyncMock>();

jest.mock('@/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@/services/eval/scoring/keywordScorer', () => ({
  __esModule: true,
  keywordScorer: { name: 'keyword', score: mockKeyword },
}));
jest.mock('@/services/eval/scoring/semanticScorer', () => ({
  __esModule: true,
  semanticScorer: { name: 'semantic', score: mockSemantic },
}));
jest.mock('@/services/eval/scoring/llmJudgeScorer', () => ({
  __esModule: true,
  llmJudgeScorer: { name: 'llm-judge', score: mockJudge },
}));
jest.mock('@/services/eval/scoring/faithfulnessScorer', () => ({
  __esModule: true,
  faithfulnessScorer: { name: 'faithfulness', score: mockFaithfulness },
}));

import { runScoring, scorerRegistry } from '@/services/eval/scoring/scoringPipeline';
import { ScoringStrategy } from '@/types/eval';

const result = (strategy: string, score: number, passed: boolean, verdict: 'pass' | 'fail' | null = null) => ({
  strategy, score, passed, verdict, reasoning: verdict ? `${strategy} reasoning` : null, duration_ms: 1, details: {},
});

const input = { response: 'The answer', expectedAnswers: ['The answer'], question: 'What is it?' };

describe('runScoring (EVAL_FIX_1 R2)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('registers faithfulness as the fourth strategy', () => {
    expect(Object.keys(scorerRegistry).sort()).toEqual(['faithfulness', 'keyword', 'llm-judge', 'semantic']);
  });

  it('passes only when every strategy passes, whatever the mean', async () => {
    // keyword 0.95 passes, judge fails: the mean is 0.475 but the point is the AND
    mockKeyword.mockResolvedValue(result('keyword', 0.95, true));
    mockJudge.mockResolvedValue(result('llm-judge', 0, false, 'fail'));

    const out = await runScoring(input, ['keyword', 'llm-judge'], 0.4);

    expect(out.passed).toBe(false);
    expect(out.compositeScore).toBeCloseTo(0.475);
    expect(out.errored).toEqual([]);
    expect(out.strategies.map(s => s.strategy)).toEqual(['keyword', 'llm-judge']);
  });

  it('fails a scenario whose mean would have cleared the threshold (the old average rule)', async () => {
    mockKeyword.mockResolvedValue(result('keyword', 1, true));
    mockSemantic.mockResolvedValue(result('semantic', 1, true));
    mockFaithfulness.mockResolvedValue(result('faithfulness', 0, false, 'fail'));

    const out = await runScoring(input, ['keyword', 'semantic', 'faithfulness'], 0.6);

    expect(out.compositeScore).toBeCloseTo(2 / 3);
    expect(out.passed).toBe(false);
  });

  it('passes when every strategy passes, and reports the mean', async () => {
    mockKeyword.mockResolvedValue(result('keyword', 0.8, true));
    mockJudge.mockResolvedValue(result('llm-judge', 1, true, 'pass'));

    const out = await runScoring(input, ['keyword', 'llm-judge'], 0.7);

    expect(out.passed).toBe(true);
    expect(out.compositeScore).toBeCloseTo(0.9);
  });

  it('reports a thrown strategy as errored, keeps the graded ones, and never passes', async () => {
    mockKeyword.mockResolvedValue(result('keyword', 1, true));
    mockJudge.mockRejectedValue(new Error('llm-judge judge failed after one retry: timeout'));

    const out = await runScoring(input, ['keyword', 'llm-judge'], 0.7);

    expect(out.errored).toEqual([{ strategy: 'llm-judge', error: 'llm-judge judge failed after one retry: timeout' }]);
    expect(out.strategies.map(s => s.strategy)).toEqual(['keyword']);
    expect(out.passed).toBe(false);
    expect(out).not.toHaveProperty('partial');
  });

  it('rejects an empty or unknown strategy list', async () => {
    await expect(runScoring(input, [], 0.7)).rejects.toThrow('At least one scoring strategy is required');
    await expect(runScoring(input, ['nope' as unknown as ScoringStrategy], 0.7)).rejects.toThrow('Unknown scoring strategy');
  });
});
