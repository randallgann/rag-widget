import React, { useState, useEffect } from 'react';
import { Badge } from '../../../components/badge';
import { createLogger } from '../../../utils/logger';

const logger = createLogger('EVAL_DETAIL');

interface StrategyResultDetail {
  strategy: string;
  score: number;
  passed: boolean;
  /** The judge's reasoning (llm-judge, faithfulness); null for keyword and semantic (EVAL_FIX_1 R1) */
  reasoning?: string | null;
  verdict?: 'pass' | 'fail' | null;
  details?: Record<string, any>;
}

interface SourceItem {
  documentId?: string;
  title?: string;
  snippet?: string;
  relevanceScore?: number;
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
  sources?: SourceItem[];
  trial?: number;
  status: 'pending' | 'running' | 'completed' | 'error' | 'skipped';
  errorMessage: string | null;
  durationMs: number | null;
  createdAt: string;
}

/** Per-scenario outcome, computed by the server from all of a scenario's trials (EVAL_FIX_1 R6). */
interface ScenarioSummaryItem {
  scenarioId: string;
  outcome: 'passed' | 'failed' | 'error' | 'incomplete';
  trials: number;
  passes: number;
  passRate: number | null;
  meanScore: number | null;
}

interface ScenarioGroup {
  scenarioId: string;
  question: string;
  expectedAnswers: string[];
  trials: EvalRunResultItem[];
  summary: ScenarioSummaryItem | undefined;
}

interface EvalRunDetailProps {
  runId: string;
  widgetId: string;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
}

const OUTCOME_ORDER: Record<string, number> = { failed: 0, error: 1, passed: 2, incomplete: 3 };

function groupByScenario(results: EvalRunResultItem[], summaries: ScenarioSummaryItem[]): ScenarioGroup[] {
  const summaryById = new Map(summaries.map(s => [s.scenarioId, s]));
  const groups = new Map<string, ScenarioGroup>();
  for (const result of results) {
    let group = groups.get(result.scenarioId);
    if (!group) {
      group = {
        scenarioId: result.scenarioId,
        question: result.question,
        expectedAnswers: result.expectedAnswers || [],
        trials: [],
        summary: summaryById.get(result.scenarioId),
      };
      groups.set(result.scenarioId, group);
    }
    group.trials.push(result);
  }
  const list = [...groups.values()];
  for (const group of list) {
    group.trials.sort((a, b) => (a.trial ?? 1) - (b.trial ?? 1));
  }
  return list.sort((a, b) => {
    const oa = OUTCOME_ORDER[a.summary?.outcome ?? 'incomplete'];
    const ob = OUTCOME_ORDER[b.summary?.outcome ?? 'incomplete'];
    return oa - ob || a.question.localeCompare(b.question);
  });
}

function getOutcomeBadge(outcome: string | undefined): { color: 'green' | 'red' | 'amber' | 'zinc'; label: string } {
  if (outcome === 'passed') return { color: 'green', label: 'Pass' };
  if (outcome === 'failed') return { color: 'red', label: 'Fail' };
  if (outcome === 'error') return { color: 'amber', label: 'Error' };
  return { color: 'zinc', label: 'Incomplete' };
}

function getRowStyles(outcome: string | undefined): string {
  if (outcome === 'failed') return 'bg-red-100 dark:bg-red-900/30 border-l-4 border-red-500';
  if (outcome === 'error') return 'bg-amber-50 dark:bg-amber-900/20 border-l-4 border-amber-500';
  if (outcome === 'passed') return 'bg-green-50 dark:bg-green-900/20 border-l-4 border-green-500';
  return 'bg-gray-50 dark:bg-zinc-800 border-l-4 border-gray-300 dark:border-zinc-600';
}

/** A judge shows its label, the other strategies their score. */
function strategyValue(sr: StrategyResultDetail): string {
  if (sr.verdict) return sr.verdict;
  return `${(Number(sr.score) * 100).toFixed(1)}%`;
}

function ReasoningBlock({ group, open }: { group: ScenarioGroup; open: boolean }) {
  const entries = group.trials.flatMap(trial =>
    (trial.strategyResults || [])
      .filter(sr => sr.reasoning)
      .map(sr => ({ trial: trial.trial ?? 1, strategy: sr.strategy, reasoning: sr.reasoning as string, passed: sr.passed }))
  );
  if (entries.length === 0) return null;
  const multiTrial = group.trials.length > 1;
  return (
    <details open={open} className="mt-3">
      <summary className="text-xs font-medium text-gray-600 dark:text-zinc-400 cursor-pointer">Judge reasoning</summary>
      <div className="mt-2 space-y-2">
        {entries.map((entry, idx) => (
          <div key={idx} className="bg-gray-50 dark:bg-zinc-800 rounded p-3">
            <p className="text-xs font-medium text-gray-700 dark:text-zinc-300">
              {entry.strategy}{multiTrial ? ` · trial ${entry.trial}` : ''} · {entry.passed ? 'pass' : 'fail'}
            </p>
            <p className="mt-1 text-sm whitespace-pre-wrap text-gray-800 dark:text-zinc-200">{entry.reasoning}</p>
          </div>
        ))}
      </div>
    </details>
  );
}

function SourcesBlock({ trial, label }: { trial: EvalRunResultItem; label: string }) {
  const sources = trial.sources || [];
  return (
    <details className="mt-2">
      <summary className="text-xs text-blue-600 dark:text-blue-400 cursor-pointer">
        Retrieved passages{label} ({sources.length})
      </summary>
      {sources.length === 0 ? (
        <p className="mt-1 text-xs text-gray-600 dark:text-zinc-400">No passages were retrieved.</p>
      ) : (
        <ol className="mt-1 space-y-2 list-decimal list-inside">
          {sources.map((source, idx) => (
            <li key={idx} className="text-xs text-gray-700 dark:text-zinc-300">
              <span className="font-medium">{source.title || source.documentId || 'untitled'}</span>
              {source.snippet && (
                <p className="mt-1 whitespace-pre-wrap text-gray-600 dark:text-zinc-400">{source.snippet}</p>
              )}
            </li>
          ))}
        </ol>
      )}
    </details>
  );
}

export const EvalRunDetail: React.FC<EvalRunDetailProps> = ({ runId, widgetId, authenticatedFetch }) => {
  const [groups, setGroups] = useState<ScenarioGroup[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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
        const summaries: ScenarioSummaryItem[] = data.data?.scenarios || [];
        setGroups(groupByScenario(rawResults, summaries));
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

  if (groups.length === 0) {
    return (
      <div className="p-6 text-gray-500 dark:text-zinc-400 text-sm text-center">
        No results available for this run.
      </div>
    );
  }

  return (
    <div className="p-4 space-y-3 bg-white dark:bg-zinc-900">
      {groups.map((group) => {
        const outcome = group.summary?.outcome;
        const badge = getOutcomeBadge(outcome);
        const multiTrial = group.trials.length > 1;
        const truncatedQuestion = group.question.length > 100
          ? group.question.substring(0, 100) + '...'
          : group.question;
        const showReasoningOpen = outcome === 'failed' || outcome === 'error';
        const meanDisplay = group.summary?.meanScore !== null && group.summary?.meanScore !== undefined
          ? (group.summary.meanScore * 100).toFixed(1) + '%'
          : '--';

        return (
          <div key={group.scenarioId} className={`rounded-lg ${getRowStyles(outcome)} p-4`}>
            {/* Header: question, verdict, trials */}
            <div className="flex items-center justify-between gap-4">
              <p className="flex-1 min-w-0 text-sm font-medium text-gray-900 dark:text-zinc-100" title={group.question}>
                {truncatedQuestion}
              </p>
              <div className="flex items-center gap-3 flex-shrink-0">
                {multiTrial && group.summary && (
                  <span className="text-xs text-gray-600 dark:text-zinc-400">
                    {group.summary.passes}/{group.summary.trials} trials passed
                  </span>
                )}
                <Badge color={badge.color}>{badge.label}</Badge>
              </div>
            </div>

            {/* Errors, per trial */}
            {group.trials.filter(t => t.status === 'error' && t.errorMessage).map(t => (
              <p key={t.id} className="mt-2 text-sm text-red-600 dark:text-red-400">
                {multiTrial ? `Trial ${t.trial ?? 1}: ` : ''}{t.errorMessage}
              </p>
            ))}

            {/* Per-strategy, per-trial table: the verdict comes from here (EVAL_FIX_1 R2, R8) */}
            <table className="mt-3 w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-gray-500 dark:text-zinc-400">
                  {multiTrial && <th className="pr-3 font-medium">Trial</th>}
                  <th className="pr-3 font-medium">Strategy</th>
                  <th className="pr-3 font-medium">Verdict or score</th>
                  <th className="font-medium">Result</th>
                </tr>
              </thead>
              <tbody>
                {group.trials.flatMap(trial =>
                  (trial.strategyResults || []).map((sr, idx) => (
                    <tr key={`${trial.id}-${idx}`} className="text-gray-800 dark:text-zinc-200">
                      {multiTrial && <td className="pr-3">{trial.trial ?? 1}</td>}
                      <td className="pr-3">{sr.strategy}</td>
                      <td className="pr-3 font-mono">{strategyValue(sr)}</td>
                      <td>
                        <Badge color={sr.passed ? 'green' : 'red'}>{sr.passed ? 'Pass' : 'Fail'}</Badge>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>

            {/* Sources under the faithfulness rows */}
            {group.trials.some(t => (t.scoringStrategy || []).includes('faithfulness')) &&
              group.trials.map(trial => (
                <SourcesBlock key={trial.id} trial={trial} label={multiTrial ? ` · trial ${trial.trial ?? 1}` : ''} />
              ))}

            <ReasoningBlock group={group} open={showReasoningOpen} />

            {/* Expected and actual answers */}
            <div className="mt-3 grid grid-cols-2 gap-4">
              <div>
                <p className="text-xs font-medium text-gray-500 dark:text-zinc-400 mb-1">Expected</p>
                <p className="bg-gray-50 dark:bg-zinc-800 p-3 rounded text-sm whitespace-pre-wrap text-gray-800 dark:text-zinc-200">
                  {group.expectedAnswers.length > 0 ? group.expectedAnswers.join('; ') : 'None (graded against the retrieved passages)'}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-gray-500 dark:text-zinc-400 mb-1">Actual</p>
                {group.trials.map(trial => (
                  <p key={trial.id} className="bg-gray-50 dark:bg-zinc-800 p-3 rounded text-sm whitespace-pre-wrap text-gray-800 dark:text-zinc-200 mb-2">
                    {multiTrial ? `Trial ${trial.trial ?? 1}: ` : ''}{trial.actualResponse || 'No response'}
                  </p>
                ))}
              </div>
            </div>

            {/* The average is secondary and labelled as a mean */}
            <p className="mt-2 text-xs text-gray-500 dark:text-zinc-400">
              Mean of strategy scores: <span className="font-mono">{meanDisplay}</span>
            </p>
          </div>
        );
      })}
    </div>
  );
};

export default EvalRunDetail;
