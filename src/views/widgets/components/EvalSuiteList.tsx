import React, { useState, useEffect, useCallback } from 'react';
import { UnifiedScenario } from '../../../types/eval';
import { DeleteConfirmationDialog } from './DeleteConfirmationDialog';
import { EvalScenarioRow } from './EvalScenarioRow';
import { EvalScenarioForm } from './EvalScenarioForm';
import { Button } from '../../../components/button';
import { Badge } from '../../../components/badge';
import { Input } from '../../../components/input';
import { Textarea } from '../../../components/textarea';
import {
  PlusIcon,
  PencilSquareIcon,
  TrashIcon,
  ChevronRightIcon,
  ChevronDownIcon,
  CheckIcon,
} from '@heroicons/react/16/solid';

interface EvalSuiteSummary {
  id: string;
  name: string;
  description: string | null;
  judgePrompt: string | null;
  /** NUMERIC(3,2) from the API, often as a string: share of trials that must pass (EVAL_FIX_1 R6) */
  minPassRate?: number | string | null;
  createdAt: string;
  updatedAt: string;
}

interface EvalSuiteListProps {
  widgetId: string;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  activeRunId: string | null;
  onDataChange?: () => void;
}

interface FormErrors {
  name?: string;
  description?: string;
  judgePrompt?: string;
  minPassRate?: string;
}

interface SuiteForm {
  name: string;
  description: string;
  judgePrompt: string;
  /** Minimum pass rate as a whole percentage, as typed (EVAL_FIX_1 R8) */
  minPassRate: string;
}

const EMPTY_FORM: SuiteForm = { name: '', description: '', judgePrompt: '', minPassRate: '100' };

// A custom judge prompt must contain all three placeholders (EVAL_FIX_1 R7; the API checks the same).
const JUDGE_PLACEHOLDERS = ['{question}', '{expectedAnswer}', '{response}'];

const toPercent = (rate: number | string | null | undefined): string =>
  rate === null || rate === undefined || rate === '' ? '100' : String(Math.round(Number(rate) * 100));

const validateSuiteForm = (form: SuiteForm): FormErrors => {
  const errors: FormErrors = {};
  if (!form.name.trim()) {
    errors.name = 'Name is required';
  } else if (form.name.length > 100) {
    errors.name = 'Name must be 100 characters or fewer';
  }
  if (form.description.length > 500) {
    errors.description = 'Description must be 500 characters or fewer';
  }
  if (form.judgePrompt.length > 4000) {
    errors.judgePrompt = 'Judge prompt must be 4000 characters or fewer';
  } else if (form.judgePrompt.trim()) {
    const missing = JUDGE_PLACEHOLDERS.filter(p => !form.judgePrompt.includes(p));
    if (missing.length > 0) {
      errors.judgePrompt = `Judge prompt is missing placeholder(s): ${missing.join(', ')}`;
    }
  }
  const rate = Number(form.minPassRate);
  if (form.minPassRate.trim() === '' || !Number.isInteger(rate) || rate < 0 || rate > 100) {
    errors.minPassRate = 'Minimum pass rate must be a whole number from 0 to 100';
  }
  return errors;
};

export const EvalSuiteList: React.FC<EvalSuiteListProps> = ({
  widgetId,
  authenticatedFetch,
  activeRunId,
  onDataChange,
}) => {
  const [suites, setSuites] = useState<EvalSuiteSummary[]>([]);
  const [scenarios, setScenarios] = useState<UnifiedScenario[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedSuiteId, setExpandedSuiteId] = useState<string | null>(null);
  const [editingSuiteId, setEditingSuiteId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<SuiteForm>(EMPTY_FORM);
  const [editErrors, setEditErrors] = useState<FormErrors>({});
  const [isCreating, setIsCreating] = useState(false);
  const [createForm, setCreateForm] = useState<SuiteForm>(EMPTY_FORM);
  const [createErrors, setCreateErrors] = useState<FormErrors>({});
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    id: string;
    name: string;
    scenarioNames: string[];
  } | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [creatingScenarioInSuiteId, setCreatingScenarioInSuiteId] = useState<string | null>(null);
  const [fileBasedExpanded, setFileBasedExpanded] = useState(false);

  const fetchData = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const [suitesResponse, scenariosResponse] = await Promise.all([
        authenticatedFetch(`/api/widgets/${widgetId}/eval/suites`),
        authenticatedFetch(`/api/widgets/${widgetId}/eval/scenarios`),
      ]);

      if (!suitesResponse.ok) {
        throw new Error('Failed to fetch suites');
      }
      if (!scenariosResponse.ok) {
        throw new Error('Failed to fetch scenarios');
      }

      const suitesData = await suitesResponse.json();
      const scenariosData = await scenariosResponse.json();

      setSuites(suitesData.data?.suites || []);
      setScenarios(scenariosData.data?.scenarios || []);
    } catch (err: any) {
      setError(err.message || 'Failed to load data');
    } finally {
      setIsLoading(false);
    }
  }, [widgetId, authenticatedFetch]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const getScenariosForSuite = (suiteId: string): UnifiedScenario[] => {
    const filtered = scenarios.filter((s) => s.suiteId === suiteId);
    // Database scenarios first, then file-based; within each group sort by createdAt ascending
    return filtered.sort((a, b) => {
      if (a.source !== b.source) {
        return a.source === 'database' ? -1 : 1;
      }
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    });
  };

  // --- Create suite ---
  const handleCreateSave = async () => {
    const errors = validateSuiteForm(createForm);
    setCreateErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setIsSaving(true);
    setSaveError(null);
    try {
      const response = await authenticatedFetch(`/api/widgets/${widgetId}/eval/suites`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: createForm.name.trim(),
          description: createForm.description.trim() || null,
          judgePrompt: createForm.judgePrompt.trim() || null,
          minPassRate: Number(createForm.minPassRate) / 100,
        }),
      });
      if (!response.ok) {
        const data = await response.json();
        setSaveError(data.message || 'Failed to create suite');
        return;
      }
      setIsCreating(false);
      setCreateForm(EMPTY_FORM);
      setCreateErrors({});
      await fetchData();
      onDataChange?.();
    } catch (err: any) {
      setSaveError(err.message || 'Failed to create suite');
    } finally {
      setIsSaving(false);
    }
  };

  const handleCreateCancel = () => {
    setIsCreating(false);
    setCreateForm(EMPTY_FORM);
    setCreateErrors({});
    setSaveError(null);
  };

  // --- Edit suite ---
  const handleEditStart = (suite: EvalSuiteSummary) => {
    setEditingSuiteId(suite.id);
    setEditForm({
      name: suite.name,
      description: suite.description || '',
      judgePrompt: suite.judgePrompt || '',
      minPassRate: toPercent(suite.minPassRate),
    });
    setEditErrors({});
    setSaveError(null);
  };

  const handleEditSave = async () => {
    if (!editingSuiteId) return;

    const errors = validateSuiteForm(editForm);
    setEditErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setIsSaving(true);
    setSaveError(null);
    try {
      const response = await authenticatedFetch(
        `/api/widgets/${widgetId}/eval/suites/${editingSuiteId}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: editForm.name.trim(),
            description: editForm.description.trim() || null,
            judgePrompt: editForm.judgePrompt.trim() || null,
            minPassRate: Number(editForm.minPassRate) / 100,
          }),
        }
      );
      if (!response.ok) {
        const data = await response.json();
        setSaveError(data.message || 'Failed to update suite');
        return;
      }
      setEditingSuiteId(null);
      setEditErrors({});
      await fetchData();
      onDataChange?.();
    } catch (err: any) {
      setSaveError(err.message || 'Failed to update suite');
    } finally {
      setIsSaving(false);
    }
  };

  const handleEditCancel = () => {
    setEditingSuiteId(null);
    setEditForm(EMPTY_FORM);
    setEditErrors({});
    setSaveError(null);
  };

  // --- Delete suite ---
  const handleDeleteClick = (suite: EvalSuiteSummary) => {
    const suiteScenarios = getScenariosForSuite(suite.id);
    setDeleteTarget({
      id: suite.id,
      name: suite.name,
      scenarioNames: suiteScenarios.map((s) => s.question),
    });
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;

    setIsDeleting(true);
    try {
      const response = await authenticatedFetch(
        `/api/widgets/${widgetId}/eval/suites/${deleteTarget.id}`,
        { method: 'DELETE' }
      );
      if (!response.ok) {
        const data = await response.json();
        setError(data.message || 'Failed to delete suite');
      }
      setDeleteTarget(null);
      await fetchData();
      onDataChange?.();
    } catch (err: any) {
      setError(err.message || 'Failed to delete suite');
    } finally {
      setIsDeleting(false);
    }
  };

  const handleDeleteCancel = () => {
    setDeleteTarget(null);
  };

  // --- Accordion toggle ---
  const toggleExpand = (suiteId: string) => {
    setExpandedSuiteId((prev) => (prev === suiteId ? null : suiteId));
  };

  if (isLoading) {
    return (
      <div className="text-sm text-gray-500 dark:text-zinc-400">Loading suites...</div>
    );
  }

  if (error) {
    return (
      <div className="p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
        <p className="text-red-700 dark:text-red-400 text-sm">{error}</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Create Suite button */}
      <div className="flex justify-start">
        <Button
          color="blue"
          onClick={() => {
            setIsCreating(true);
            setSaveError(null);
          }}
          disabled={isCreating}
        >
          <PlusIcon className="h-4 w-4" data-slot="icon" />
          Create Suite
        </Button>
      </div>

      {/* Create suite inline form */}
      {isCreating && (
        <div className="p-4 border border-blue-200 dark:border-blue-800 rounded-lg bg-blue-50/50 dark:bg-blue-900/10 space-y-3">
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              Name <span className="text-red-500">*</span>
            </label>
            <Input
              value={createForm.name}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                setCreateForm({ ...createForm, name: e.target.value })
              }
              placeholder="Suite name"
            />
            {createErrors.name && (
              <p className="mt-1 text-xs text-red-600 dark:text-red-400">{createErrors.name}</p>
            )}
          </div>
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              Description
            </label>
            <Textarea
              value={createForm.description}
              onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                setCreateForm({ ...createForm, description: e.target.value })
              }
              placeholder="Optional description"
              rows={2}
            />
            {createErrors.description && (
              <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                {createErrors.description}
              </p>
            )}
          </div>
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              Judge Prompt
            </label>
            <Textarea
              value={createForm.judgePrompt}
              onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                setCreateForm({ ...createForm, judgePrompt: e.target.value })
              }
              placeholder="Optional judge prompt"
              rows={3}
            />
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Optional prompt for the LLM judge scorer. It must contain {'{question}'}, {'{expectedAnswer}'} and {'{response}'}.
            </p>
            {createErrors.judgePrompt && (
              <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                {createErrors.judgePrompt}
              </p>
            )}
          </div>
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              Minimum pass rate (%)
            </label>
            <Input
              type="number"
              min={0}
              max={100}
              step={1}
              value={createForm.minPassRate}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                setCreateForm({ ...createForm, minPassRate: e.target.value })
              }
            />
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Share of a scenario&apos;s trials that must pass for the scenario to pass. 100 means every trial, 67 means two of three, 60 means three of five.
            </p>
            {createErrors.minPassRate && (
              <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                {createErrors.minPassRate}
              </p>
            )}
          </div>
          {saveError && (
            <p className="text-sm text-red-600 dark:text-red-400">{saveError}</p>
          )}
          <div className="flex items-center gap-2">
            <Button color="blue" onClick={handleCreateSave} disabled={isSaving}>
              <CheckIcon className="h-4 w-4" data-slot="icon" />
              {isSaving ? 'Saving...' : 'Save'}
            </Button>
            <Button plain onClick={handleCreateCancel} disabled={isSaving}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {/* Suite list */}
      {suites.length === 0 && !isCreating ? (
        <div className="text-center py-8 text-sm text-zinc-500 dark:text-zinc-400">
          No suites yet. Click "Create Suite" to get started.
        </div>
      ) : (
        <div className="space-y-2">
          {suites.map((suite) => {
            const suiteScenarios = getScenariosForSuite(suite.id);
            const isExpanded = expandedSuiteId === suite.id;
            const isEditing = editingSuiteId === suite.id;

            return (
              <div
                key={suite.id}
                className="border border-zinc-200 dark:border-zinc-700 rounded-lg overflow-hidden"
              >
                {/* Suite header row */}
                {isEditing ? (
                  /* Edit mode */
                  <div
                    className="p-4 space-y-3 bg-amber-50/50 dark:bg-amber-900/10"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div>
                      <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                        Name <span className="text-red-500">*</span>
                      </label>
                      <Input
                        value={editForm.name}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setEditForm({ ...editForm, name: e.target.value })
                        }
                        placeholder="Suite name"
                      />
                      {editErrors.name && (
                        <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                          {editErrors.name}
                        </p>
                      )}
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                        Description
                      </label>
                      <Textarea
                        value={editForm.description}
                        onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                          setEditForm({ ...editForm, description: e.target.value })
                        }
                        placeholder="Optional description"
                        rows={2}
                      />
                      {editErrors.description && (
                        <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                          {editErrors.description}
                        </p>
                      )}
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                        Judge Prompt
                      </label>
                      <Textarea
                        value={editForm.judgePrompt}
                        onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                          setEditForm({ ...editForm, judgePrompt: e.target.value })
                        }
                        placeholder="Optional judge prompt"
                        rows={3}
                      />
                      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                        Optional prompt for the LLM judge scorer. It must contain {'{question}'},
                        {' {expectedAnswer}'} and {'{response}'}.
                      </p>
                      {editErrors.judgePrompt && (
                        <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                          {editErrors.judgePrompt}
                        </p>
                      )}
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                        Minimum pass rate (%)
                      </label>
                      <Input
                        type="number"
                        min={0}
                        max={100}
                        step={1}
                        value={editForm.minPassRate}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setEditForm({ ...editForm, minPassRate: e.target.value })
                        }
                      />
                      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                        Share of a scenario&apos;s trials that must pass for the scenario to pass. 100 means every trial, 67 means two of three, 60 means three of five.
                      </p>
                      {editErrors.minPassRate && (
                        <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                          {editErrors.minPassRate}
                        </p>
                      )}
                    </div>
                    {saveError && (
                      <p className="text-sm text-red-600 dark:text-red-400">{saveError}</p>
                    )}
                    <div className="flex items-center gap-2">
                      <Button color="blue" onClick={handleEditSave} disabled={isSaving}>
                        <CheckIcon className="h-4 w-4" data-slot="icon" />
                        {isSaving ? 'Saving...' : 'Save'}
                      </Button>
                      <Button plain onClick={handleEditCancel} disabled={isSaving}>
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : (
                  /* Display mode */
                  <div className="flex items-center px-4 py-3 bg-white dark:bg-zinc-900">
                    {/* Chevron toggle */}
                    <button
                      onClick={() => toggleExpand(suite.id)}
                      className="mr-2 text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-300"
                    >
                      {isExpanded ? (
                        <ChevronDownIcon className="h-4 w-4" />
                      ) : (
                        <ChevronRightIcon className="h-4 w-4" />
                      )}
                    </button>

                    {/* Suite name */}
                    <span className="text-sm font-medium text-zinc-900 dark:text-white flex-1">
                      {suite.name}
                    </span>

                    {/* Scenario count badge */}
                    <Badge color="zinc" className="mr-3">
                      {suiteScenarios.length} scenario{suiteScenarios.length !== 1 ? 's' : ''}
                    </Badge>

                    {/* Edit button */}
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleEditStart(suite);
                      }}
                      className="p-1 text-zinc-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors"
                      title="Edit suite"
                    >
                      <PencilSquareIcon className="h-4 w-4" />
                    </button>

                    {/* Delete button */}
                    {activeRunId ? (
                      <span title="Cannot delete during active eval run">
                        <button
                          disabled
                          className="p-1 text-zinc-300 dark:text-zinc-600 cursor-not-allowed ml-1"
                        >
                          <TrashIcon className="h-4 w-4" />
                        </button>
                      </span>
                    ) : (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteClick(suite);
                        }}
                        className="p-1 text-zinc-400 hover:text-red-600 dark:hover:text-red-400 transition-colors ml-1"
                        title="Delete suite"
                      >
                        <TrashIcon className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                )}

                {/* Expanded content: scenarios */}
                {isExpanded && !isEditing && (
                  <div className="border-t border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800/50">
                    {suite.description && (
                      <p className="text-xs text-zinc-500 dark:text-zinc-400 px-4 pt-3 mb-2">
                        {suite.description}
                      </p>
                    )}
                    <div className="pl-8 py-3 pr-4 space-y-2">
                      {/* Add Scenario button */}
                      <div className="mb-2">
                        <Button
                          plain
                          onClick={() => setCreatingScenarioInSuiteId(suite.id)}
                          disabled={creatingScenarioInSuiteId === suite.id}
                        >
                          <PlusIcon className="h-4 w-4" data-slot="icon" />
                          Add Scenario
                        </Button>
                      </div>

                      {/* Create scenario form */}
                      {creatingScenarioInSuiteId === suite.id && (
                        <EvalScenarioForm
                          widgetId={widgetId}
                          suiteId={suite.id}
                          authenticatedFetch={authenticatedFetch}
                          onSave={() => {
                            setCreatingScenarioInSuiteId(null);
                            fetchData();
                            onDataChange?.();
                          }}
                          onCancel={() => setCreatingScenarioInSuiteId(null)}
                        />
                      )}

                      {/* Scenario rows */}
                      {suiteScenarios.length > 0 ? (
                        suiteScenarios.map((scenario) => (
                          <EvalScenarioRow
                            key={scenario.id}
                            scenario={scenario}
                            widgetId={widgetId}
                            authenticatedFetch={authenticatedFetch}
                            activeRunId={activeRunId}
                            onDataChange={() => { fetchData(); onDataChange?.(); }}
                          />
                        ))
                      ) : (
                        !creatingScenarioInSuiteId && (
                          <p className="text-sm text-zinc-500 dark:text-zinc-400 italic">
                            No scenarios yet. Add one to get started.
                          </p>
                        )
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* File-based scenarios section */}
      {(() => {
        const fileScenarios = scenarios.filter((s) => s.source === 'file');
        if (fileScenarios.length === 0) return null;
        return (
          <div className="border border-zinc-200 dark:border-zinc-700 rounded-lg overflow-hidden opacity-75">
            <div className="flex items-center px-4 py-3 bg-gray-50 dark:bg-zinc-800/50">
              <button
                onClick={() => setFileBasedExpanded((prev) => !prev)}
                className="mr-2 text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-300"
              >
                {fileBasedExpanded ? (
                  <ChevronDownIcon className="h-4 w-4" />
                ) : (
                  <ChevronRightIcon className="h-4 w-4" />
                )}
              </button>
              <span className="text-sm font-medium text-zinc-900 dark:text-white flex-1">
                File-based Scenarios
              </span>
              <Badge color="zinc" className="mr-3">
                {fileScenarios.length} scenario{fileScenarios.length !== 1 ? 's' : ''}
              </Badge>
              <Badge color="blue">Read-only</Badge>
            </div>
            {fileBasedExpanded && (
              <div className="border-t border-zinc-200 dark:border-zinc-700 bg-gray-50 dark:bg-zinc-800/50">
                <div className="pl-8 py-3 pr-4 space-y-2">
                  {fileScenarios.map((scenario) => (
                    <EvalScenarioRow
                      key={scenario.id}
                      scenario={scenario}
                      widgetId={widgetId}
                      authenticatedFetch={authenticatedFetch}
                      activeRunId={activeRunId}
                      onDataChange={() => { fetchData(); onDataChange?.(); }}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {/* Delete confirmation dialog */}
      <DeleteConfirmationDialog
        isOpen={deleteTarget !== null}
        onClose={handleDeleteCancel}
        onConfirm={handleDeleteConfirm}
        title="Delete Suite"
        description={
          deleteTarget
            ? `This will permanently delete the suite and ${deleteTarget.scenarioNames.length} scenario(s):`
            : ''
        }
        itemNames={deleteTarget?.scenarioNames}
        isDeleting={isDeleting}
      />
    </div>
  );
};
