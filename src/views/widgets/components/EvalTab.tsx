import React, { useState, useEffect, useCallback, useRef } from 'react';
import { createLogger } from '../../../utils/logger';
import { EvalRunSummary } from '../../../types/eval';
import { EvalCollectionInfo } from './EvalCollectionInfo';
import { EvalRunList } from './EvalRunList';
import { EvalTrendChart } from './EvalTrendChart';
import { EvalSuiteList } from './EvalSuiteList';
import { Button } from '../../../components/button';
import { PlayIcon, XMarkIcon } from '@heroicons/react/16/solid';

const logger = createLogger('EVAL_TAB');

export interface WidgetData {
  id: string;
  name: string;
  qdrantCollectionName?: string;
}

interface EvalSuiteSummary {
  id: string;
  name: string;
}

interface TriggerErrorState {
  message: string;
  details?: string;
}

interface EvalTabProps {
  widgetId: string;
  widget: WidgetData;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
}

export const EvalTab: React.FC<EvalTabProps> = ({ widgetId, widget: _widget, authenticatedFetch }) => {
  const [runs, setRuns] = useState<EvalRunSummary[]>([]);
  const [isRunsLoading, setIsRunsLoading] = useState(true);
  const [isSuitesLoading, setIsSuitesLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [activeView, setActiveView] = useState<'runs' | 'suites'>('runs');

  // New state for run triggering and polling
  const [suites, setSuites] = useState<EvalSuiteSummary[]>([]);
  const [scenarioCount, setScenarioCount] = useState<number | null>(null);
  const [dbScenarioCount, setDbScenarioCount] = useState(0);
  const [fileScenarioCount, setFileScenarioCount] = useState(0);
  const [isTriggering, setIsTriggering] = useState(false);
  const [triggerError, setTriggerError] = useState<TriggerErrorState | null>(null);
  const [showErrorDetails, setShowErrorDetails] = useState(false);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [activeRunProgress, setActiveRunProgress] = useState<{ completed: number; total: number } | null>(null);
  const [isCooldown, setIsCooldown] = useState(false);
  // Trials per scenario (EVAL_FIX_1 R6, R8): 1, 3 or 5
  const [trials, setTrials] = useState<1 | 3 | 5>(1);
  const cooldownRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Cleanup cooldown timer on unmount
  useEffect(() => {
    return () => {
      if (cooldownRef.current) clearTimeout(cooldownRef.current);
    };
  }, []);

  const fetchRuns = useCallback(async () => {
    try {
      setIsRunsLoading(true);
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
      setIsRunsLoading(false);
    }
  }, [widgetId, authenticatedFetch, activeRunId]);

  // Fetch suites and scenarios (callable for refresh after CRUD mutations)
  const fetchSuitesAndScenarios = useCallback(async (isInitialLoad = false) => {
    if (isInitialLoad) setIsSuitesLoading(true);
    try {
      const [suitesResponse, scenariosResponse] = await Promise.all([
        authenticatedFetch(`/api/widgets/${widgetId}/eval/suites`),
        authenticatedFetch(`/api/widgets/${widgetId}/eval/scenarios`),
      ]);

      if (suitesResponse.ok) {
        const suitesData = await suitesResponse.json();
        setSuites(suitesData.data?.suites || []);
      } else {
        logger.warn('Failed to fetch eval suites');
      }

      if (scenariosResponse.ok) {
        const scenariosData = await scenariosResponse.json();
        const allScenarios = scenariosData.data?.scenarios || [];
        setScenarioCount(allScenarios.length);
        setDbScenarioCount(allScenarios.filter((s: any) => s.source === 'database').length);
        setFileScenarioCount(allScenarios.filter((s: any) => s.source === 'file').length);
      } else {
        logger.warn('Failed to fetch eval scenarios');
        setScenarioCount(0);
        setDbScenarioCount(0);
        setFileScenarioCount(0);
      }
    } catch (err: any) {
      logger.warn('Error fetching eval suites/scenarios', err);
    } finally {
      if (isInitialLoad) setIsSuitesLoading(false);
    }
  }, [widgetId, authenticatedFetch]);

  // Initial load on mount
  useEffect(() => {
    fetchSuitesAndScenarios(true);
  }, [fetchSuitesAndScenarios]);

  useEffect(() => {
    fetchRuns();
  }, [fetchRuns]);

  // Polling for in-progress runs (pauses when on suites view)
  useEffect(() => {
    if (!activeRunId || activeView !== 'runs') return;

    const interval = setInterval(async () => {
      try {
        const response = await authenticatedFetch(
          `/api/widgets/${widgetId}/eval/runs/${activeRunId}`
        );
        const data = await response.json();
        const run = data.data?.run;
        const completedResults = data.data?.completedResults || 0;
        // Progress counts rows: scenarios x trials (EVAL_FIX_1 R6)
        const totalResults = data.data?.totalResults ?? run?.totalScenarios ?? 0;

        setActiveRunProgress({
          completed: completedResults,
          total: totalResults,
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
  }, [activeRunId, activeView, widgetId, authenticatedFetch, fetchRuns]);

  const handleSelectRun = useCallback((runId: string | null) => {
    setSelectedRunId(runId);
  }, []);

  const handleTriggerRun = useCallback(async () => {
    if (suites.length === 0 || isTriggering || activeRunId || isCooldown || scenarioCount === 0) return;

    try {
      setIsTriggering(true);
      setTriggerError(null);
      setShowErrorDetails(false);
      const response = await authenticatedFetch(`/api/widgets/${widgetId}/eval/runs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ suiteIds: suites.map((s) => s.id), trials }),
      });

      if (response.status === 429) {
        const data = await response.json();
        setTriggerError({
          message: data.message || 'An eval run is already in progress',
          details: `HTTP 429 - Rate limited. Retry after ${data.retryAfter || 60}s.`,
        });
        setIsCooldown(true);
        cooldownRef.current = setTimeout(() => setIsCooldown(false), 4000);
        return;
      }

      if (response.status === 503) {
        const data = await response.json();
        setTriggerError({
          message: data.message || 'The evaluation service is currently unavailable. Please try again later.',
        });
        setIsCooldown(true);
        cooldownRef.current = setTimeout(() => setIsCooldown(false), 4000);
        return;
      }

      if (!response.ok) {
        setTriggerError({
          message: 'Failed to trigger eval run',
          details: `HTTP ${response.status} ${response.statusText}`,
        });
        setIsCooldown(true);
        cooldownRef.current = setTimeout(() => setIsCooldown(false), 4000);
        return;
      }

      const data = await response.json();
      const runId = data.data?.run?.id;
      if (runId) {
        setActiveRunId(runId);
      }
      fetchRuns();
    } catch (err: any) {
      logger.error('Error triggering eval run', err);
      setTriggerError({
        message: err.message || 'Failed to trigger eval run',
        details: err.stack ? err.stack.split('\n').slice(0, 3).join('\n') : undefined,
      });
      setIsCooldown(true);
      cooldownRef.current = setTimeout(() => setIsCooldown(false), 4000);
    } finally {
      setIsTriggering(false);
    }
  }, [suites, trials, isTriggering, activeRunId, isCooldown, scenarioCount, widgetId, authenticatedFetch, fetchRuns]);

  const completedRuns = runs.filter(r => r.status === 'completed');

  // Loading gate: wait for both suites and runs to load before rendering
  if (isRunsLoading || isSuitesLoading) {
    return (
      <div className="space-y-4">
        <EvalCollectionInfo widgetId={widgetId} authenticatedFetch={authenticatedFetch} />
        <div className="text-sm text-gray-500 dark:text-zinc-400">Loading evaluation data...</div>
      </div>
    );
  }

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

      {/* Sub-navigation tabs */}
      <div className="border-b border-gray-200 dark:border-zinc-700">
        <nav className="flex gap-4">
          <button
            onClick={() => setActiveView('runs')}
            className={`py-2 px-1 border-b-2 text-sm font-medium transition-colors ${
              activeView === 'runs'
                ? 'border-blue-600 text-blue-600 dark:border-blue-400 dark:text-blue-400'
                : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300'
            }`}
          >
            Runs
          </button>
          <button
            onClick={() => setActiveView('suites')}
            className={`py-2 px-1 border-b-2 text-sm font-medium transition-colors ${
              activeView === 'suites'
                ? 'border-blue-600 text-blue-600 dark:border-blue-400 dark:text-blue-400'
                : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300'
            }`}
          >
            Suites &amp; Scenarios
          </button>
        </nav>
      </div>

      {/* View content */}
      {activeView === 'runs' ? (
        <>
          {triggerError && (
            <div className="p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
              <div className="flex items-start justify-between">
                <div className="flex-1">
                  <p className="text-sm font-medium text-red-700 dark:text-red-400">
                    {triggerError.message}
                  </p>
                  {triggerError.details && (
                    <button
                      onClick={() => setShowErrorDetails(!showErrorDetails)}
                      className="text-xs text-red-600 dark:text-red-400 hover:underline mt-1"
                    >
                      {showErrorDetails ? 'Hide details' : 'Show details'}
                    </button>
                  )}
                  {showErrorDetails && triggerError.details && (
                    <pre className="mt-2 text-xs text-red-600 dark:text-red-500 bg-red-100 dark:bg-red-900/40 p-2 rounded overflow-x-auto">
                      {triggerError.details}
                    </pre>
                  )}
                </div>
                <button
                  onClick={() => setTriggerError(null)}
                  className="ml-3 text-red-400 hover:text-red-600 dark:text-red-500 dark:hover:text-red-300"
                >
                  <XMarkIcon className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          <div className="flex justify-between items-center">
            {/* Run context summary */}
            <div className="text-xs text-zinc-500 dark:text-zinc-400">
              {suites.length > 0 && scenarioCount !== null && scenarioCount > 0 && (
                <span>
                  {suites.length} suite{suites.length !== 1 ? 's' : ''} ({dbScenarioCount} scenario{dbScenarioCount !== 1 ? 's' : ''})
                  {fileScenarioCount > 0 && (
                    <span> + {fileScenarioCount} file-based</span>
                  )}
                </span>
              )}
            </div>
            <div className="flex items-center gap-3">
              {suites.length === 0 ? (
                <span title="Go to Suites & Scenarios to create a suite">
                  <Button
                    color="zinc"
                    disabled
                  >
                    Create Suite
                  </Button>
                </span>
              ) : suites.length > 0 && scenarioCount === 0 ? (
                <span title="Add scenarios to your suite before running">
                  <Button
                    color="blue"
                    disabled
                  >
                    <PlayIcon className="h-4 w-4" data-slot="icon" />
                    Run Eval
                  </Button>
                </span>
              ) : (
                <>
                <label className="flex items-center gap-2 text-sm text-gray-600 dark:text-zinc-400">
                  Trials
                  <select
                    value={trials}
                    onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setTrials(Number(e.target.value) as 1 | 3 | 5)}
                    disabled={isTriggering || !!activeRunId}
                    className="rounded-md border border-gray-300 dark:border-zinc-600 bg-white dark:bg-zinc-800 px-2 py-1 text-sm text-gray-900 dark:text-zinc-100"
                    aria-label="Trials per scenario"
                  >
                    <option value={1}>1</option>
                    <option value={3}>3</option>
                    <option value={5}>5</option>
                  </select>
                </label>
                <Button
                  color="blue"
                  onClick={handleTriggerRun}
                  disabled={suites.length === 0 || isTriggering || !!activeRunId || isCooldown || scenarioCount === 0}
                >
                  <PlayIcon className="h-4 w-4" data-slot="icon" />
                  {isTriggering ? 'Triggering...' : 'Run Eval'}
                </Button>
                </>
              )}
            </div>
          </div>

          {!isRunsLoading && completedRuns.length >= 2 && (
            <EvalTrendChart runs={runs} />
          )}

          <EvalRunList
            runs={runs}
            isLoading={isRunsLoading}
            selectedRunId={selectedRunId}
            onSelectRun={handleSelectRun}
            activeRunId={activeRunId}
            activeRunProgress={activeRunProgress}
            widgetId={widgetId}
            authenticatedFetch={authenticatedFetch}
          />
        </>
      ) : (
        <EvalSuiteList
          widgetId={widgetId}
          authenticatedFetch={authenticatedFetch}
          activeRunId={activeRunId}
          onDataChange={fetchSuitesAndScenarios}
        />
      )}
    </div>
  );
};

export default EvalTab;
