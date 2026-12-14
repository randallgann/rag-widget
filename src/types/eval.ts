export type ScoringStrategy = 'keyword' | 'semantic' | 'llm-judge' | 'faithfulness';

/**
 * One passage the widget retrieved for an answer, as widgetService.executeQuery returns it in
 * queryResult.sources. Stored uncut on every result row (EVAL_FIX_1 R5).
 */
export interface EvalSource {
  documentId: string;
  title: string;
  relevanceScore: number;
  snippet?: string;
  link?: string;
  contentId?: string;
  contentTitle?: string;
  contentUrl?: string;
  startSeconds?: number;
  endSeconds?: number;
}

export interface EvalSuiteAttributes {
  id: string;
  widgetId: string;
  name: string;
  description: string | null;
  judgePrompt: string | null;
  /** Share of a scenario's trials that must pass for the scenario to pass, 0..1 (EVAL_FIX_1 R6) */
  minPassRate: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface EvalScenarioAttributes {
  id: string;
  suiteId: string;
  question: string;
  expectedAnswers: string[];
  scoringStrategy: ScoringStrategy[];
  passThreshold: number;
  metadata: Record<string, any>;
  createdAt: Date;
  updatedAt: Date;
}

// For file-based scenarios (tagged with source)
// scoringStrategy accepts both single string and array from file input; normalize to array at load time
export interface FileScenario {
  question: string;
  expectedAnswers: string[];
  scoringStrategy: ScoringStrategy | ScoringStrategy[];
  passThreshold?: number;
  suite?: string;
  source: 'file';
  sourceFile: string;
}

// Unified scenario shape returned by API (DB or file)
export interface UnifiedScenario {
  id: string;
  suiteId: string;
  suiteName: string;
  question: string;
  expectedAnswers: string[];
  scoringStrategy: ScoringStrategy[];
  passThreshold: number;
  /** The suite's minimum pass rate across trials; 1.0 for file scenarios (EVAL_FIX_1 R6) */
  minPassRate: number;
  metadata: Record<string, any>;
  source: 'database' | 'file';
  sourceFile?: string;
  createdAt: Date;
  updatedAt: Date;
}

// ---------------------------------------------------------------------------
// Eval Run types
// ---------------------------------------------------------------------------

export type EvalRunStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
export type EvalRunResultStatus = 'pending' | 'running' | 'completed' | 'error' | 'skipped';

export interface EvalRunAttributes {
  id: string;
  widgetId: string;
  userId: string;
  status: EvalRunStatus;
  suiteIds: string[];
  /** How many times each scenario runs, 1..5 (EVAL_FIX_1 R6) */
  trials: number;
  totalScenarios: number;
  passedCount: number;
  failedCount: number;
  errorCount: number;
  averageScore: number | null;
  startedAt: Date | null;
  completedAt: Date | null;
  durationMs: number | null;
  errorMessage: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface EvalRunResultAttributes {
  id: string;
  runId: string;
  scenarioId: string;
  suiteId: string | null;
  question: string;
  expectedAnswers: string[];
  actualResponse: string | null;
  score: number | null;
  passed: boolean | null;
  scoringStrategy: string[];
  strategyResults: Record<string, any>[];
  /** The passages retrieved for this answer, uncut (EVAL_FIX_1 R5) */
  sources: EvalSource[];
  /** Which trial of the scenario this row is, 1..N (EVAL_FIX_1 R6) */
  trial: number;
  status: EvalRunResultStatus;
  errorMessage: string | null;
  durationMs: number | null;
  createdAt: Date;
}

// ---------------------------------------------------------------------------
// Eval Run Summary (shared frontend type)
// ---------------------------------------------------------------------------

/**
 * Summary shape returned by the API for eval run listings and consumed by
 * all dashboard components (EvalTab, EvalRunList, EvalTrendChart).
 *
 * All fields are required. averageScore is normalized from the PostgreSQL
 * NUMERIC(5,4) string representation to a JavaScript number at the API
 * boundary so frontend components never need defensive Number() casts.
 */
export interface EvalRunSummary {
  id: string;
  widgetId: string;
  status: string;
  totalScenarios: number;
  passedCount: number;
  failedCount: number;
  errorCount: number;
  averageScore: number | null;
  /** Trials per scenario (EVAL_FIX_1 R6); counts above are per scenario, not per trial */
  trials: number;
  durationMs: number | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}
