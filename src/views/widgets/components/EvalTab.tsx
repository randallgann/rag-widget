import React, { useState, useEffect, useCallback } from 'react';
import { createLogger } from '../../../utils/logger';
import { EvalCollectionInfo } from './EvalCollectionInfo';
import { EvalRunList } from './EvalRunList';
import { EvalTrendChart } from './EvalTrendChart';

const logger = createLogger('EVAL_TAB');

export interface WidgetData {
  id: string;
  name: string;
  qdrantCollectionName?: string;
}

export interface EvalRunSummary {
  id: string;
  widgetId: string;
  status: string;
  totalScenarios: number;
  passedCount: number;
  failedCount: number;
  errorCount: number;
  averageScore: number | string | null;
  durationMs: number | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

interface EvalTabProps {
  widgetId: string;
  widget: WidgetData;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
}

export const EvalTab: React.FC<EvalTabProps> = ({ widgetId, widget: _widget, authenticatedFetch }) => {
  const [runs, setRuns] = useState<EvalRunSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  const fetchRuns = useCallback(async () => {
    try {
      setIsLoading(true);
      setError(null);
      const response = await authenticatedFetch(`/api/widgets/${widgetId}/eval/runs`);
      if (!response.ok) {
        throw new Error('Failed to fetch eval runs');
      }
      const data = await response.json();
      setRuns(data.data?.runs || []);
    } catch (err: any) {
      logger.error('Error fetching eval runs', err);
      setError(err.message || 'Failed to load eval runs');
    } finally {
      setIsLoading(false);
    }
  }, [widgetId, authenticatedFetch]);

  useEffect(() => {
    fetchRuns();
  }, [fetchRuns]);

  const handleSelectRun = useCallback((runId: string | null) => {
    setSelectedRunId(runId);
  }, []);

  const completedRuns = runs.filter(r => r.status === 'completed');

  if (error) {
    return (
      <div className="space-y-4">
        <EvalCollectionInfo widgetId={widgetId} authenticatedFetch={authenticatedFetch} />
        <div className="p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
          <p className="text-red-700 dark:text-red-400 text-sm">{error}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <EvalCollectionInfo widgetId={widgetId} authenticatedFetch={authenticatedFetch} />

      {!isLoading && completedRuns.length >= 2 && (
        <EvalTrendChart runs={runs} />
      )}

      <EvalRunList
        runs={runs}
        isLoading={isLoading}
        selectedRunId={selectedRunId}
        onSelectRun={handleSelectRun}
      />
    </div>
  );
};

export default EvalTab;
