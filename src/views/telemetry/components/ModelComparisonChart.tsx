import React from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer
} from 'recharts';
import { TelemetryByModel } from '../../../types/telemetry';

interface ModelComparisonChartProps {
  data: TelemetryByModel[];
}

export const ModelComparisonChart: React.FC<ModelComparisonChartProps> = ({ data }) => {
  if (!data || data.length === 0) {
    return (
      <div className="h-64 flex items-center justify-center text-gray-500 dark:text-muted-foreground">
        No model comparison data available
      </div>
    );
  }

  // Format model names to be shorter if needed
  const formatModelName = (name: string): string => {
    if (name.length > 20) {
      return name.substring(0, 17) + '...';
    }
    return name;
  };

  const chartData = data.map(model => ({
    name: formatModelName(model.modelName),
    fullName: model.modelName,
    avgRttMs: model.avgRttMs,
    p50RttMs: model.p50RttMs,
    p95RttMs: model.p95RttMs,
    p99RttMs: model.p99RttMs,
    count: model.count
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
        <BarChart data={chartData} margin={{ top: 5, right: 30, left: 20, bottom: 5 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" opacity={0.3} />
          <XAxis
            dataKey="name"
            tick={{ fontSize: 11 }}
            stroke="var(--muted-foreground)"
            angle={-45}
            textAnchor="end"
            height={80}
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
            formatter={(value, name) => {
              const labels: Record<string, string> = {
                avgRttMs: 'Avg RTT',
                p50RttMs: 'P50',
                p95RttMs: 'P95',
                p99RttMs: 'P99'
              };
              return [formatMs(typeof value === 'number' ? value : 0), labels[String(name)] || String(name)];
            }}
            labelFormatter={(label, payload) => {
              if (payload && payload[0]) {
                return payload[0].payload.fullName;
              }
              return label;
            }}
            labelStyle={{ color: 'var(--muted-foreground)' }}
          />
          <Legend
            wrapperStyle={{ paddingTop: '1rem' }}
            formatter={(value) => {
              const labels: Record<string, string> = {
                avgRttMs: 'Avg RTT',
                p50RttMs: 'P50',
                p95RttMs: 'P95',
                p99RttMs: 'P99'
              };
              return labels[value] || value;
            }}
          />
          <Bar dataKey="avgRttMs" fill="var(--primary)" />
          <Bar dataKey="p50RttMs" fill="#10B981" />
          <Bar dataKey="p95RttMs" fill="#F59E0B" />
          <Bar dataKey="p99RttMs" fill="#EF4444" />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
};

export default ModelComparisonChart;
