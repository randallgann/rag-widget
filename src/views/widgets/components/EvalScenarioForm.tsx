import React, { useState } from 'react';
import { ScoringStrategy } from '../../../types/eval';
import { Button } from '../../../components/button';
import { Input } from '../../../components/input';
import { Textarea } from '../../../components/textarea';
import { Checkbox, CheckboxField, CheckboxGroup } from '../../../components/checkbox';
import { Label } from '../../../components/fieldset';
import {
  PlusIcon,
  XMarkIcon,
  CheckIcon,
} from '@heroicons/react/16/solid';

interface EvalScenarioFormProps {
  widgetId: string;
  suiteId: string;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  onSave: () => void;
  onCancel: () => void;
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

const validateScenarioForm = (form: {
  question: string;
  expectedAnswers: string[];
  scoringStrategy: ScoringStrategy[];
  passThreshold: number;
}): FieldErrors => {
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

export const EvalScenarioForm: React.FC<EvalScenarioFormProps> = ({
  widgetId,
  suiteId,
  authenticatedFetch,
  onSave,
  onCancel,
}) => {
  const [question, setQuestion] = useState('');
  const [expectedAnswers, setExpectedAnswers] = useState<string[]>(['']);
  const [scoringStrategy, setScoringStrategy] = useState<ScoringStrategy[]>(['keyword']);
  const [passThreshold, setPassThreshold] = useState(0.70);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

  // --- Expected answers helpers ---
  const handleAddAnswer = () => {
    setExpectedAnswers([...expectedAnswers, '']);
  };

  const handleRemoveAnswer = (index: number) => {
    if (expectedAnswers.length <= 1) return;
    setExpectedAnswers(expectedAnswers.filter((_, i) => i !== index));
  };

  const handleAnswerChange = (index: number, value: string) => {
    const updated = [...expectedAnswers];
    updated[index] = value;
    setExpectedAnswers(updated);
  };

  // --- Scoring strategy toggle ---
  const toggleStrategy = (strategy: ScoringStrategy) => {
    if (scoringStrategy.includes(strategy)) {
      if (scoringStrategy.length > 1) {
        setScoringStrategy(scoringStrategy.filter((s) => s !== strategy));
      }
    } else {
      setScoringStrategy([...scoringStrategy, strategy]);
    }
  };

  // --- Save ---
  const handleSave = async () => {
    const form = { question, expectedAnswers, scoringStrategy, passThreshold };
    const errors = validateScenarioForm(form);
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setIsSaving(true);
    setError(null);
    try {
      const response = await authenticatedFetch(
        `/api/widgets/${widgetId}/eval/scenarios`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            suiteId,
            question: question.trim(),
            expectedAnswers: expectedAnswers.filter((a) => a.trim()),
            scoringStrategy,
            passThreshold,
          }),
        }
      );
      if (!response.ok) {
        const data = await response.json();
        setError(data.message || 'Failed to create scenario');
        return;
      }
      onSave();
    } catch (err: any) {
      setError(err.message || 'Failed to create scenario');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      className="p-4 border border-blue-200 dark:border-blue-800 rounded-lg bg-blue-50/50 dark:bg-blue-900/10 space-y-3"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Question */}
      <div>
        <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
          Question <span className="text-red-500">*</span>
        </label>
        <Textarea
          value={question}
          onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setQuestion(e.target.value)}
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
          {expectedAnswers.map((answer, index) => (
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
              {expectedAnswers.length > 1 && (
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
                checked={scoringStrategy.includes(strategy)}
                onChange={() => toggleStrategy(strategy)}
                color="blue"
              />
              <Label>{STRATEGY_LABELS[strategy]}</Label>
            </CheckboxField>
          ))}
        </CheckboxGroup>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400 italic">
          llm-judge and faithfulness ask the judge model; faithfulness needs no expected answer
        </p>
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
          value={String(passThreshold)}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
            setPassThreshold(parseFloat(e.target.value) || 0)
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
        <Button color="blue" onClick={handleSave} disabled={isSaving}>
          <CheckIcon className="h-4 w-4" data-slot="icon" />
          {isSaving ? 'Saving...' : 'Save'}
        </Button>
        <Button plain onClick={onCancel} disabled={isSaving}>
          Cancel
        </Button>
      </div>
    </div>
  );
};
