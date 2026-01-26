import React from 'react';
import { TelemetryMetrics } from '../../../types/telemetry';

interface MetricsSummaryProps {
  summary: TelemetryMetrics;
}

interface MetricCardProps {
  title: string;
  value: string | number;
  subtitle?: string;
  variant?: 'default' | 'success' | 'warning' | 'error';
}

const MetricCard: React.FC<MetricCardProps> = ({ title, value, subtitle, variant = 'default' }) => {
  const variantStyles = {
    default: 'bg-white dark:bg-zinc-800',
    success: 'bg-green-50 dark:bg-green-900/20',
    warning: 'bg-yellow-50 dark:bg-yellow-900/20',
    error: 'bg-red-50 dark:bg-red-900/20'
  };

  return (
    <div className={`rounded-lg shadow p-4 ${variantStyles[variant]}`}>
      <p className="text-sm text-gray-500 dark:text-gray-400">{title}</p>
      <p className="text-2xl font-semibold mt-1 dark:text-white">{value}</p>
      {subtitle && (
        <p className="text-xs text-gray-400 dark:text-gray-500 mt-1">{subtitle}</p>
      )}
    </div>
  );
};

export const MetricsSummary: React.FC<MetricsSummaryProps> = ({ summary }) => {
  const formatMs = (ms: number): string => {
    if (ms >= 1000) {
      return `${(ms / 1000).toFixed(2)}s`;
    }
    return `${ms}ms`;
  };

  const getErrorRateVariant = (rate: number): 'success' | 'warning' | 'error' => {
    if (rate === 0) return 'success';
    if (rate < 0.05) return 'warning';
    return 'error';
  };

  return (
    <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-4">
      <MetricCard
        title="Total Messages"
        value={summary.totalMessages.toLocaleString()}
      />
      <MetricCard
        title="Avg RTT"
        value={formatMs(summary.avgRttMs)}
        subtitle="Round-trip time"
      />
      <MetricCard
        title="Avg TTFT"
        value={summary.avgTtftMs ? formatMs(summary.avgTtftMs) : 'N/A'}
        subtitle="Time to first token"
      />
      <MetricCard
        title="P50 RTT"
        value={formatMs(summary.p50RttMs)}
        subtitle="Median"
      />
      <MetricCard
        title="P95 RTT"
        value={formatMs(summary.p95RttMs)}
        subtitle="95th percentile"
      />
      <MetricCard
        title="P99 RTT"
        value={formatMs(summary.p99RttMs)}
        subtitle="99th percentile"
      />
      <MetricCard
        title="Error Rate"
        value={`${(summary.errorRate * 100).toFixed(2)}%`}
        variant={getErrorRateVariant(summary.errorRate)}
      />
    </div>
  );
};

export default MetricsSummary;
