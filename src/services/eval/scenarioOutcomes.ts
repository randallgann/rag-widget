/**
 * Per-scenario outcomes from result rows (EVAL_FIX_1 R6, R12b): one function shared by the runner's
 * finalize step and crash recovery, so both count scenarios the same way.
 *
 * A run stores one row per scenario per trial. For each scenario:
 * - any trial in 'error' makes the scenario an error (its pass rate is undefined);
 * - otherwise, if any trial has not completed (pending, running, skipped), the scenario is incomplete
 *   and is counted as neither passed, failed nor error;
 * - otherwise rate = passes / trials, and the scenario passes when rate >= its minimum pass rate.
 * averageScore is the mean over graded scenarios of the mean of their trials' scores.
 */

export interface OutcomeRow {
  scenarioId: string;
  status: string;
  passed: boolean | null;
  score: number | string | null;
}

export type ScenarioOutcome = 'passed' | 'failed' | 'error' | 'incomplete';

export interface ScenarioSummary {
  scenarioId: string;
  outcome: ScenarioOutcome;
  trials: number;
  passes: number;
  /** passes / trials, or null when the scenario errored or is incomplete */
  passRate: number | null;
  /** mean of the trials' scores, or null when the scenario errored or is incomplete */
  meanScore: number | null;
}

export interface RunCounts {
  totalScenarios: number;
  passedCount: number;
  failedCount: number;
  errorCount: number;
  averageScore: number | null;
  scenarios: ScenarioSummary[];
}

/** Float tolerance for the rounded rate against a NUMERIC(3,2) minimum. */
const RATE_EPSILON = 1e-9;

const round4 = (n: number) => Math.round(n * 10000) / 10000;

/**
 * Summarize result rows per scenario.
 * @param rows - every result row of the run
 * @param minPassRateFor - the minimum pass rate for a scenario id (1.0 when unknown)
 */
export function summarizeScenarios(
  rows: OutcomeRow[],
  minPassRateFor: (scenarioId: string) => number
): RunCounts {
  const byScenario = new Map<string, OutcomeRow[]>();
  for (const row of rows) {
    const list = byScenario.get(row.scenarioId);
    if (list) {
      list.push(row);
    } else {
      byScenario.set(row.scenarioId, [row]);
    }
  }

  const scenarios: ScenarioSummary[] = [];
  let passedCount = 0;
  let failedCount = 0;
  let errorCount = 0;
  let scoreSum = 0;
  let scoredCount = 0;

  for (const [scenarioId, trials] of byScenario) {
    const passes = trials.filter(t => t.status === 'completed' && t.passed === true).length;
    let outcome: ScenarioOutcome;
    let passRate: number | null = null;
    let meanScore: number | null = null;

    if (trials.some(t => t.status === 'error')) {
      outcome = 'error';
      errorCount++;
    } else if (trials.some(t => t.status !== 'completed')) {
      outcome = 'incomplete';
    } else {
      passRate = passes / trials.length;
      const scores = trials.filter(t => t.score !== null).map(t => Number(t.score));
      meanScore = scores.length > 0 ? round4(scores.reduce((a, b) => a + b, 0) / scores.length) : null;
      // min_pass_rate is NUMERIC(3,2), so compare the rate at the same precision: 2 of 3 trials is
      // 0.67 and meets a 67% minimum, which the exact 0.6667 would not.
      const comparableRate = Math.round(passRate * 100) / 100;
      if (comparableRate + RATE_EPSILON >= minPassRateFor(scenarioId)) {
        outcome = 'passed';
        passedCount++;
      } else {
        outcome = 'failed';
        failedCount++;
      }
      if (meanScore !== null) {
        scoreSum += meanScore;
        scoredCount++;
      }
    }

    scenarios.push({ scenarioId, outcome, trials: trials.length, passes, passRate, meanScore });
  }

  return {
    totalScenarios: byScenario.size,
    passedCount,
    failedCount,
    errorCount,
    averageScore: scoredCount > 0 ? round4(scoreSum / scoredCount) : null,
    scenarios,
  };
}
