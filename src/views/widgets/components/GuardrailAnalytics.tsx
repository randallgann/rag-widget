/**
 * GuardrailAnalytics Component
 *
 * Displays analytics and statistics for guardrail performance including:
 * - Total queries processed
 * - Rejection rates by category
 * - Token savings
 * - Recent rejected queries for review
 * - Time-series charts for trends
 */

import React, { useState, useEffect, useCallback } from 'react';
import { createLogger } from '../../../utils/logger';
import { Heading } from '../../../components/heading';
import { Text } from '../../../components/text';
import { Badge } from '../../../components/badge';
import { Button } from '../../../components/button';
import {
  ChartBarIcon,
  ShieldExclamationIcon,
  CurrencyDollarIcon,
  ClockIcon,
  ExclamationTriangleIcon,
  ArrowPathIcon,
  FunnelIcon
} from '@heroicons/react/16/solid';

interface AnalyticsSummary {
  totalQueries: number;
  rejectedQueries: number;
  offTopicRejections: number;
  injectionAttempts: number;
  lowRelevanceRejections: number;
  noDocumentRejections: number;
  tokensSaved: number;
  avgProcessingTimeMs: number;
}

interface PeriodSummary {
  date: string;
  totalQueries: number;
  rejectedQueries: number;
  offTopicRejections: number;
  injectionAttempts: number;
  lowRelevanceRejections: number;
  tokensSaved: number;
  avgProcessingTimeMs: number;
}

interface RejectedQuery {
  id: string;
  queryText: string;
  rejectionReason: string;
  confidence?: number;
  createdAt: string;
}

interface GuardrailAnalyticsProps {
  widgetId: string;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
}

type TimeRange = '7d' | '30d' | '90d';
type GroupBy = 'day' | 'week' | 'month';

const REJECTION_REASON_LABELS: Record<string, string> = {
  off_topic: 'Off Topic',
  injection: 'Injection Attempt',
  low_relevance: 'Low Relevance',
  no_documents: 'No Documents'
};

const REJECTION_REASON_COLORS: Record<string, string> = {
  off_topic: 'bg-yellow-500',
  injection: 'bg-red-500',
  low_relevance: 'bg-orange-500',
  no_documents: 'bg-gray-500'
};

const logger = createLogger('GUARDRAIL_ANALYTICS');

export const GuardrailAnalytics: React.FC<GuardrailAnalyticsProps> = ({
  widgetId,
  authenticatedFetch
}) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [timeRange, setTimeRange] = useState<TimeRange>('30d');
  const [groupBy, setGroupBy] = useState<GroupBy>('day');
  const [summary, setSummary] = useState<AnalyticsSummary | null>(null);
  const [periodSummaries, setPeriodSummaries] = useState<PeriodSummary[]>([]);
  const [recentRejections, setRecentRejections] = useState<RejectedQuery[]>([]);

  // Calculate date range
  const getDateRange = useCallback((range: TimeRange) => {
    const endDate = new Date();
    const startDate = new Date();

    switch (range) {
      case '7d':
        startDate.setDate(startDate.getDate() - 7);
        break;
      case '30d':
        startDate.setDate(startDate.getDate() - 30);
        break;
      case '90d':
        startDate.setDate(startDate.getDate() - 90);
        break;
    }

    return {
      startDate: startDate.toISOString(),
      endDate: endDate.toISOString()
    };
  }, []);

  // Fetch analytics data
  const fetchAnalytics = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);

      const { startDate, endDate } = getDateRange(timeRange);
      const params = new URLSearchParams({
        startDate,
        endDate,
        groupBy
      });

      const response = await authenticatedFetch(
        `/api/widgets/${widgetId}/guardrails/analytics?${params}`
      );

      if (!response.ok) {
        throw new Error('Failed to fetch analytics');
      }

      const data = await response.json();

      if (data.success && data.data) {
        setSummary(data.data.summary);
        setPeriodSummaries(data.data.periodSummaries || []);
        setRecentRejections(data.data.recentRejections || []);
      }
    } catch (err: any) {
      logger.error('Error fetching analytics', err);
      setError(err.message || 'Failed to load analytics');
    } finally {
      setLoading(false);
    }
  }, [widgetId, authenticatedFetch, timeRange, groupBy, getDateRange]);

  // Fetch on mount and when filters change
  useEffect(() => {
    fetchAnalytics();
  }, [fetchAnalytics]);

  // Calculate rejection rate
  const rejectionRate = summary && summary.totalQueries > 0
    ? ((summary.rejectedQueries / summary.totalQueries) * 100).toFixed(1)
    : '0.0';

  // Estimate cost savings (rough estimate: $0.01 per 1000 tokens)
  const estimatedSavings = summary
    ? ((summary.tokensSaved / 1000) * 0.01).toFixed(2)
    : '0.00';

  // Get max value for chart scaling
  const maxQueries = Math.max(...periodSummaries.map(p => p.totalQueries), 1);

  if (loading) {
    return (
      <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-700 p-6">
        <div className="animate-pulse">
          <div className="h-6 bg-zinc-200 dark:bg-zinc-700 rounded w-1/3 mb-4"></div>
          <div className="grid grid-cols-4 gap-4 mb-6">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-24 bg-zinc-200 dark:bg-zinc-700 rounded"></div>
            ))}
          </div>
          <div className="h-48 bg-zinc-200 dark:bg-zinc-700 rounded"></div>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-700 p-6">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center space-x-3">
          <ChartBarIcon className="w-6 h-6 text-blue-600" />
          <Heading level={3} className="text-lg font-medium">Guardrail Analytics</Heading>
        </div>
        <div className="flex items-center space-x-2">
          {/* Time Range Selector */}
          <div className="flex items-center space-x-1 bg-zinc-100 dark:bg-zinc-800 rounded-lg p-1">
            {(['7d', '30d', '90d'] as TimeRange[]).map((range) => (
              <button
                key={range}
                onClick={() => setTimeRange(range)}
                className={`px-3 py-1 text-xs font-medium rounded transition-colors ${
                  timeRange === range
                    ? 'bg-white dark:bg-zinc-700 text-blue-600 shadow-sm'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                {range === '7d' ? '7 Days' : range === '30d' ? '30 Days' : '90 Days'}
              </button>
            ))}
          </div>
          {/* Refresh Button */}
          <Button onClick={fetchAnalytics} color="zinc" className="text-sm">
            <ArrowPathIcon className="w-4 h-4" />
          </Button>
        </div>
      </div>

      {/* Error Message */}
      {error && (
        <div className="mb-4 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-md flex items-center space-x-2">
          <ExclamationTriangleIcon className="w-5 h-5 text-red-600 dark:text-red-400" />
          <Text className="text-red-800 dark:text-red-200 text-sm">{error}</Text>
        </div>
      )}

      {/* Stats Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mb-6">
        {/* Total Queries */}
        <div className="p-4 bg-zinc-50 dark:bg-zinc-800 rounded-lg">
          <div className="flex items-center space-x-2 mb-2">
            <FunnelIcon className="w-4 h-4 text-zinc-500" />
            <Text className="text-xs text-zinc-500 dark:text-zinc-400 uppercase tracking-wide">Total Queries</Text>
          </div>
          <div className="text-2xl font-bold text-zinc-900 dark:text-white">
            {summary?.totalQueries?.toLocaleString() || 0}
          </div>
        </div>

        {/* Rejection Rate */}
        <div className="p-4 bg-zinc-50 dark:bg-zinc-800 rounded-lg">
          <div className="flex items-center space-x-2 mb-2">
            <ShieldExclamationIcon className="w-4 h-4 text-orange-500" />
            <Text className="text-xs text-zinc-500 dark:text-zinc-400 uppercase tracking-wide">Rejection Rate</Text>
          </div>
          <div className="text-2xl font-bold text-zinc-900 dark:text-white">
            {rejectionRate}%
          </div>
          <Text className="text-xs text-zinc-500">
            {summary?.rejectedQueries || 0} rejected
          </Text>
        </div>

        {/* Tokens Saved */}
        <div className="p-4 bg-zinc-50 dark:bg-zinc-800 rounded-lg">
          <div className="flex items-center space-x-2 mb-2">
            <CurrencyDollarIcon className="w-4 h-4 text-green-500" />
            <Text className="text-xs text-zinc-500 dark:text-zinc-400 uppercase tracking-wide">Tokens Saved</Text>
          </div>
          <div className="text-2xl font-bold text-zinc-900 dark:text-white">
            {summary?.tokensSaved?.toLocaleString() || 0}
          </div>
          <Text className="text-xs text-green-600">
            ~${estimatedSavings} saved
          </Text>
        </div>

        {/* Avg Processing Time */}
        <div className="p-4 bg-zinc-50 dark:bg-zinc-800 rounded-lg">
          <div className="flex items-center space-x-2 mb-2">
            <ClockIcon className="w-4 h-4 text-blue-500" />
            <Text className="text-xs text-zinc-500 dark:text-zinc-400 uppercase tracking-wide">Avg Time</Text>
          </div>
          <div className="text-2xl font-bold text-zinc-900 dark:text-white">
            {summary?.avgProcessingTimeMs || 0}ms
          </div>
          <Text className="text-xs text-zinc-500">
            classification time
          </Text>
        </div>
      </div>

      {/* Rejection Breakdown */}
      {summary && summary.rejectedQueries > 0 && (
        <div className="mb-6">
          <Text className="text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-3">
            Rejection Breakdown
          </Text>
          <div className="flex items-center h-4 rounded-full overflow-hidden bg-zinc-200 dark:bg-zinc-700">
            {summary.offTopicRejections > 0 && (
              <div
                className="h-full bg-yellow-500"
                style={{ width: `${(summary.offTopicRejections / summary.rejectedQueries) * 100}%` }}
                title={`Off Topic: ${summary.offTopicRejections}`}
              />
            )}
            {summary.injectionAttempts > 0 && (
              <div
                className="h-full bg-red-500"
                style={{ width: `${(summary.injectionAttempts / summary.rejectedQueries) * 100}%` }}
                title={`Injection: ${summary.injectionAttempts}`}
              />
            )}
            {summary.lowRelevanceRejections > 0 && (
              <div
                className="h-full bg-orange-500"
                style={{ width: `${(summary.lowRelevanceRejections / summary.rejectedQueries) * 100}%` }}
                title={`Low Relevance: ${summary.lowRelevanceRejections}`}
              />
            )}
            {summary.noDocumentRejections > 0 && (
              <div
                className="h-full bg-gray-500"
                style={{ width: `${(summary.noDocumentRejections / summary.rejectedQueries) * 100}%` }}
                title={`No Documents: ${summary.noDocumentRejections}`}
              />
            )}
          </div>
          <div className="flex flex-wrap gap-4 mt-2">
            {summary.offTopicRejections > 0 && (
              <div className="flex items-center space-x-1">
                <div className="w-3 h-3 rounded bg-yellow-500" />
                <Text className="text-xs text-zinc-600 dark:text-zinc-400">
                  Off Topic ({summary.offTopicRejections})
                </Text>
              </div>
            )}
            {summary.injectionAttempts > 0 && (
              <div className="flex items-center space-x-1">
                <div className="w-3 h-3 rounded bg-red-500" />
                <Text className="text-xs text-zinc-600 dark:text-zinc-400">
                  Injection ({summary.injectionAttempts})
                </Text>
              </div>
            )}
            {summary.lowRelevanceRejections > 0 && (
              <div className="flex items-center space-x-1">
                <div className="w-3 h-3 rounded bg-orange-500" />
                <Text className="text-xs text-zinc-600 dark:text-zinc-400">
                  Low Relevance ({summary.lowRelevanceRejections})
                </Text>
              </div>
            )}
            {summary.noDocumentRejections > 0 && (
              <div className="flex items-center space-x-1">
                <div className="w-3 h-3 rounded bg-gray-500" />
                <Text className="text-xs text-zinc-600 dark:text-zinc-400">
                  No Documents ({summary.noDocumentRejections})
                </Text>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Simple Bar Chart */}
      {periodSummaries.length > 0 && (
        <div className="mb-6">
          <Text className="text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-3">
            Query Volume Over Time
          </Text>
          <div className="h-40 flex items-end justify-between space-x-1">
            {periodSummaries.slice(-14).map((period, index) => (
              <div key={index} className="flex-1 flex flex-col items-center">
                <div className="w-full flex flex-col-reverse" style={{ height: '120px' }}>
                  {/* Total queries bar */}
                  <div
                    className="w-full bg-blue-200 dark:bg-blue-900 rounded-t transition-all"
                    style={{
                      height: `${(period.totalQueries / maxQueries) * 100}%`,
                      minHeight: period.totalQueries > 0 ? '4px' : '0px'
                    }}
                  >
                    {/* Rejected portion */}
                    <div
                      className="w-full bg-orange-400 dark:bg-orange-600 rounded-t"
                      style={{
                        height: period.totalQueries > 0
                          ? `${(period.rejectedQueries / period.totalQueries) * 100}%`
                          : '0%'
                      }}
                    />
                  </div>
                </div>
                <Text className="text-xs text-zinc-400 mt-1 truncate w-full text-center" title={period.date}>
                  {new Date(period.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                </Text>
              </div>
            ))}
          </div>
          <div className="flex items-center justify-center space-x-4 mt-2">
            <div className="flex items-center space-x-1">
              <div className="w-3 h-3 rounded bg-blue-200 dark:bg-blue-900" />
              <Text className="text-xs text-zinc-600 dark:text-zinc-400">Allowed</Text>
            </div>
            <div className="flex items-center space-x-1">
              <div className="w-3 h-3 rounded bg-orange-400 dark:bg-orange-600" />
              <Text className="text-xs text-zinc-600 dark:text-zinc-400">Rejected</Text>
            </div>
          </div>
        </div>
      )}

      {/* Recent Rejections */}
      {recentRejections.length > 0 && (
        <div>
          <Text className="text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-3">
            Recent Rejected Queries
          </Text>
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {recentRejections.map((rejection) => (
              <div
                key={rejection.id}
                className="p-3 bg-zinc-50 dark:bg-zinc-800 rounded-lg"
              >
                <div className="flex items-start justify-between">
                  <Text className="text-sm text-zinc-700 dark:text-zinc-300 flex-1 mr-4">
                    "{rejection.queryText}"
                  </Text>
                  <Badge
                    color={
                      rejection.rejectionReason === 'injection' ? 'red' :
                      rejection.rejectionReason === 'off_topic' ? 'yellow' :
                      rejection.rejectionReason === 'low_relevance' ? 'orange' : 'zinc'
                    }
                  >
                    {REJECTION_REASON_LABELS[rejection.rejectionReason] || rejection.rejectionReason}
                  </Badge>
                </div>
                <div className="flex items-center space-x-4 mt-2">
                  <Text className="text-xs text-zinc-500">
                    {new Date(rejection.createdAt).toLocaleString()}
                  </Text>
                  {rejection.confidence !== undefined && (
                    <Text className="text-xs text-zinc-500">
                      Confidence: {(rejection.confidence * 100).toFixed(0)}%
                    </Text>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Empty State */}
      {(!summary || summary.totalQueries === 0) && !error && (
        <div className="text-center py-12">
          <ChartBarIcon className="w-12 h-12 text-zinc-300 dark:text-zinc-600 mx-auto mb-4" />
          <Heading level={4} className="text-zinc-600 dark:text-zinc-400 mb-2">
            No Analytics Data Yet
          </Heading>
          <Text className="text-zinc-500 dark:text-zinc-500">
            Analytics will appear here once your widget starts receiving queries.
          </Text>
        </div>
      )}
    </div>
  );
};

export default GuardrailAnalytics;
