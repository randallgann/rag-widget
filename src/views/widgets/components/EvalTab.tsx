import React, { useState, useEffect, useCallback } from 'react';
import { createLogger } from '../../../utils/logger';
import { EvalCollectionInfo } from './EvalCollectionInfo';
import { EvalRunList } from './EvalRunList';
import { EvalTrendChart } from './EvalTrendChart';
import { Button } from '../../../components/button';
import { PlayIcon } from '@heroicons/react/16/solid';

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

interface EvalSuiteSummary {
  id: string;
  name: string;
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

  // New state for run triggering and polling
  const [suites, setSuites] = useState<EvalSuiteSummary[]>([]);
  const [isTriggering, setIsTriggering] = useState(false);
  const [triggerError, setTriggerError] = useState<string | null>(null);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [activeRunProgress, setActiveRunProgress] = useState<{ completed: number; total: number } | null>(null);

  const fetchRuns = useCallback(async () => {
    try {
      setIsLoading(true);
      setError(null);
      const response = await authenticatedFetch(`/api/widgets/${widgetId}/eval/runs`);
      if (!response.ok) {
        throw new Error('Failed to fetch eval runs');
      }
      const data = await response.json();
      const fetchedRuns: EvalRunSummary[] = data.data?.runs || [];
      setRuns(fetchedRuns);

      // Detect existing in-progress run
      const inProgressRun = fetchedRuns.find(
        (r) => r.status === 'pending' || r.status === 'running'
      );
      if (inProgressRun && !activeRunId) {
        setActiveRunId(inProgressRun.id);
      }
    } catch (err: any) {
      logger.error('Error fetching eval runs', err);
      setError(err.message || 'Failed to load eval runs');
    } finally {
      setIsLoading(false);
    }
  }, [widgetId, authenticatedFetch, activeRunId]);

  // Fetch suites on mount
  useEffect(() => {
    const fetchSuites = async () => {
      try {
        const response = await authenticatedFetch(`/api/widgets/${widgetId}/eval/suites`);
        if (!response.ok) {
          logger.warn('Failed to fetch eval suites');
          return;
        }
        const data = await response.json();
        setSuites(data.data?.suites || []);
      } catch (err: any) {
        logger.warn('Error fetching eval suites', err);
      }
    };

    fetchSuites();
  }, [widgetId, authenticatedFetch]);

  useEffect(() => {
    fetchRuns();
  }, [fetchRuns]);

  // Polling for in-progress runs
  useEffect(() => {
    if (!activeRunId) return;

    const interval = setInterval(async () => {
      try {
        const response = await authenticatedFetch(
          `/api/widgets/${widgetId}/eval/runs/${activeRunId}`
        );
        const data = await response.json();
        const run = data.data?.run;
        const completedResults = data.data?.completedResults || 0;

        setActiveRunProgress({
          completed: completedResults,
          total: run?.totalScenarios || 0,
        });

        if (run && run.status !== 'running' && run.status !== 'pending') {
          clearInterval(interval);
          setActiveRunId(null);
          setActiveRunProgress(null);
          fetchRuns();
        }
      } catch (err: any) {
        // Silently continue polling on error
        logger.debug('Polling error (will retry)', err);
      }
    }, 3000);

    return () => clearInterval(interval);
  }, [activeRunId, widgetId, authenticatedFetch, fetchRuns]);

  const handleSelectRun = useCallback((runId: string | null) => {
    setSelectedRunId(runId);
  }, []);

  const handleTriggerRun = useCallback(async () => {
    if (suites.length === 0 || isTriggering || activeRunId) return;

    try {
      setIsTriggering(true);
      setTriggerError(null);
      const response = await authenticatedFetch(`/api/widgets/${widgetId}/eval/runs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ suiteIds: suites.map((s) => s.id) }),
      });

      if (response.status === 429) {
        const data = await response.json();
        setTriggerError(data.message || 'An eval run is already in progress');
        return;
      }

      if (!response.ok) {
        throw new Error('Failed to trigger eval run');
      }

      const data = await response.json();
      const runId = data.data?.run?.id || data.data?.runId;
      if (runId) {
        setActiveRunId(runId);
      }
      fetchRuns();
    } catch (err: any) {
      logger.error('Error triggering eval run', err);
      setTriggerError(err.message || 'Failed to trigger eval run');
    } finally {
      setIsTriggering(false);
    }
  }, [suites, isTriggering, activeRunId, widgetId, authenticatedFetch, fetchRuns]);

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
      <div className="flex justify-between items-center">
        <EvalCollectionInfo widgetId={widgetId} authenticatedFetch={authenticatedFetch} />
        <div className="flex items-center gap-3">
          {triggerError && (
            <p className="text-red-600 dark:text-red-400 text-sm">{triggerError}</p>
          )}
          {suites.length === 0 && !isLoading ? (
            <p className="text-sm text-gray-500 dark:text-zinc-400">
              No eval suites configured. Create suites to run evaluations.
            </p>
          ) : (
            <Button
              color="blue"
              onClick={handleTriggerRun}
              disabled={suites.length === 0 || isTriggering || !!activeRunId}
            >
              <PlayIcon className="h-4 w-4" data-slot="icon" />
              {isTriggering ? 'Triggering...' : 'Run Eval'}
            </Button>
          )}
        </div>
      </div>

      {!isLoading && completedRuns.length >= 2 && (
        <EvalTrendChart runs={runs} />
      )}

      <EvalRunList
        runs={runs}
        isLoading={isLoading}
        selectedRunId={selectedRunId}
        onSelectRun={handleSelectRun}
        activeRunId={activeRunId}
        activeRunProgress={activeRunProgress}
        widgetId={widgetId}
        authenticatedFetch={authenticatedFetch}
      />
    </div>
  );
};

export default EvalTab;
