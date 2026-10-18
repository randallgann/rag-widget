import React, { useState, useEffect, useCallback } from 'react';
import { UserProfileResponse } from '../../types/api';
import { TelemetryMetricsResponse } from '../../types/telemetry';
import { Heading } from '../../components/heading';
import { Text } from '../../components/text';
import { Button } from '../../components/button';
import { MetricsSummary } from './components/MetricsSummary';
import { RTTTimeSeriesChart } from './components/RTTTimeSeriesChart';
import { ModelComparisonChart } from './components/ModelComparisonChart';
import { createLogger } from '../../utils/logger';

const logger = createLogger('TELEMETRY');

interface TelemetryPageProps {
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  user?: UserProfileResponse['user'] | null;
}

type Granularity = 'minute' | 'hour' | 'day';
type TimeRange = '1h' | '24h' | '7d' | '30d';

const TelemetryPage: React.FC<TelemetryPageProps> = ({ authenticatedFetch, user: initialUser }) => {
  const [user, setUser] = useState<UserProfileResponse['user'] | null>(initialUser || null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<TelemetryMetricsResponse | null>(null);
  const [timeRange, setTimeRange] = useState<TimeRange>('24h');
  const [granularity, setGranularity] = useState<Granularity>('hour');
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [selectedModel, setSelectedModel] = useState<string>('');

  // Fetch user profile if not available
  const fetchUserProfile = async (): Promise<UserProfileResponse['user']> => {
    try {
      const response = await authenticatedFetch('/api/auth/profile');
      if (!response.ok) {
        throw new Error(`Failed to fetch user profile: ${response.status}`);
      }
      const data = await response.json();
      if (data.data?.user) return data.data.user;
      if (data.data) return data.data;
      if (data.user) return data.user;
      throw new Error('Invalid user profile data structure');
    } catch (error) {
      logger.error('Error fetching user profile', error);
      throw error;
    }
  };

  useEffect(() => {
    if (!user && !initialUser) {
      fetchUserProfile()
        .then(userData => setUser(userData))
        .catch(err => logger.error('Failed to fetch user profile', err));
    }
  }, [user, initialUser]);

  // Calculate date range based on selection
  const getDateRange = useCallback((): { startDate: Date; endDate: Date } => {
    const endDate = new Date();
    const startDate = new Date();

    switch (timeRange) {
      case '1h':
        startDate.setHours(startDate.getHours() - 1);
        break;
      case '24h':
        startDate.setHours(startDate.getHours() - 24);
        break;
      case '7d':
        startDate.setDate(startDate.getDate() - 7);
        break;
      case '30d':
        startDate.setDate(startDate.getDate() - 30);
        break;
    }

    return { startDate, endDate };
  }, [timeRange]);

  // Auto-adjust granularity based on time range
  useEffect(() => {
    switch (timeRange) {
      case '1h':
        setGranularity('minute');
        break;
      case '24h':
        setGranularity('hour');
        break;
      case '7d':
      case '30d':
        setGranularity('day');
        break;
    }
  }, [timeRange]);

  // Fetch available models
  const fetchAvailableModels = useCallback(async () => {
    try {
      const response = await authenticatedFetch('/api/telemetry/models');
      if (response.ok) {
        const data = await response.json();
        if (data.success && Array.isArray(data.data)) {
          setAvailableModels(data.data);
        }
      }
    } catch (err) {
      logger.error('Error fetching available models', err);
    }
  }, [authenticatedFetch]);

  // Fetch telemetry metrics
  const fetchMetrics = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const { startDate, endDate } = getDateRange();
      const params = new URLSearchParams({
        startDate: startDate.toISOString(),
        endDate: endDate.toISOString(),
        granularity
      });

      if (selectedModel) {
        params.append('modelName', selectedModel);
      }

      const response = await authenticatedFetch(`/api/telemetry/metrics?${params.toString()}`);

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.message || 'Failed to fetch telemetry metrics');
      }

      const data = await response.json();
      if (data.success) {
        setMetrics(data.data);
      } else {
        throw new Error(data.message || 'Failed to fetch metrics');
      }
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'An error occurred';
      setError(errorMessage);
      logger.error('Error fetching telemetry metrics', err);
    } finally {
      setLoading(false);
    }
  }, [authenticatedFetch, getDateRange, granularity, selectedModel]);

  // Initial data fetch
  useEffect(() => {
    fetchAvailableModels();
  }, [fetchAvailableModels]);

  useEffect(() => {
    fetchMetrics();
  }, [fetchMetrics]);

  // Refresh handler
  const handleRefresh = () => {
    fetchMetrics();
  };

  if (!user) {
    return (
      <div className="p-6">
        <Text>Loading user data...</Text>
      </div>
    );
  }

  return (
    <div className="p-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div>
          <Heading level={1}>Chat Telemetry</Heading>
          <Text className="text-gray-500 mt-1">
            Monitor response times and performance metrics across AI models
          </Text>
        </div>
        <Button onClick={handleRefresh} disabled={loading}>
          {loading ? 'Loading...' : 'Refresh'}
        </Button>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-4 mb-6 p-4 bg-gray-50 dark:bg-zinc-800 rounded-lg">
        {/* Time Range */}
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            Time Range
          </label>
          <select
            value={timeRange}
            onChange={(e) => setTimeRange(e.target.value as TimeRange)}
            className="px-3 py-2 border rounded-md bg-white dark:bg-zinc-700 dark:border-zinc-600"
          >
            <option value="1h">Last Hour</option>
            <option value="24h">Last 24 Hours</option>
            <option value="7d">Last 7 Days</option>
            <option value="30d">Last 30 Days</option>
          </select>
        </div>

        {/* Model Filter */}
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            Model
          </label>
          <select
            value={selectedModel}
            onChange={(e) => setSelectedModel(e.target.value)}
            className="px-3 py-2 border rounded-md bg-white dark:bg-zinc-700 dark:border-zinc-600"
          >
            <option value="">All Models</option>
            {availableModels.map(model => (
              <option key={model} value={model}>{model}</option>
            ))}
          </select>
        </div>

        {/* Granularity */}
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            Granularity
          </label>
          <select
            value={granularity}
            onChange={(e) => setGranularity(e.target.value as Granularity)}
            className="px-3 py-2 border rounded-md bg-white dark:bg-zinc-700 dark:border-zinc-600"
          >
            <option value="minute">Minute</option>
            <option value="hour">Hour</option>
            <option value="day">Day</option>
          </select>
        </div>
      </div>

      {/* Error State */}
      {error && (
        <div className="mb-6 p-4 bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/30 rounded-lg text-red-700 dark:text-red-400">
          {error}
        </div>
      )}

      {/* Loading State */}
      {loading && !metrics && (
        <div className="flex justify-center items-center py-12">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500"></div>
        </div>
      )}

      {/* Metrics Content */}
      {metrics && (
        <div className="space-y-6">
          {/* Summary Cards */}
          <MetricsSummary summary={metrics.summary} />

          {/* Time Series Chart */}
          <div className="bg-white dark:bg-zinc-800 rounded-lg shadow p-4">
            <Heading level={3} className="mb-4">Response Time Over Time</Heading>
            <RTTTimeSeriesChart data={metrics.timeSeries} />
          </div>

          {/* Model Comparison */}
          {metrics.byModel && metrics.byModel.length > 0 && (
            <div className="bg-white dark:bg-zinc-800 rounded-lg shadow p-4">
              <Heading level={3} className="mb-4">Performance by Model</Heading>
              <ModelComparisonChart data={metrics.byModel} />
            </div>
          )}

          {/* Model Details Table */}
          {metrics.byModel && metrics.byModel.length > 0 && (
            <div className="bg-white dark:bg-zinc-800 rounded-lg shadow p-4 overflow-x-auto">
              <Heading level={3} className="mb-4">Model Details</Heading>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b dark:border-zinc-700">
                    <th className="text-left py-2 px-3">Model</th>
                    <th className="text-right py-2 px-3">Messages</th>
                    <th className="text-right py-2 px-3">Avg RTT</th>
                    <th className="text-right py-2 px-3">P50</th>
                    <th className="text-right py-2 px-3">P95</th>
                    <th className="text-right py-2 px-3">P99</th>
                  </tr>
                </thead>
                <tbody>
                  {metrics.byModel.map((model) => (
                    <tr key={model.modelName} className="border-b dark:border-zinc-700">
                      <td className="py-2 px-3 font-medium">{model.modelName}</td>
                      <td className="text-right py-2 px-3">{model.count.toLocaleString()}</td>
                      <td className="text-right py-2 px-3">{model.avgRttMs}ms</td>
                      <td className="text-right py-2 px-3">{model.p50RttMs}ms</td>
                      <td className="text-right py-2 px-3">{model.p95RttMs}ms</td>
                      <td className="text-right py-2 px-3">{model.p99RttMs}ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Empty State */}
          {metrics.summary.totalMessages === 0 && (
            <div className="text-center py-12 bg-gray-50 dark:bg-zinc-800 rounded-lg">
              <Text className="text-gray-500">
                No telemetry data available for the selected time range.
              </Text>
              <Text className="text-gray-400 text-sm mt-2">
                Telemetry data is recorded when users interact with chat.
              </Text>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default TelemetryPage;
