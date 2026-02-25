/**
 * GuardrailSettings Component
 *
 * Allows widget owners to configure guardrail settings including:
 * - Mode selection (strict, balanced, permissive, disabled)
 * - Relevance threshold adjustment
 * - Custom rejection messages
 * - Blocked patterns (regex)
 * - Allowed topics (bypass list)
 */

import React, { useState, useEffect, useCallback } from 'react';
import { createLogger } from '../../../utils/logger';
import { Heading } from '../../../components/heading';
import { Text } from '../../../components/text';
import { Badge } from '../../../components/badge';
import { Button } from '../../../components/button';
import { Switch, SwitchField } from '../../../components/switch';
import {
  ShieldCheckIcon,
  InformationCircleIcon,
  PlusIcon,
  XMarkIcon,
  CheckIcon,
  ExclamationTriangleIcon
} from '@heroicons/react/16/solid';

// Types matching backend
type GuardrailMode = 'strict' | 'balanced' | 'permissive' | 'disabled';

interface GuardrailConfig {
  mode: GuardrailMode;
  relevanceThreshold: number;
  customRejectionMessage: string | null;
  blockedPatterns: string[];
  allowedTopics: string[];
  enablePostLLMValidation: boolean;
}

interface ModeThresholds {
  strict: number;
  balanced: number;
  permissive: number;
  disabled: number;
}

interface GuardrailSettingsProps {
  widgetId: string;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  onUpdate?: (config: GuardrailConfig) => void;
}

interface FormState {
  mode: GuardrailMode;
  relevanceThreshold: number;
  customRejectionMessage: string;
  blockedPatterns: string[];
  allowedTopics: string[];
  enablePostLLMValidation: boolean;
}

const MODE_DESCRIPTIONS: Record<GuardrailMode, string> = {
  strict: 'Only allows highly relevant queries. Best for focused, narrow-topic widgets.',
  balanced: 'Good balance between filtering and accessibility. Recommended for most use cases.',
  permissive: 'More lenient filtering. Allows somewhat related queries.',
  disabled: 'No filtering. All queries are passed to the LLM. Use with caution.'
};

const MODE_COLORS: Record<GuardrailMode, 'green' | 'blue' | 'yellow' | 'red'> = {
  strict: 'green',
  balanced: 'blue',
  permissive: 'yellow',
  disabled: 'red'
};

const logger = createLogger('GUARDRAIL_SETTINGS');

export const GuardrailSettings: React.FC<GuardrailSettingsProps> = ({
  widgetId,
  authenticatedFetch,
  onUpdate
}) => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [modeThresholds, setModeThresholds] = useState<ModeThresholds | null>(null);
  const [originalConfig, setOriginalConfig] = useState<FormState | null>(null);
  const [formState, setFormState] = useState<FormState>({
    mode: 'balanced',
    relevanceThreshold: 0.70,
    customRejectionMessage: '',
    blockedPatterns: [],
    allowedTopics: [],
    enablePostLLMValidation: false
  });
  const [newBlockedPattern, setNewBlockedPattern] = useState('');
  const [newAllowedTopic, setNewAllowedTopic] = useState('');
  const [patternError, setPatternError] = useState<string | null>(null);

  // Fetch current configuration
  const fetchConfig = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);

      const response = await authenticatedFetch(`/api/widgets/${widgetId}/guardrails/config`);

      if (!response.ok) {
        throw new Error('Failed to fetch guardrail configuration');
      }

      const data = await response.json();

      if (data.success && data.data) {
        const config = data.data.config;
        const newFormState: FormState = {
          mode: data.data.mode || 'balanced',
          relevanceThreshold: config?.relevanceThreshold ?? 0.70,
          customRejectionMessage: config?.customRejectionMessage || '',
          blockedPatterns: config?.blockedPatterns || [],
          allowedTopics: config?.allowedTopics || [],
          enablePostLLMValidation: config?.enablePostLLMValidation ?? false
        };
        setFormState(newFormState);
        setOriginalConfig(newFormState);
        setModeThresholds(data.data.modeThresholds || null);
      }
    } catch (err: any) {
      logger.error('Error fetching guardrail config', err);
      setError(err.message || 'Failed to load guardrail settings');
    } finally {
      setLoading(false);
    }
  }, [widgetId, authenticatedFetch]);

  // Save configuration
  const saveConfig = async () => {
    try {
      setSaving(true);
      setError(null);
      setSuccess(null);

      const response = await authenticatedFetch(`/api/widgets/${widgetId}/guardrails/config`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          mode: formState.mode,
          relevanceThreshold: formState.relevanceThreshold,
          customRejectionMessage: formState.customRejectionMessage || null,
          blockedPatterns: formState.blockedPatterns,
          allowedTopics: formState.allowedTopics,
          enablePostLLMValidation: formState.enablePostLLMValidation
        })
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || 'Failed to save configuration');
      }

      const data = await response.json();

      if (data.success) {
        setSuccess('Guardrail settings saved successfully');
        setOriginalConfig(formState);
        if (onUpdate && data.data?.config) {
          onUpdate(data.data.config);
        }
        // Clear success message after 3 seconds
        setTimeout(() => setSuccess(null), 3000);
      }
    } catch (err: any) {
      logger.error('Error saving guardrail config', err);
      setError(err.message || 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  };

  // Reset to original values
  const resetForm = () => {
    if (originalConfig) {
      setFormState(originalConfig);
      setError(null);
      setSuccess(null);
    }
  };

  // Handle mode change
  const handleModeChange = (mode: GuardrailMode) => {
    setFormState(prev => ({
      ...prev,
      mode,
      // Update threshold to match mode default
      relevanceThreshold: modeThresholds?.[mode] ?? prev.relevanceThreshold
    }));
  };

  // Handle threshold change
  const handleThresholdChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const value = parseFloat(event.target.value);
    setFormState(prev => ({ ...prev, relevanceThreshold: value }));
  };

  // Validate and add blocked pattern
  const addBlockedPattern = () => {
    const pattern = newBlockedPattern.trim();
    if (!pattern) return;

    // Validate regex
    try {
      new RegExp(pattern);
      setPatternError(null);
    } catch (err) {
      setPatternError('Invalid regex pattern');
      return;
    }

    if (formState.blockedPatterns.includes(pattern)) {
      setPatternError('Pattern already exists');
      return;
    }

    setFormState(prev => ({
      ...prev,
      blockedPatterns: [...prev.blockedPatterns, pattern]
    }));
    setNewBlockedPattern('');
    setPatternError(null);
  };

  // Remove blocked pattern
  const removeBlockedPattern = (pattern: string) => {
    setFormState(prev => ({
      ...prev,
      blockedPatterns: prev.blockedPatterns.filter(p => p !== pattern)
    }));
  };

  // Add allowed topic
  const addAllowedTopic = () => {
    const topic = newAllowedTopic.trim();
    if (!topic) return;

    if (formState.allowedTopics.includes(topic)) return;

    setFormState(prev => ({
      ...prev,
      allowedTopics: [...prev.allowedTopics, topic]
    }));
    setNewAllowedTopic('');
  };

  // Remove allowed topic
  const removeAllowedTopic = (topic: string) => {
    setFormState(prev => ({
      ...prev,
      allowedTopics: prev.allowedTopics.filter(t => t !== topic)
    }));
  };

  // Check if form has changes
  const hasChanges = originalConfig && (
    formState.mode !== originalConfig.mode ||
    formState.relevanceThreshold !== originalConfig.relevanceThreshold ||
    formState.customRejectionMessage !== originalConfig.customRejectionMessage ||
    formState.enablePostLLMValidation !== originalConfig.enablePostLLMValidation ||
    JSON.stringify(formState.blockedPatterns) !== JSON.stringify(originalConfig.blockedPatterns) ||
    JSON.stringify(formState.allowedTopics) !== JSON.stringify(originalConfig.allowedTopics)
  );

  // Load config on mount
  useEffect(() => {
    fetchConfig();
  }, [fetchConfig]);

  if (loading) {
    return (
      <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-700 p-6">
        <div className="animate-pulse">
          <div className="h-6 bg-zinc-200 dark:bg-zinc-700 rounded w-1/3 mb-4"></div>
          <div className="h-20 bg-zinc-200 dark:bg-zinc-700 rounded mb-4"></div>
          <div className="h-10 bg-zinc-200 dark:bg-zinc-700 rounded w-1/4"></div>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-700 p-6">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center space-x-3">
          <ShieldCheckIcon className="w-6 h-6 text-blue-600" />
          <Heading level={3} className="text-lg font-medium">Guardrail Settings</Heading>
          <Badge color={MODE_COLORS[formState.mode]}>
            {formState.mode.charAt(0).toUpperCase() + formState.mode.slice(1)}
          </Badge>
        </div>
      </div>

      {/* Error/Success Messages */}
      {error && (
        <div className="mb-4 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-md flex items-center space-x-2">
          <ExclamationTriangleIcon className="w-5 h-5 text-red-600 dark:text-red-400" />
          <Text className="text-red-800 dark:text-red-200 text-sm">{error}</Text>
        </div>
      )}

      {success && (
        <div className="mb-4 p-3 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-md flex items-center space-x-2">
          <CheckIcon className="w-5 h-5 text-green-600 dark:text-green-400" />
          <Text className="text-green-800 dark:text-green-200 text-sm">{success}</Text>
        </div>
      )}

      {/* Mode Selection */}
      <div className="mb-6">
        <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-3">
          Guardrail Mode
        </label>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {(['strict', 'balanced', 'permissive', 'disabled'] as GuardrailMode[]).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => handleModeChange(mode)}
              className={`p-3 rounded-lg border-2 text-left transition-all ${
                formState.mode === mode
                  ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20'
                  : 'border-zinc-200 dark:border-zinc-700 hover:border-zinc-300 dark:hover:border-zinc-600'
              }`}
            >
              <div className="flex items-center justify-between mb-1">
                <span className={`font-medium text-sm ${
                  formState.mode === mode ? 'text-blue-700 dark:text-blue-300' : 'text-zinc-700 dark:text-zinc-300'
                }`}>
                  {mode.charAt(0).toUpperCase() + mode.slice(1)}
                </span>
                {formState.mode === mode && (
                  <CheckIcon className="w-4 h-4 text-blue-600" />
                )}
              </div>
              <Text className="text-xs text-zinc-500 dark:text-zinc-400 line-clamp-2">
                {MODE_DESCRIPTIONS[mode]}
              </Text>
            </button>
          ))}
        </div>
      </div>

      {/* Relevance Threshold */}
      {formState.mode !== 'disabled' && (
        <div className="mb-6">
          <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">
            Relevance Threshold
          </label>
          <div className="flex items-center space-x-4">
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={formState.relevanceThreshold}
              onChange={handleThresholdChange}
              className="flex-1 h-2 bg-zinc-200 dark:bg-zinc-700 rounded-lg appearance-none cursor-pointer"
            />
            <span className="w-16 text-center text-sm font-mono bg-zinc-100 dark:bg-zinc-800 px-2 py-1 rounded">
              {formState.relevanceThreshold.toFixed(2)}
            </span>
          </div>
          <Text className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
            Higher values require queries to be more relevant to your content. Default for {formState.mode} mode: {modeThresholds?.[formState.mode]?.toFixed(2) || '0.70'}
          </Text>
        </div>
      )}

      {/* Custom Rejection Message */}
      <div className="mb-6">
        <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">
          Custom Rejection Message
        </label>
        <textarea
          value={formState.customRejectionMessage}
          onChange={(e) => setFormState(prev => ({ ...prev, customRejectionMessage: e.target.value }))}
          placeholder="I can only answer questions related to our products and services..."
          className="w-full h-20 p-3 border border-zinc-300 dark:border-zinc-600 rounded-md resize-none focus:ring-2 focus:ring-blue-500 focus:border-transparent dark:bg-zinc-800 dark:text-white text-sm"
        />
        <Text className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          Leave empty to use the default message. This message is shown when a query is rejected.
        </Text>
      </div>

      {/* Blocked Patterns */}
      <div className="mb-6">
        <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">
          Blocked Patterns (Regex)
        </label>
        <div className="flex space-x-2 mb-2">
          <input
            type="text"
            value={newBlockedPattern}
            onChange={(e) => {
              setNewBlockedPattern(e.target.value);
              setPatternError(null);
            }}
            placeholder="e.g., ignore previous|system prompt"
            className="flex-1 px-3 py-2 border border-zinc-300 dark:border-zinc-600 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-transparent dark:bg-zinc-800 dark:text-white text-sm"
            onKeyDown={(e) => e.key === 'Enter' && addBlockedPattern()}
          />
          <Button onClick={addBlockedPattern} color="zinc" className="text-sm">
            <PlusIcon className="w-4 h-4" />
          </Button>
        </div>
        {patternError && (
          <Text className="text-red-600 dark:text-red-400 text-xs mb-2">{patternError}</Text>
        )}
        {formState.blockedPatterns.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {formState.blockedPatterns.map((pattern, index) => (
              <span
                key={index}
                className="inline-flex items-center px-2 py-1 bg-red-100 dark:bg-red-900/30 text-red-800 dark:text-red-200 rounded text-xs font-mono"
              >
                {pattern}
                <button
                  type="button"
                  onClick={() => removeBlockedPattern(pattern)}
                  className="ml-1 hover:text-red-600"
                >
                  <XMarkIcon className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
        )}
        <Text className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
          Queries matching these patterns will be blocked. Used to prevent prompt injection attempts.
        </Text>
      </div>

      {/* Allowed Topics */}
      <div className="mb-6">
        <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">
          Allowed Topics (Bypass Filter)
        </label>
        <div className="flex space-x-2 mb-2">
          <input
            type="text"
            value={newAllowedTopic}
            onChange={(e) => setNewAllowedTopic(e.target.value)}
            placeholder="e.g., pricing, contact info"
            className="flex-1 px-3 py-2 border border-zinc-300 dark:border-zinc-600 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-transparent dark:bg-zinc-800 dark:text-white text-sm"
            onKeyDown={(e) => e.key === 'Enter' && addAllowedTopic()}
          />
          <Button onClick={addAllowedTopic} color="zinc" className="text-sm">
            <PlusIcon className="w-4 h-4" />
          </Button>
        </div>
        {formState.allowedTopics.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {formState.allowedTopics.map((topic, index) => (
              <span
                key={index}
                className="inline-flex items-center px-2 py-1 bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-200 rounded text-xs"
              >
                {topic}
                <button
                  type="button"
                  onClick={() => removeAllowedTopic(topic)}
                  className="ml-1 hover:text-green-600"
                >
                  <XMarkIcon className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
        )}
        <Text className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
          Queries mentioning these topics will bypass the relevance check and be allowed through.
        </Text>
      </div>

      {/* Post-LLM Validation Toggle */}
      <div className="mb-6 p-4 bg-zinc-50 dark:bg-zinc-800 rounded-lg">
        <SwitchField>
          <label className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
            Enable Post-LLM Validation
          </label>
          <Switch
            checked={formState.enablePostLLMValidation}
            onChange={(checked) => setFormState(prev => ({ ...prev, enablePostLLMValidation: checked }))}
            color="blue"
          />
        </SwitchField>
        <Text className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
          When enabled, LLM responses are validated before being returned. This adds latency but provides an extra layer of safety.
        </Text>
      </div>

      {/* Info Box */}
      <div className="mb-6 p-4 border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-900/20 rounded-lg">
        <div className="flex items-start space-x-2">
          <InformationCircleIcon className="w-5 h-5 text-blue-500 flex-shrink-0 mt-0.5" />
          <Text className="text-sm text-blue-700 dark:text-blue-300">
            Guardrails help prevent off-topic queries from consuming LLM tokens. When a query is determined to be
            off-topic based on your content, it will be rejected before reaching the LLM, saving both tokens and
            providing faster responses to users.
          </Text>
        </div>
      </div>

      {/* Action Buttons */}
      <div className="flex items-center justify-between pt-4 border-t border-zinc-200 dark:border-zinc-700">
        <Button
          onClick={resetForm}
          disabled={!hasChanges || saving}
          color="zinc"
          className="text-sm"
        >
          Reset Changes
        </Button>
        <Button
          onClick={saveConfig}
          disabled={!hasChanges || saving}
          color="blue"
          className="text-sm"
        >
          {saving ? (
            <>
              <span className="animate-spin mr-2">⟳</span>
              Saving...
            </>
          ) : (
            <>
              <CheckIcon className="w-4 h-4 mr-1" />
              Save Settings
            </>
          )}
        </Button>
      </div>
    </div>
  );
};

export default GuardrailSettings;
