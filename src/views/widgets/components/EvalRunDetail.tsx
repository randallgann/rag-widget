import React, { useState, useEffect } from 'react';
import { Badge } from '../../../components/badge';
import { createLogger } from '../../../utils/logger';
import { ChevronDownIcon, ChevronUpIcon } from '@heroicons/react/16/solid';

const logger = createLogger('EVAL_DETAIL');

interface StrategyResultDetail {
  strategy: string;
  score: number;
  passed: boolean;
  details?: Record<string, any>;
}

interface EvalRunResultItem {
  id: string;
  runId: string;
  scenarioId: string;
  suiteId: string | null;
  question: string;
  expectedAnswers: string[];
  actualResponse: string | null;
  score: number | null;
  passed: boolean | null;
  scoringStrategy: string[];
  strategyResults: StrategyResultDetail[];
  status: 'pending' | 'running' | 'completed' | 'error' | 'skipped';
  errorMessage: string | null;
  durationMs: number | null;
  createdAt: string;
}

interface EvalRunDetailProps {
  runId: string;
  widgetId: string;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
}

const sortResults = (results: EvalRunResultItem[]): EvalRunResultItem[] => {
  return [...results].sort((a, b) => {
    const order = (r: EvalRunResultItem) => {
      if (r.passed === false) return 0;
      if (r.status === 'error') return 1;
      if (r.passed === true) return 2;
      return 3;
    };
    return order(a) - order(b) || a.question.localeCompare(b.question);
  });
};

function getStatusBadge(result: EvalRunResultItem): { color: 'green' | 'red' | 'amber' | 'zinc'; label: string } {
  if (result.passed === true) return { color: 'green', label: 'Pass' };
  if (result.passed === false) return { color: 'red', label: 'Fail' };
  if (result.status === 'error') return { color: 'amber', label: 'Error' };
  if (result.status === 'skipped') return { color: 'zinc', label: 'Skipped' };
  return { color: 'zinc', label: 'Pending' };
}

function getRowStyles(result: EvalRunResultItem): string {
  if (result.passed === false) return 'bg-red-100 dark:bg-red-900/30 border-l-4 border-red-500';
  if (result.status === 'error') return 'bg-amber-50 dark:bg-amber-900/20 border-l-4 border-amber-500';
  if (result.passed === true) return 'bg-green-50 dark:bg-green-900/20 border-l-4 border-green-500';
  return 'bg-gray-50 dark:bg-zinc-800 border-l-4 border-gray-300 dark:border-zinc-600';
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
}

export const EvalRunDetail: React.FC<EvalRunDetailProps> = ({ runId, widgetId, authenticatedFetch }) => {
  const [results, setResults] = useState<EvalRunResultItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedResultId, setExpandedResultId] = useState<string | null>(null);

  useEffect(() => {
    const fetchResults = async () => {
      try {
        setIsLoading(true);
        setError(null);
        const response = await authenticatedFetch(
          `/api/widgets/${widgetId}/eval/runs/${runId}/results`
        );
        if (!response.ok) {
          throw new Error('Failed to fetch run results');
        }
        const data = await response.json();
        const rawResults: EvalRunResultItem[] = data.data?.results || [];
        setResults(sortResults(rawResults));
      } catch (err: any) {
        logger.error('Error fetching run results', err);
        setError(err.message || 'Failed to load results');
      } finally {
        setIsLoading(false);
      }
    };

    fetchResults();
  }, [runId, widgetId, authenticatedFetch]);

  if (isLoading) {
    return (
      <div className="p-6 text-gray-500 dark:text-zinc-400 text-sm">
        Loading results...
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-6">
        <p className="text-red-600 dark:text-red-400 text-sm">{error}</p>
      </div>
    );
  }

  if (results.length === 0) {
    return (
      <div className="p-6 text-gray-500 dark:text-zinc-400 text-sm text-center">
        No results available for this run.
      </div>
    );
  }

  return (
    <div className="p-4 space-y-3 bg-white dark:bg-zinc-900">
      {results.map((result) => {
        const badge = getStatusBadge(result);
        const rowStyles = getRowStyles(result);
        const scoreDisplay = result.score !== null
          ? (Number(result.score) * 100).toFixed(1) + '%'
          : '--';
        const durationDisplay = result.durationMs !== null
          ? formatDuration(result.durationMs)
          : '--';
        const isExpanded = expandedResultId === result.id;
        const truncatedQuestion = result.question.length > 100
          ? result.question.substring(0, 100) + '...'
          : result.question;

        return (
          <div key={result.id} className={`rounded-lg ${rowStyles} p-4`}>
            {/* Header row */}
            <div className="flex items-center justify-between gap-4">
              <div className="flex-1 min-w-0">
                <p
                  className="text-sm font-medium text-gray-900 dark:text-zinc-100"
                  title={result.question}
                >
                  {truncatedQuestion}
                </p>
              </div>
              <div className="flex items-center gap-3 flex-shrink-0">
                <span className="text-sm font-mono text-gray-700 dark:text-zinc-300">
                  {scoreDisplay}
                </span>
                <Badge color={badge.color}>{badge.label}</Badge>
                <span className="text-xs text-gray-500 dark:text-zinc-500">
                  {durationDisplay}
                </span>
              </div>
            </div>

            {/* Error display */}
            {result.status === 'error' && result.errorMessage && (
              <div className="mt-2">
                <p className="text-sm text-red-600 dark:text-red-400">{result.errorMessage}</p>
              </div>
            )}

            {/* Actual vs Expected side-by-side */}
            {(result.status === 'completed' || result.passed !== null) && (
              <div className="mt-3 grid grid-cols-2 gap-4">
                <div>
                  <p className="text-xs font-medium text-gray-500 dark:text-zinc-400 mb-1">Expected</p>
                  <p className="bg-gray-50 dark:bg-zinc-800 p-3 rounded text-sm whitespace-pre-wrap text-gray-800 dark:text-zinc-200">
                    {result.expectedAnswers.join('; ')}
                  </p>
                </div>
                <div>
                  <p className="text-xs font-medium text-gray-500 dark:text-zinc-400 mb-1">Actual</p>
                  <p className="bg-gray-50 dark:bg-zinc-800 p-3 rounded text-sm whitespace-pre-wrap text-gray-800 dark:text-zinc-200">
                    {result.actualResponse || 'No response'}
                  </p>
                </div>
              </div>
            )}

            {/* Strategy breakdown toggle */}
            {result.strategyResults && result.strategyResults.length > 0 && (
              <div className="mt-3">
                <button
                  onClick={() => setExpandedResultId(isExpanded ? null : result.id)}
                  className="flex items-center gap-1 text-xs text-blue-600 dark:text-blue-400 hover:underline"
                >
                  {isExpanded ? (
                    <>
                      <ChevronUpIcon className="h-3.5 w-3.5" />
                      Hide details
                    </>
                  ) : (
                    <>
                      <ChevronDownIcon className="h-3.5 w-3.5" />
                      Show details
                    </>
                  )}
                </button>

                {isExpanded && (
                  <div className="mt-2 space-y-2">
                    {result.strategyResults.map((sr, idx) => (
                      <div
                        key={idx}
                        className="bg-gray-50 dark:bg-zinc-800 rounded p-3"
                      >
                        <div className="flex items-center gap-3">
                          <span className="text-sm font-semibold text-gray-900 dark:text-zinc-100 capitalize">
                            {sr.strategy}
                          </span>
                          <span className="text-sm font-mono text-gray-700 dark:text-zinc-300">
                            {(sr.score * 100).toFixed(1)}%
                          </span>
                          <Badge color={sr.passed ? 'green' : 'red'}>
                            {sr.passed ? 'Pass' : 'Fail'}
                          </Badge>
                        </div>
                        {sr.details && Object.keys(sr.details).length > 0 && (
                          <div className="mt-2 text-xs text-gray-600 dark:text-zinc-400 space-y-1">
                            {Object.entries(sr.details).map(([key, value]) => (
                              <div key={key}>
                                <span className="font-medium">{key}:</span>{' '}
                                <span>{typeof value === 'object' ? JSON.stringify(value) : String(value)}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};

export default EvalRunDetail;
