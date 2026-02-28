import React from 'react';

export interface EvalRunSummary {
  id: string;
  widgetId?: string;
  status: string;
  totalScenarios: number;
  passedCount: number;
  failedCount: number;
  errorCount: number;
  averageScore: number | string | null;
  durationMs: number | null;
  startedAt?: string | null;
  completedAt: string | null;
  createdAt: string;
}

interface EvalRunListProps {
  runs: EvalRunSummary[];
  isLoading: boolean;
  selectedRunId: string | null;
  onSelectRun: (runId: string | null) => void;
}

export const EvalRunList: React.FC<EvalRunListProps> = ({ runs, isLoading }) => {
  if (isLoading) {
    return <div className="text-gray-500 dark:text-zinc-400 text-sm">Loading...</div>;
  }

  if (runs.length === 0) {
    return <div className="text-center text-gray-500 dark:text-zinc-400 py-8">No eval runs yet.</div>;
  }

  return <div>Run list placeholder - will be replaced in Task 2</div>;
};

export default EvalRunList;
