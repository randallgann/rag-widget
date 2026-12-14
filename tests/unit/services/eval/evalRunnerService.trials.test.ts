import { describe, it, expect, beforeEach, jest } from '@jest/globals';

// EVAL_FIX_1 R6 (+R2, R5, R12a): rows per trial, per-scenario pass rate against the suite's
// min_pass_rate, an error on any trial makes the scenario an error, counts are scenarios, sources are
// stored on every row, and a grading error is not retried as a scenario.

const mockUpdateStatus = jest.fn<AsyncMock>();
const mockGetRunById = jest.fn<AsyncMock>();
const mockUpdateSummary = jest.fn<AsyncMock>();
const mockGetAllForWidget = jest.fn<AsyncMock>();
const mockRunScoring = jest.fn<AsyncMock>();
const mockCreateSession = jest.fn<AsyncMock>();
const mockExecuteQuery = jest.fn<AsyncMock>();
const mockWidgetFindByPk = jest.fn<AsyncMock>();

// In-memory result rows standing in for eval_run_results
type Row = Record<string, unknown> & { id: string; scenarioId?: string; trial?: number; strategyResults?: Array<{ strategy: string }> };
let rows: Row[] = [];
const mockCreateResult = jest.fn<AsyncMock>(async (...args: unknown[]) => {
  const data = args[0] as Record<string, unknown>;
  const row: Row = { id: `row-${rows.length + 1}`, status: 'pending', passed: null, score: null, ...data };
  rows.push(row);
  return row;
});
const mockUpdateResult = jest.fn<AsyncMock>(async (...args: unknown[]) => {
  const [id, updates] = args as [string, Record<string, unknown>];
  Object.assign(rows.find(r => r.id === id) as object, updates);
});
const mockGetResultsByRunId = jest.fn<AsyncMock>(async () => rows);

jest.mock('@/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@/config/environment', () => ({
  __esModule: true,
  config: { kernelApi: { baseUrl: 'http://chat-copilot.test' } },
}));
jest.mock('@/services/eval/evalRunService', () => ({
  __esModule: true,
  evalRunService: { updateStatus: mockUpdateStatus, getRunById: mockGetRunById, updateSummary: mockUpdateSummary },
}));
jest.mock('@/services/eval/evalRunResultService', () => ({
  __esModule: true,
  evalRunResultService: {
    createResult: mockCreateResult,
    updateResult: mockUpdateResult,
    getResultsByRunId: mockGetResultsByRunId,
  },
}));
jest.mock('@/services/eval/evalScenarioService', () => ({
  __esModule: true,
  evalScenarioService: { getAllForWidget: mockGetAllForWidget },
}));
jest.mock('@/services/eval/scoring/scoringPipeline', () => ({
  __esModule: true,
  runScoring: mockRunScoring,
}));
jest.mock('@/services/widget/widgetService', () => ({
  __esModule: true,
  widgetService: { createSession: mockCreateSession, executeQuery: mockExecuteQuery },
}));
jest.mock('@/db/models/Widget', () => ({
  __esModule: true,
  default: { findByPk: mockWidgetFindByPk },
}));

import { evalRunnerService } from '@/services/eval/evalRunnerService';
import { summarizeScenarios } from '@/services/eval/scenarioOutcomes';

// A loosely typed async mock, without `any`.
type AsyncMock = (...args: unknown[]) => Promise<unknown>;

const SUITE = 'suite-1';
const scenario = (id: string, minPassRate: number, strategies: string[] = ['llm-judge']) => ({
  id, suiteId: SUITE, suiteName: 'S', question: `Question ${id}?`, expectedAnswers: ['x'],
  scoringStrategy: strategies, passThreshold: 0.7, minPassRate, metadata: {}, source: 'database',
  createdAt: new Date(), updatedAt: new Date(),
});
const graded = (passed: boolean, score = passed ? 1 : 0) => ({
  compositeScore: score, passed, errored: [], duration_ms: 1,
  strategies: [{ strategy: 'llm-judge', score, passed, verdict: passed ? 'pass' : 'fail', reasoning: 'r', duration_ms: 1, details: {} }],
});
const SOURCES = [{ documentId: 'content_a_001', title: 'Talk A', relevanceScore: 0.9, snippet: 'Retries stop after three attempts.' }];

/** Queue runScoring outcomes in call order: true/false for a verdict, 'error' for a grading error. */
function scoreSequence(outcomes: Array<boolean | 'error'>) {
  for (const outcome of outcomes) {
    if (outcome === 'error') {
      mockRunScoring.mockResolvedValueOnce({
        compositeScore: 1, passed: false, duration_ms: 1,
        strategies: [{ strategy: 'keyword', score: 1, passed: true, verdict: null, reasoning: null, duration_ms: 1, details: {} }],
        errored: [{ strategy: 'llm-judge', error: 'llm-judge judge failed after one retry: 500' }],
      });
    } else {
      mockRunScoring.mockResolvedValueOnce(graded(outcome));
    }
  }
}

async function run(trials: number, scenarios: Array<ReturnType<typeof scenario>>) {
  mockGetRunById.mockResolvedValue({ id: 'run-1', status: 'running', suiteIds: [SUITE], trials });
  mockGetAllForWidget.mockResolvedValue(scenarios);
  await evalRunnerService.executeRun('run-1', 'user-1', 'widget-1');
  return mockUpdateSummary.mock.calls[mockUpdateSummary.mock.calls.length - 1][1] as Record<string, unknown>;
}

describe('evalRunnerService trials (EVAL_FIX_1 R6)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRunScoring.mockReset();
    rows = [];
    process.env.EVAL_DELAY_MS = '0';
    mockWidgetFindByPk.mockResolvedValue({ id: 'widget-1', qdrantCollectionStatus: 'created' });
    mockCreateSession.mockResolvedValue({ id: 'session-1' });
    mockExecuteQuery.mockResolvedValue({ answer: 'Three attempts.', sources: SOURCES });
  });

  it('creates one row per scenario per trial, trial 1..N, each with its own session', async () => {
    scoreSequence([true, true, true, true, true, true]);

    await run(3, [scenario('A', 1), scenario('B', 1)]);

    expect(rows.map(r => `${r.scenarioId}:${r.trial}`)).toEqual(['A:1', 'A:2', 'A:3', 'B:1', 'B:2', 'B:3']);
    expect(mockCreateSession).toHaveBeenCalledTimes(6);
    expect(mockExecuteQuery).toHaveBeenCalledTimes(6);
  });

  it('stores the retrieved sources on every row and passes them to scoring', async () => {
    scoreSequence([true]);

    await run(1, [scenario('A', 1)]);

    expect(rows[0].sources).toEqual(SOURCES);
    expect(mockRunScoring.mock.calls[0][0]).toMatchObject({ sources: SOURCES, response: 'Three attempts.' });
  });

  it('passes a scenario when its pass rate reaches the suite minimum, and counts scenarios', async () => {
    // A: 2/3 against 0.67 -> passed; B: 1/3 against 0.67 -> failed; C: 1/3 against 0.30 -> passed
    scoreSequence([true, true, false, true, false, false, false, true, false]);

    const summary = await run(3, [scenario('A', 0.67), scenario('B', 0.67), scenario('C', 0.3)]);

    expect(summary).toMatchObject({ totalScenarios: 3, passedCount: 2, failedCount: 1, errorCount: 0 });
  });

  it('with the default minimum (1.00) every trial must pass', async () => {
    scoreSequence([true, true, false]);

    const summary = await run(3, [scenario('A', 1)]);

    expect(summary).toMatchObject({ totalScenarios: 1, passedCount: 0, failedCount: 1 });
  });

  it('makes the scenario an error if any trial errors, keeping the graded strategies', async () => {
    scoreSequence([true, 'error', true, true, true, true]);

    const summary = await run(3, [scenario('A', 0.3, ['keyword', 'llm-judge']), scenario('B', 1)]);

    expect(summary).toMatchObject({ totalScenarios: 2, passedCount: 1, failedCount: 0, errorCount: 1 });
    const errored = rows.find(r => r.scenarioId === 'A' && r.trial === 2) as Row;
    expect(errored.status).toBe('error');
    expect(errored.errorMessage).toContain('llm-judge');
    expect((errored.strategyResults || []).map(s => s.strategy)).toEqual(['keyword']);
    expect(errored.passed).toBeNull();
    expect(errored.sources).toEqual(SOURCES);
  });

  it('does not re-run a scenario for a grading error (the judge already retried, R12a)', async () => {
    scoreSequence(['error']);

    await run(1, [scenario('A', 1)]);

    expect(mockExecuteQuery).toHaveBeenCalledTimes(1);
    expect(mockRunScoring).toHaveBeenCalledTimes(1);
  });

  it('averageScore is the mean over scenarios of their trials mean, errors excluded', async () => {
    // A trials 1, 0, 1 -> 0.6667; B trials 1, 1, 1 -> 1; C errors
    scoreSequence([true, false, true, true, true, true, 'error', true, true]);

    const summary = await run(3, [scenario('A', 0.5), scenario('B', 1), scenario('C', 1)]);

    expect(summary.averageScore).toBeCloseTo((0.6667 + 1) / 2, 4);
  });
});

describe('summarizeScenarios', () => {
  it('compares a 2/3 rate with a NUMERIC(3,2) minimum of 0.67 as a pass', () => {
    const r = (passed: boolean) => ({ scenarioId: 'A', status: 'completed', passed, score: passed ? 1 : 0 });
    const out = summarizeScenarios([r(true), r(true), r(false)], () => 0.67);
    expect(out.scenarios[0]).toMatchObject({ outcome: 'passed', passes: 2, trials: 3 });
    // R13: the reported rate is the rounded value that was compared
    expect(out.scenarios[0].passRate).toBe(0.67);
  });

  it('leaves a scenario with an unfinished trial as incomplete, counted nowhere', () => {
    const out = summarizeScenarios(
      [
        { scenarioId: 'A', status: 'completed', passed: true, score: 1 },
        { scenarioId: 'A', status: 'skipped', passed: null, score: null },
      ],
      () => 1
    );
    expect(out).toMatchObject({ totalScenarios: 1, passedCount: 0, failedCount: 0, errorCount: 0, averageScore: null });
    expect(out.scenarios[0].outcome).toBe('incomplete');
  });

  it('reads NUMERIC scores that arrive as strings', () => {
    const out = summarizeScenarios([{ scenarioId: 'A', status: 'completed', passed: true, score: '0.7500' }], () => 1);
    expect(out.averageScore).toBe(0.75);
  });
});
