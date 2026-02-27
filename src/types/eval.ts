export type ScoringStrategy = 'keyword' | 'semantic' | 'llm-judge';

export interface EvalSuiteAttributes {
  id: string;
  widgetId: string;
  name: string;
  description: string | null;
  judgePrompt?: string;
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
  status: EvalRunResultStatus;
  errorMessage: string | null;
  durationMs: number | null;
  createdAt: Date;
}
