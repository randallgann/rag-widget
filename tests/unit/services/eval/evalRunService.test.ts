import { describe, it, expect, beforeEach, jest } from '@jest/globals';

// Create mock functions before mocks
const mockEvalRunFindAll = jest.fn<any>();
const mockEvalRunUpdate = jest.fn<any>();
const mockEvalRunResultFindAll = jest.fn<any>();
const mockEvalRunResultUpdate = jest.fn<any>();

// Mock all dependencies BEFORE importing the service
jest.mock('@/config/db', () => ({
  __esModule: true,
  default: {
    define: jest.fn().mockReturnValue({}),
    sync: jest.fn(),
    authenticate: jest.fn(),
    models: {}
  }
}));

jest.mock('@/config/logger', () => ({
  __esModule: true,
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }
}));

jest.mock('@/db/models/EvalRun', () => ({
  __esModule: true,
  default: {
    findAll: mockEvalRunFindAll,
    update: mockEvalRunUpdate,
    create: jest.fn(),
    findByPk: jest.fn(),
    destroy: jest.fn(),
  }
}));

jest.mock('@/db/models/EvalRunResult', () => ({
  __esModule: true,
  default: {
    findAll: mockEvalRunResultFindAll,
    update: mockEvalRunResultUpdate,
  }
}));

// Recovery reads suites' min_pass_rate through evalSuiteService (EVAL_FIX_1 R12b).
const mockEvalSuiteFindAll = jest.fn<() => Promise<unknown>>();
jest.mock('@/db/models/EvalSuite', () => ({
  __esModule: true,
  default: {
    findAll: mockEvalSuiteFindAll,
  }
}));

// Now import after mocks are set up
import { evalRunService } from '@/services/eval/evalRunService';

// One row per scenario at trial 1 (the pre-trials shape): each fixture row gets its own scenario id.
const withIds = <T extends object>(rows: T[]) =>
  rows.map((row, i) => ({ scenarioId: `scenario-${i + 1}`, suiteId: null, trial: 1, score: null, ...row }));

describe('recoverStuckRuns', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockEvalSuiteFindAll.mockResolvedValue([]);
  });

  it('should return empty array when no stuck runs exist', async () => {
    mockEvalRunFindAll.mockResolvedValue([]);

    const result = await evalRunService.recoverStuckRuns();

    expect(result).toEqual([]);
    expect(mockEvalRunUpdate).not.toHaveBeenCalled();
    expect(mockEvalRunResultUpdate).not.toHaveBeenCalled();
  });

  it('should recover a running run with mixed result statuses', async () => {
    const mockRun = { id: 'run-1', status: 'running', totalScenarios: 5 };
    mockEvalRunFindAll.mockResolvedValue([mockRun]);

    const mockResults = withIds([
      { status: 'completed', passed: true },
      { status: 'completed', passed: true },
      { status: 'completed', passed: false },
      { status: 'error', passed: null },
      { status: 'pending', passed: null },
    ]);
    // Called twice: once in recoverStuckRuns for counts, once in recoverSingleRun
    mockEvalRunResultFindAll
      .mockResolvedValueOnce(mockResults)  // recoverStuckRuns pre-count
      .mockResolvedValueOnce(mockResults); // recoverSingleRun

    mockEvalRunResultUpdate.mockResolvedValue([1]);
    mockEvalRunUpdate.mockResolvedValue([1]);

    const result = await evalRunService.recoverStuckRuns();

    // Verify return shape
    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({
      runId: 'run-1',
      previousStatus: 'running',
      totalScenarios: 5,
      completedCount: 3,
      skippedCount: 1,
    });

    // Verify orphaned results marked as skipped
    expect(mockEvalRunResultUpdate).toHaveBeenCalledWith(
      {
        status: 'skipped',
        errorMessage: 'Skipped due to service restart',
      },
      expect.objectContaining({
        where: expect.objectContaining({
          runId: 'run-1',
        }),
      })
    );

    // Verify run updated with failed status and recalculated counts
    expect(mockEvalRunUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'failed',
        passedCount: 2,
        failedCount: 1,
        errorCount: 1,
      }),
      { where: { id: 'run-1' } }
    );

    // Verify error message content
    const updateCall = mockEvalRunUpdate.mock.calls[0][0] as any;
    expect(updateCall.errorMessage).toContain('Run was in progress');
    expect(updateCall.errorMessage).toContain('3 of 5 scenarios completed');
    expect(updateCall.errorMessage).toContain('1 scenarios skipped');
  });

  it('should recover a pending run with zero completion message', async () => {
    const mockRun = { id: 'run-2', status: 'pending', totalScenarios: 10 };
    mockEvalRunFindAll.mockResolvedValue([mockRun]);

    const mockResults = withIds(Array.from({ length: 10 }, () => ({
      status: 'pending',
      passed: null,
    })));
    mockEvalRunResultFindAll
      .mockResolvedValueOnce(mockResults)
      .mockResolvedValueOnce(mockResults);

    mockEvalRunResultUpdate.mockResolvedValue([10]);
    mockEvalRunUpdate.mockResolvedValue([1]);

    const result = await evalRunService.recoverStuckRuns();

    expect(result).toHaveLength(1);

    // Verify error message for pending run
    const updateCall = mockEvalRunUpdate.mock.calls[0][0] as any;
    expect(updateCall.errorMessage).toContain('Run was queued');
    expect(updateCall.errorMessage).toContain('0 of 10 scenarios were evaluated');
    expect(updateCall.errorMessage).toContain('10 scenarios skipped');

    // Verify all 10 orphaned results were targeted for skipping
    expect(mockEvalRunResultUpdate).toHaveBeenCalled();
  });

  it('should handle pending run with no result rows', async () => {
    const mockRun = { id: 'run-3', status: 'pending', totalScenarios: 8 };
    mockEvalRunFindAll.mockResolvedValue([mockRun]);

    // No results created yet
    mockEvalRunResultFindAll
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);

    mockEvalRunUpdate.mockResolvedValue([1]);

    const result = await evalRunService.recoverStuckRuns();

    // Falls back to run.totalScenarios
    expect(result).toHaveLength(1);
    expect(result[0].totalScenarios).toBe(8);

    // EvalRunResult.update should NOT be called (orphanedCount is 0)
    expect(mockEvalRunResultUpdate).not.toHaveBeenCalled();

    // Verify error message uses totalScenarios from run
    const updateCall = mockEvalRunUpdate.mock.calls[0][0] as any;
    expect(updateCall.errorMessage).toContain('0 of 8 scenarios were evaluated');
  });

  it('should recover multiple stuck runs independently', async () => {
    const mockRunning = { id: 'run-a', status: 'running', totalScenarios: 3 };
    const mockPending = { id: 'run-b', status: 'pending', totalScenarios: 5 };
    mockEvalRunFindAll.mockResolvedValue([mockRunning, mockPending]);

    // Results for run-a (recoverStuckRuns pre-count then recoverSingleRun)
    const runAResults = withIds([
      { status: 'completed', passed: true },
      { status: 'running', passed: null },
      { status: 'pending', passed: null },
    ]);
    // Results for run-b
    const runBResults = withIds([
      { status: 'pending', passed: null },
      { status: 'pending', passed: null },
    ]);

    mockEvalRunResultFindAll
      .mockResolvedValueOnce(runAResults)  // pre-count run-a
      .mockResolvedValueOnce(runAResults)  // recoverSingleRun run-a
      .mockResolvedValueOnce(runBResults)  // pre-count run-b
      .mockResolvedValueOnce(runBResults); // recoverSingleRun run-b

    mockEvalRunResultUpdate.mockResolvedValue([1]);
    mockEvalRunUpdate.mockResolvedValue([1]);

    const result = await evalRunService.recoverStuckRuns();

    expect(result).toHaveLength(2);
    expect(result[0].runId).toBe('run-a');
    expect(result[0].previousStatus).toBe('running');
    expect(result[1].runId).toBe('run-b');
    expect(result[1].previousStatus).toBe('pending');

    // Each run got its own independent error message
    const firstRunUpdate = mockEvalRunUpdate.mock.calls[0][0] as any;
    const secondRunUpdate = mockEvalRunUpdate.mock.calls[1][0] as any;
    expect(firstRunUpdate.errorMessage).toContain('Run was in progress');
    expect(secondRunUpdate.errorMessage).toContain('Run was queued');
  });

  it('should not modify completed or error results', async () => {
    const mockRun = { id: 'run-x', status: 'running', totalScenarios: 5 };
    mockEvalRunFindAll.mockResolvedValue([mockRun]);

    const mockResults = withIds([
      { status: 'completed', passed: true },
      { status: 'completed', passed: false },
      { status: 'error', passed: null },
      { status: 'running', passed: null },
      { status: 'running', passed: null },
    ]);
    mockEvalRunResultFindAll
      .mockResolvedValueOnce(mockResults)
      .mockResolvedValueOnce(mockResults);

    mockEvalRunResultUpdate.mockResolvedValue([2]);
    mockEvalRunUpdate.mockResolvedValue([1]);

    await evalRunService.recoverStuckRuns();

    // Verify EvalRunResult.update was called with correct where clause
    // that only targets 'pending' and 'running' statuses (not 'completed' or 'error')
    expect(mockEvalRunResultUpdate).toHaveBeenCalledWith(
      {
        status: 'skipped',
        errorMessage: 'Skipped due to service restart',
      },
      expect.objectContaining({
        where: expect.objectContaining({
          runId: 'run-x',
        }),
      })
    );

    // Verify the where clause status filter uses Op.in
    const resultUpdateCall = mockEvalRunResultUpdate.mock.calls[0] as any[];
    const whereClause = resultUpdateCall[1].where;
    const statusFilter = whereClause.status;
    // Op.in creates a Symbol-keyed object; use Reflect.ownKeys to access it
    const symbolKeys = Reflect.ownKeys(statusFilter).filter(k => typeof k === 'symbol');
    expect(symbolKeys).toHaveLength(1);
    const statusValues = statusFilter[symbolKeys[0] as symbol];
    expect(statusValues).toEqual(['pending', 'running']);
  });

  it('counts scenarios, not rows, when a run has trials (EVAL_FIX_1 R6, R12b)', async () => {
    const suiteId = '11111111-2222-4333-8444-555555555555';
    const mockRun = { id: 'run-t', status: 'running', totalScenarios: 3 };
    mockEvalRunFindAll.mockResolvedValue([mockRun]);
    mockEvalSuiteFindAll.mockResolvedValue([{ id: suiteId, minPassRate: '0.50' }]);

    const row = (scenarioId: string, trial: number, status: string, passed: boolean | null) =>
      ({ scenarioId, suiteId, trial, status, passed, score: passed === null ? null : passed ? 1 : 0 });
    const mockResults = [
      // A: 1 of 2 trials passed, min pass rate 0.50 -> passed
      row('A', 1, 'completed', true), row('A', 2, 'completed', false),
      // B: 0 of 2 passed -> failed
      row('B', 1, 'completed', false), row('B', 2, 'completed', false),
      // C: one trial errored -> error; D: one trial unfinished -> neither
      row('C', 1, 'completed', true), row('C', 2, 'error', null),
      row('D', 1, 'completed', true), row('D', 2, 'running', null),
    ];
    mockEvalRunResultFindAll
      .mockResolvedValueOnce(mockResults)
      .mockResolvedValueOnce(mockResults);
    mockEvalRunResultUpdate.mockResolvedValue([1]);
    mockEvalRunUpdate.mockResolvedValue([1]);

    await evalRunService.recoverStuckRuns();

    expect(mockEvalRunUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failed', passedCount: 1, failedCount: 1, errorCount: 1 }),
      { where: { id: 'run-t' } }
    );
  });
});
