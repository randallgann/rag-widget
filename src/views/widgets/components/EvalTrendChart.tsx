import React from 'react';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import { Heading } from '../../../components/heading';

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

  // Reverse: API returns DESC order, chart needs oldest-first
  const trendData = [...completedRuns].reverse().map((run) => {
    const passRate = run.totalScenarios > 0
      ? Math.round((run.passedCount / run.totalScenarios) * 100)
      : 0;
    const averageScore = Math.round(Number(run.averageScore || 0) * 100);
    const date = new Date(run.createdAt).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
    });

    return { date, passRate, averageScore };
  });

  return (
    <div className="bg-white dark:bg-zinc-900 rounded-lg border border-gray-200 dark:border-zinc-700 p-4 mb-6">
      <Heading level={3} className="mb-4">Quality Trends</Heading>
      <ResponsiveContainer width="100%" height={250}>
        <LineChart data={trendData} margin={{ top: 5, right: 30, left: 20, bottom: 5 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#374151" />
          <XAxis dataKey="date" stroke="#9CA3AF" fontSize={12} />
          <YAxis
            domain={[0, 100]}
            stroke="#9CA3AF"
            fontSize={12}
            tickFormatter={(v: number) => v + '%'}
          />
          <Tooltip
            contentStyle={{
              backgroundColor: '#1F2937',
              border: '1px solid #374151',
              borderRadius: '0.5rem',
              color: '#F3F4F6',
            }}
            formatter={(value: number | undefined) => (value ?? 0) + '%'}
          />
          <Legend />
          <Line
            type="monotone"
            dataKey="passRate"
            name="Pass Rate"
            stroke="#10B981"
            strokeWidth={2}
            dot={{ fill: '#10B981', r: 3 }}
          />
          <Line
            type="monotone"
            dataKey="averageScore"
            name="Avg Score"
            stroke="#3B82F6"
            strokeWidth={2}
            dot={{ fill: '#3B82F6', r: 3 }}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
};

export default EvalTrendChart;
