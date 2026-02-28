import React from 'react';

export interface EvalRunSummary {
  id: string;
  status: string;
  totalScenarios: number;
  passedCount: number;
  failedCount: number;
  errorCount: number;
  averageScore: number | string | null;
  durationMs: number | null;
  completedAt: string | null;
  createdAt: string;
}

interface EvalTrendChartProps {
  runs: EvalRunSummary[];
}

export const EvalTrendChart: React.FC<EvalTrendChartProps> = ({ runs }) => {
  const completedRuns = runs.filter(r => r.status === 'completed');

  if (completedRuns.length < 2) {
    return null;
  }

  return <div>Trend chart placeholder - will be replaced in Task 2</div>;
};

export default EvalTrendChart;
