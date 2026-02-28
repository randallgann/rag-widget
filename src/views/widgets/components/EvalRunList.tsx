import React from 'react';
import { Table, TableHead, TableBody, TableRow, TableHeader, TableCell } from '../../../components/table';
import { Badge } from '../../../components/badge';
import { Heading } from '../../../components/heading';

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

const statusColorMap: Record<string, 'green' | 'blue' | 'yellow' | 'red' | 'zinc'> = {
  completed: 'green',
  running: 'blue',
  pending: 'yellow',
  failed: 'red',
  cancelled: 'zinc',
};

function formatDuration(ms: number): string {
  if (ms < 60000) {
    return `${Math.round(ms / 1000)}s`;
  }
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
}

export const EvalRunList: React.FC<EvalRunListProps> = ({ runs, isLoading, selectedRunId, onSelectRun }) => {
  if (isLoading) {
    return (
      <div className="text-gray-500 dark:text-zinc-400 text-sm py-4">Loading...</div>
    );
  }

  if (runs.length === 0) {
    return (
      <div className="text-center text-gray-500 dark:text-zinc-400 py-8">
        No eval runs yet.
      </div>
    );
  }

  return (
    <div>
      <Heading level={3} className="mb-3">Eval Runs</Heading>
      <Table>
        <TableHead>
          <TableRow>
            <TableHeader>Date</TableHeader>
            <TableHeader>Status</TableHeader>
            <TableHeader>Scenarios</TableHeader>
            <TableHeader>Pass Rate</TableHeader>
            <TableHeader>Avg Score</TableHeader>
            <TableHeader>Duration</TableHeader>
          </TableRow>
        </TableHead>
        <TableBody>
          {runs.map((run) => {
            const passRate = run.totalScenarios > 0
              ? Math.round((run.passedCount / run.totalScenarios) * 100)
              : 0;

            const passRateColor = passRate >= 80
              ? 'text-green-600 dark:text-green-400'
              : passRate >= 50
                ? 'text-yellow-600 dark:text-yellow-400'
                : 'text-red-600 dark:text-red-400';

            const avgScoreDisplay = run.averageScore !== null && run.averageScore !== undefined
              ? (Number(run.averageScore) * 100).toFixed(1) + '%'
              : '--';

            const durationDisplay = run.durationMs !== null && run.durationMs !== undefined
              ? formatDuration(run.durationMs)
              : '--';

            const isSelected = run.id === selectedRunId;

            return (
              <TableRow
                key={run.id}
                className={`cursor-pointer hover:bg-gray-50 dark:hover:bg-zinc-800 ${
                  isSelected ? 'bg-blue-50 dark:bg-blue-900/20' : ''
                }`}
                onClick={() => onSelectRun(isSelected ? null : run.id)}
              >
                <TableCell>
                  <div className="text-sm">
                    {new Date(run.createdAt).toLocaleDateString(undefined, {
                      month: 'short',
                      day: 'numeric',
                      year: 'numeric',
                    })}
                  </div>
                  <div className="text-xs text-gray-500 dark:text-zinc-500">
                    {new Date(run.createdAt).toLocaleTimeString(undefined, {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </div>
                </TableCell>
                <TableCell>
                  <Badge color={statusColorMap[run.status] || 'zinc'}>
                    {run.status}
                  </Badge>
                </TableCell>
                <TableCell>{run.totalScenarios}</TableCell>
                <TableCell>
                  <span className={passRateColor}>{passRate}%</span>
                </TableCell>
                <TableCell>{avgScoreDisplay}</TableCell>
                <TableCell>{durationDisplay}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
};

export default EvalRunList;
