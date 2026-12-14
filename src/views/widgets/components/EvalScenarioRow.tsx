import React, { useState } from 'react';
import { UnifiedScenario, ScoringStrategy } from '../../../types/eval';
import { DeleteConfirmationDialog } from './DeleteConfirmationDialog';
import { Button } from '../../../components/button';
import { Badge } from '../../../components/badge';
import { Input } from '../../../components/input';
import { Textarea } from '../../../components/textarea';
import { Checkbox, CheckboxField, CheckboxGroup } from '../../../components/checkbox';
import { Label } from '../../../components/fieldset';
import {
  PencilSquareIcon,
  TrashIcon,
  DocumentDuplicateIcon,
  PlusIcon,
  XMarkIcon,
  CheckIcon,
} from '@heroicons/react/16/solid';

interface EvalScenarioRowProps {
  scenario: UnifiedScenario;
  widgetId: string;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  activeRunId: string | null;
  onDataChange: () => void;
}

interface EditForm {
  question: string;
  expectedAnswers: string[];
  scoringStrategy: ScoringStrategy[];
  passThreshold: number;
}

interface FieldErrors {
  question?: string;
  expectedAnswers?: string;
  scoringStrategy?: string;
  passThreshold?: string;
}

// The fourth strategy is labelled with what it checks against (EVAL_FIX_1 R8).
const STRATEGY_LABELS: Record<ScoringStrategy, string> = {
  'keyword': 'keyword',
  'semantic': 'semantic',
  'llm-judge': 'llm-judge',
  'faithfulness': 'faithfulness (against the retrieved sources)',
};

const validateScenarioForm = (form: EditForm): FieldErrors => {
  const errors: FieldErrors = {};
  if (!form.question.trim() || form.question.trim().length < 10) {
    errors.question = 'Question must be at least 10 characters';
  } else if (form.question.length > 2000) {
    errors.question = 'Question must be 2000 characters or fewer';
  }
  const filtered = form.expectedAnswers.filter((a) => a.trim());
  // Faithfulness alone grades against the retrieved passages and needs no expected answer (EVAL_FIX_1 R7).
  const faithfulnessOnly = form.scoringStrategy.length === 1 && form.scoringStrategy[0] === 'faithfulness';
  if (filtered.length === 0 && !faithfulnessOnly) {
    errors.expectedAnswers = 'At least 1 expected answer is required, unless faithfulness is the only strategy';
  } else if (filtered.some((a) => a.trim().length > 5000)) {
    errors.expectedAnswers = 'Each answer must be 5000 characters or fewer';
  }
  if (form.scoringStrategy.length === 0) {
    errors.scoringStrategy = 'At least 1 scoring strategy is required';
  }
  if (form.passThreshold < 0 || form.passThreshold > 1) {
    errors.passThreshold = 'Pass threshold must be between 0 and 1';
  }
  return errors;
};

export const EvalScenarioRow: React.FC<EvalScenarioRowProps> = ({
  scenario,
  widgetId,
  authenticatedFetch,
  activeRunId,
  onDataChange,
}) => {
  const [isEditing, setIsEditing] = useState(false);
  const [editForm, setEditForm] = useState<EditForm>({
    question: '',
    expectedAnswers: [''],
    scoringStrategy: ['keyword'],
    passThreshold: 0.7,
  });
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isForking, setIsForking] = useState(false);

  const isFileBased = scenario.source === 'file';

  // --- Edit mode ---
  const handleEditStart = () => {
    setEditForm({
      question: scenario.question,
      expectedAnswers: scenario.expectedAnswers.length > 0 ? [...scenario.expectedAnswers] : [''],
      scoringStrategy: [...scenario.scoringStrategy],
      passThreshold: scenario.passThreshold,
    });
    setFieldErrors({});
    setError(null);
    setIsEditing(true);
  };

  const handleEditSave = async () => {
    const errors = validateScenarioForm(editForm);
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setIsSaving(true);
    setError(null);
    try {
      const response = await authenticatedFetch(
        `/api/widgets/${widgetId}/eval/scenarios/${scenario.id}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            question: editForm.question.trim(),
            expectedAnswers: editForm.expectedAnswers.filter((a) => a.trim()),
            scoringStrategy: editForm.scoringStrategy,
            passThreshold: editForm.passThreshold,
          }),
        }
      );
      if (!response.ok) {
        const data = await response.json();
        setError(data.message || 'Failed to update scenario');
        return;
      }
      setIsEditing(false);
      setFieldErrors({});
      onDataChange();
    } catch (err: any) {
      setError(err.message || 'Failed to update scenario');
    } finally {
      setIsSaving(false);
    }
  };

  const handleEditCancel = () => {
    setIsEditing(false);
    setEditForm({
      question: '',
      expectedAnswers: [''],
      scoringStrategy: ['keyword'],
      passThreshold: 0.7,
    });
    setFieldErrors({});
    setError(null);
  };

  // --- Delete ---
  const handleDeleteConfirm = async () => {
    setIsDeleting(true);
    try {
      const response = await authenticatedFetch(
        `/api/widgets/${widgetId}/eval/scenarios/${scenario.id}`,
        { method: 'DELETE' }
      );
      if (!response.ok) {
        const data = await response.json();
        setError(data.message || 'Failed to delete scenario');
        setShowDeleteConfirm(false);
        return;
      }
      setShowDeleteConfirm(false);
      onDataChange();
    } catch (err: any) {
      setError(err.message || 'Failed to delete scenario');
      setShowDeleteConfirm(false);
    } finally {
      setIsDeleting(false);
    }
  };

  // --- Fork ---
  const handleFork = async () => {
    setIsForking(true);
    setError(null);
    try {
      const response = await authenticatedFetch(
        `/api/widgets/${widgetId}/eval/scenarios/fork`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            question: scenario.question + ' (copy)',
            expectedAnswers: scenario.expectedAnswers,
            scoringStrategy: scenario.scoringStrategy,
            passThreshold: scenario.passThreshold,
            sourceFile: scenario.sourceFile,
            suiteId: scenario.suiteId,
          }),
        }
      );
      if (!response.ok) {
        const data = await response.json();
        setError(data.message || 'Failed to fork scenario');
        return;
      }
      onDataChange();
    } catch (err: any) {
      setError(err.message || 'Failed to fork scenario');
    } finally {
      setIsForking(false);
    }
  };

  // --- Expected answers helpers ---
  const handleAddAnswer = () => {
    setEditForm({ ...editForm, expectedAnswers: [...editForm.expectedAnswers, ''] });
  };

  const handleRemoveAnswer = (index: number) => {
    if (editForm.expectedAnswers.length <= 1) return;
    const updated = editForm.expectedAnswers.filter((_, i) => i !== index);
    setEditForm({ ...editForm, expectedAnswers: updated });
  };

  const handleAnswerChange = (index: number, value: string) => {
    const updated = [...editForm.expectedAnswers];
    updated[index] = value;
    setEditForm({ ...editForm, expectedAnswers: updated });
  };

  // --- Scoring strategy toggle ---
  const toggleStrategy = (strategy: ScoringStrategy) => {
    const current = editForm.scoringStrategy;
    if (current.includes(strategy)) {
      if (current.length > 1) {
        setEditForm({ ...editForm, scoringStrategy: current.filter((s) => s !== strategy) });
      }
    } else {
      setEditForm({ ...editForm, scoringStrategy: [...current, strategy] });
    }
  };

  // --- Truncate helper ---
  const truncate = (text: string, maxLen: number) =>
    text.length > maxLen ? text.slice(0, maxLen) + '...' : text;

  // --- Edit mode rendering ---
  if (isEditing) {
    return (
      <div
        className="p-4 space-y-3 bg-amber-50/50 dark:bg-amber-900/10 rounded-lg border border-amber-200 dark:border-amber-800"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Question */}
        <div>
          <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
            Question <span className="text-red-500">*</span>
          </label>
          <Textarea
            value={editForm.question}
            onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
              setEditForm({ ...editForm, question: e.target.value })
            }
            placeholder="Enter the evaluation question (10-2000 characters)"
            rows={2}
          />
          {fieldErrors.question && (
            <p className="mt-1 text-xs text-red-600 dark:text-red-400">{fieldErrors.question}</p>
          )}
        </div>

        {/* Expected Answers */}
        <div>
          <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
            Expected Answers <span className="text-red-500">*</span>
          </label>
          <div className="space-y-2">
            {editForm.expectedAnswers.map((answer, index) => (
              <div key={index} className="flex items-center gap-2">
                <div className="flex-1">
                  <Input
                    value={answer}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      handleAnswerChange(index, e.target.value)
                    }
                    placeholder={`Answer ${index + 1}`}
                  />
                </div>
                {editForm.expectedAnswers.length > 1 && (
                  <button
                    onClick={() => handleRemoveAnswer(index)}
                    className="p-1 text-zinc-400 hover:text-red-600 dark:hover:text-red-400 transition-colors"
                    title="Remove answer"
                  >
                    <XMarkIcon className="h-4 w-4" />
                  </button>
                )}
              </div>
            ))}
          </div>
          <Button plain onClick={handleAddAnswer} className="mt-2">
            <PlusIcon className="h-4 w-4" data-slot="icon" />
            Add Answer
          </Button>
          {fieldErrors.expectedAnswers && (
            <p className="mt-1 text-xs text-red-600 dark:text-red-400">
              {fieldErrors.expectedAnswers}
            </p>
          )}
        </div>

        {/* Scoring Strategies */}
        <div>
          <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
            Scoring Strategies <span className="text-red-500">*</span>
          </label>
          <CheckboxGroup>
            {(['keyword', 'semantic', 'llm-judge', 'faithfulness'] as ScoringStrategy[]).map((strategy) => (
              <CheckboxField key={strategy}>
                <Checkbox
                  checked={editForm.scoringStrategy.includes(strategy)}
                  onChange={() => toggleStrategy(strategy)}
                  color="blue"
                />
                <Label>{STRATEGY_LABELS[strategy]}</Label>
              </CheckboxField>
            ))}
          </CheckboxGroup>
          {fieldErrors.scoringStrategy && (
            <p className="mt-1 text-xs text-red-600 dark:text-red-400">
              {fieldErrors.scoringStrategy}
            </p>
          )}
        </div>

        {/* Pass Threshold */}
        <div>
          <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
            Pass Threshold
          </label>
          <Input
            type="number"
            value={String(editForm.passThreshold)}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
              setEditForm({ ...editForm, passThreshold: parseFloat(e.target.value) || 0 })
            }
            min={0}
            max={1}
            step={0.01}
          />
          {fieldErrors.passThreshold && (
            <p className="mt-1 text-xs text-red-600 dark:text-red-400">
              {fieldErrors.passThreshold}
            </p>
          )}
        </div>

        {/* Error display */}
        {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}

        {/* Save / Cancel */}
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
    );
  }

  // --- Display mode ---
  return (
    <>
      <div
        className={`flex items-center px-3 py-2 rounded-lg ${
          isFileBased
            ? 'opacity-75 bg-gray-50 dark:bg-zinc-800/50'
            : 'bg-white dark:bg-zinc-900'
        }`}
      >
        {/* Question text */}
        <span
          className="text-sm text-zinc-800 dark:text-zinc-200 flex-1 mr-3"
          title={scenario.question}
        >
          {truncate(scenario.question, 100)}
        </span>

        {/* Answer count */}
        <span className="text-xs text-zinc-500 dark:text-zinc-400 mr-3 whitespace-nowrap">
          {scenario.expectedAnswers.length} answer{scenario.expectedAnswers.length !== 1 ? 's' : ''}
        </span>

        {/* Strategy badges */}
        <div className="flex gap-1 mr-3">
          {scenario.scoringStrategy.map((strategy) => (
            <Badge key={strategy} color="blue">
              {strategy}
            </Badge>
          ))}
        </div>

        {/* Threshold */}
        <span className="text-xs text-zinc-500 dark:text-zinc-400 mr-3 whitespace-nowrap">
          {Math.round(scenario.passThreshold * 100)}%
        </span>

        {/* File-based badge */}
        {isFileBased && (
          <Badge color="zinc" className="mr-2">
            Read-only
          </Badge>
        )}

        {/* Action buttons */}
        {isFileBased ? (
          <Button
            plain
            onClick={handleFork}
            disabled={isForking}
            title="Fork into editable copy"
          >
            <DocumentDuplicateIcon className="h-4 w-4" data-slot="icon" />
            {isForking ? 'Forking...' : 'Fork'}
          </Button>
        ) : (
          <>
            <button
              onClick={(e) => {
                e.stopPropagation();
                handleEditStart();
              }}
              className="p-1 text-zinc-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors"
              title="Edit scenario"
            >
              <PencilSquareIcon className="h-4 w-4" />
            </button>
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
                  setShowDeleteConfirm(true);
                }}
                className="p-1 text-zinc-400 hover:text-red-600 dark:hover:text-red-400 transition-colors ml-1"
                title="Delete scenario"
              >
                <TrashIcon className="h-4 w-4" />
              </button>
            )}
          </>
        )}
      </div>

      {/* Inline error display */}
      {error && (
        <p className="text-xs text-red-600 dark:text-red-400 ml-3 mt-1">{error}</p>
      )}

      {/* Delete confirmation dialog */}
      <DeleteConfirmationDialog
        isOpen={showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(false)}
        onConfirm={handleDeleteConfirm}
        title="Delete Scenario"
        description="This will permanently delete this scenario."
        isDeleting={isDeleting}
      />
    </>
  );
};
