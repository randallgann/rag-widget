import React, { useState, useEffect } from 'react';
import { modelsService } from '../services/modelsService';
import { configService } from '../services/configService';
import { AvailableModel } from '../types/api';
import { Button } from './button';
import { Heading } from './heading';
import { Text } from './text';
import { Badge } from './badge';
import {
  CpuChipIcon,
  CheckIcon,
  InformationCircleIcon,
  ExclamationTriangleIcon
} from '@heroicons/react/16/solid';

interface ModelSelectorProps {
  contextId: string;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  onUpdate?: (selectedModelId: string) => void;
  userId?: string;
  userName?: string;
}

interface ModelSelectorState {
  contextId: string;
  availableModels: AvailableModel[];
  selectedModelId: string | null;
  currentModel: AvailableModel | null;
  isDefault: boolean;
  isLoading: boolean;
  isSaving: boolean;
  error: string | null;
}

// Cost tier colors and labels
const costTierConfig: Record<string, { color: 'green' | 'yellow' | 'red'; label: string }> = {
  low: { color: 'green', label: 'Low Cost' },
  medium: { color: 'yellow', label: 'Medium Cost' },
  high: { color: 'red', label: 'High Cost' }
};

export const ModelSelector: React.FC<ModelSelectorProps> = ({
  contextId,
  authenticatedFetch,
  onUpdate,
  userId,
  userName
}) => {
  const [state, setState] = useState<ModelSelectorState>({
    contextId,
    availableModels: [],
    selectedModelId: null,
    currentModel: null,
    isDefault: true,
    isLoading: true,
    isSaving: false,
    error: null
  });

  // Create a simple logger
  const logger = {
    debug: (message: string, data?: any) => {
      if (process.env.NODE_ENV !== 'production') {
        console.log(`[MODEL_SELECTOR DEBUG] ${message}`, data || '');
      }
    },
    error: (message: string, data?: any) => {
      console.error(`[MODEL_SELECTOR ERROR] ${message}`, data || '');
    }
  };

  // Get authentication token
  const getAuthToken = async (): Promise<string> => {
    try {
      const tokenResponse = await authenticatedFetch('/api/auth/token');
      const tokenData = await tokenResponse.json();
      const accessToken = tokenData.accessToken;

      if (!accessToken) {
        throw new Error('Failed to get access token');
      }

      return accessToken;
    } catch (error) {
      logger.error('Error getting auth token:', error);
      throw error;
    }
  };

  // Load available models and current selection
  const loadModels = async () => {
    if (!userId || !userName) {
      logger.debug('Cannot load models without user info', { userId, userName });
      return;
    }

    try {
      setState(prev => ({ ...prev, isLoading: true, error: null }));

      // Get chat configuration and set the API URL
      const config = await configService.getChatConfig();
      modelsService.setApiUrl(config.chatApiUrl);
      logger.debug(`Models API URL configured: ${config.chatApiUrl}`);

      // Get authentication token
      const accessToken = await getAuthToken();

      // Fetch available models and current selection in parallel
      const [availableModels, selectedModelResponse] = await Promise.all([
        modelsService.getAvailableModels(accessToken, userId, userName),
        modelsService.getSelectedModel(contextId, accessToken, userId, userName)
      ]);

      logger.debug('Available models loaded:', availableModels);
      logger.debug('Selected model response:', selectedModelResponse);

      setState(prev => ({
        ...prev,
        availableModels,
        selectedModelId: selectedModelResponse.selectedModelId,
        currentModel: selectedModelResponse.model,
        isDefault: selectedModelResponse.isDefault,
        isLoading: false
      }));
    } catch (error: any) {
      logger.error('Failed to load models:', error);
      setState(prev => ({
        ...prev,
        error: error.message || 'Failed to load models',
        isLoading: false
      }));
    }
  };

  // Handle model selection
  const handleSelectModel = async (modelId: string) => {
    if (!userId || !userName) {
      logger.error('Cannot select model without user info', { userId, userName });
      return;
    }

    try {
      setState(prev => ({ ...prev, isSaving: true, error: null }));

      const accessToken = await getAuthToken();

      const response = await modelsService.updateSelectedModel(
        { contextId, modelId },
        accessToken,
        userId,
        userName
      );

      logger.debug('Model selection updated:', response);

      // Find the selected model in available models
      const selectedModel = state.availableModels.find(m => m.id === modelId) || null;

      setState(prev => ({
        ...prev,
        selectedModelId: modelId,
        currentModel: selectedModel,
        isDefault: false,
        isSaving: false
      }));

      // Notify parent component
      if (onUpdate) {
        onUpdate(modelId);
      }
    } catch (error: any) {
      logger.error('Failed to update selected model:', error);
      setState(prev => ({
        ...prev,
        error: error.message || 'Failed to update selected model',
        isSaving: false
      }));
    }
  };

  // Load data on mount and when user info becomes available
  useEffect(() => {
    if (userId && userName) {
      logger.debug('User info available, loading models');
      loadModels();
    } else {
      logger.debug('Waiting for user info before loading models', { userId, userName });
    }
  }, [contextId, userId, userName]);

  // Show loading state if we're loading OR waiting for user info
  if (state.isLoading || (!userId || !userName)) {
    return (
      <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-700 p-6">
        <div className="animate-pulse">
          <div className="h-4 bg-zinc-200 dark:bg-zinc-700 rounded w-1/4 mb-4"></div>
          <div className="h-24 bg-zinc-200 dark:bg-zinc-700 rounded mb-4"></div>
        </div>
      </div>
    );
  }

  // Get the cost tier badge
  const getCostBadge = (tier: string) => {
    const config = costTierConfig[tier] || costTierConfig.medium;
    return <Badge color={config.color}>{config.label}</Badge>;
  };

  // Format token count for display
  const formatTokens = (tokens: number): string => {
    if (tokens >= 1000000) {
      return `${(tokens / 1000000).toFixed(0)}M`;
    } else if (tokens >= 1000) {
      return `${(tokens / 1000).toFixed(0)}K`;
    }
    return tokens.toString();
  };

  return (
    <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-700 p-6">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center space-x-3">
          <CpuChipIcon className="w-5 h-5 text-blue-500" />
          <Heading level={3} className="text-lg font-medium">AI Model</Heading>
          {state.isDefault && (
            <Badge color="zinc">Default</Badge>
          )}
        </div>
      </div>

      <div className="mb-4">
        <Text color="subtle" className="text-sm">
          Context: <code className="text-xs bg-zinc-100 dark:bg-zinc-800 px-1 py-0.5 rounded">{contextId}</code>
        </Text>
      </div>

      {state.error && (
        <div className="mb-4 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-md flex items-start space-x-2">
          <ExclamationTriangleIcon className="w-5 h-5 text-red-500 flex-shrink-0 mt-0.5" />
          <Text className="text-red-800 dark:text-red-200 text-sm">{state.error}</Text>
        </div>
      )}

      {/* Current selection display */}
      {state.currentModel && (
        <div className="mb-4 p-4 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-md">
          <div className="flex items-center justify-between">
            <div>
              <Text className="font-medium text-blue-900 dark:text-blue-100">
                {state.currentModel.displayName}
              </Text>
              <Text className="text-sm text-blue-700 dark:text-blue-300">
                {state.currentModel.description}
              </Text>
            </div>
            {getCostBadge(state.currentModel.costTier)}
          </div>
        </div>
      )}

      {/* Model selection grid */}
      <div className="space-y-2">
        <Text className="text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">
          Select a model:
        </Text>
        <div className="grid gap-3">
          {state.availableModels.map((model) => {
            const isSelected = state.selectedModelId === model.id;
            return (
              <button
                key={model.id}
                onClick={() => handleSelectModel(model.id)}
                disabled={state.isSaving}
                className={`
                  w-full text-left p-4 rounded-lg border-2 transition-all
                  ${isSelected
                    ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20'
                    : 'border-zinc-200 dark:border-zinc-700 hover:border-zinc-300 dark:hover:border-zinc-600 bg-white dark:bg-zinc-800'
                  }
                  ${state.isSaving ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}
                `}
              >
                <div className="flex items-start justify-between">
                  <div className="flex-1">
                    <div className="flex items-center space-x-2">
                      <Text className="font-medium">{model.displayName}</Text>
                      {isSelected && (
                        <CheckIcon className="w-4 h-4 text-blue-500" />
                      )}
                    </div>
                    <Text className="text-sm text-zinc-500 dark:text-zinc-400 mt-1">
                      {model.description}
                    </Text>
                    <div className="flex items-center space-x-4 mt-2 text-xs text-zinc-500 dark:text-zinc-400">
                      <span>Context: {formatTokens(model.maxContextTokens)}</span>
                      <span>Output: {formatTokens(model.maxOutputTokens)}</span>
                      {model.supportsVision && (
                        <Badge color="purple" className="text-xs">Vision</Badge>
                      )}
                    </div>
                  </div>
                  <div className="ml-4 flex-shrink-0">
                    {getCostBadge(model.costTier)}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {state.isSaving && (
        <div className="mt-4 flex items-center space-x-2 text-blue-600 dark:text-blue-400">
          <div className="animate-spin rounded-full h-4 w-4 border-2 border-current border-t-transparent"></div>
          <Text className="text-sm">Updating model selection...</Text>
        </div>
      )}

      {/* Info section */}
      <div className="mt-6 pt-4 border-t border-zinc-200 dark:border-zinc-700">
        <div className="flex items-start space-x-2">
          <InformationCircleIcon className="w-5 h-5 text-blue-500 flex-shrink-0 mt-0.5" />
          <Text className="text-sm text-zinc-600 dark:text-zinc-400">
            The selected AI model will be used for all chat interactions in this channel.
            Changes take effect immediately for new messages. Existing chat history is not affected.
          </Text>
        </div>
      </div>
    </div>
  );
};
