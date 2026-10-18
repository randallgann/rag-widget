import React from 'react';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer
} from 'recharts';
import { TelemetryTimeSeriesPoint } from '../../../types/telemetry';

interface RTTTimeSeriesChartProps {
  data: TelemetryTimeSeriesPoint[];
}

export const RTTTimeSeriesChart: React.FC<RTTTimeSeriesChartProps> = ({ data }) => {
  if (!data || data.length === 0) {
    return (
      <div className="h-64 flex items-center justify-center text-gray-500 dark:text-muted-foreground">
        No time series data available
      </div>
    );
  }

  // Format data for the chart
  const chartData = data.map(point => ({
    timestamp: new Date(point.timestamp).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }),
    avgRttMs: point.avgRttMs,
    avgTtftMs: point.avgTtftMs || 0,
    count: point.count
  }));

  const formatMs = (value: number): string => {
    if (value >= 1000) {
      return `${(value / 1000).toFixed(1)}s`;
    }
    return `${value}ms`;
  };

  return (
    <div className="h-80">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={chartData} margin={{ top: 5, right: 30, left: 20, bottom: 5 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" opacity={0.3} />
          <XAxis
            dataKey="timestamp"
            tick={{ fontSize: 11 }}
            stroke="var(--muted-foreground)"
            interval="preserveStartEnd"
          />
          <YAxis
            tickFormatter={formatMs}
            tick={{ fontSize: 11 }}
            stroke="var(--muted-foreground)"
            label={{
              value: 'Response Time',
              angle: -90,
              position: 'insideLeft',
              style: { textAnchor: 'middle', fontSize: 12, fill: 'var(--muted-foreground)' }
            }}
          />
          <Tooltip
            contentStyle={{
              backgroundColor: 'var(--popover)',
              border: '1px solid var(--border)',
              borderRadius: '0.5rem',
              color: 'var(--foreground)'
            }}
            formatter={(value, name) => [
              formatMs(typeof value === 'number' ? value : 0),
              name === 'avgRttMs' ? 'Avg RTT' : 'Avg TTFT'
            ]}
            labelStyle={{ color: 'var(--muted-foreground)' }}
          />
          <Legend
            wrapperStyle={{ paddingTop: '1rem' }}
            formatter={(value) => {
              if (value === 'avgRttMs') return 'Avg RTT';
              if (value === 'avgTtftMs') return 'Avg TTFT';
              return value;
            }}
          />
          <Line
            type="monotone"
            dataKey="avgRttMs"
            stroke="var(--primary)"
            strokeWidth={2}
            dot={false}
            activeDot={{ r: 4 }}
          />
          <Line
            type="monotone"
            dataKey="avgTtftMs"
            stroke="#10B981"
            strokeWidth={2}
            dot={false}
            activeDot={{ r: 4 }}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
};

export default RTTTimeSeriesChart;
