import React, { useState, useEffect } from 'react';
import { systemDescriptionService, SystemDescriptionResponse } from '../services/systemDescriptionService';
import { configService } from '../services/configService';
import { Button } from './button';
import { Heading } from './heading';
import { Text } from './text';
import { Badge } from './badge';
import {
  PencilIcon,
  ArrowPathIcon,
  CheckIcon,
  XMarkIcon,
  InformationCircleIcon
} from '@heroicons/react/16/solid';

interface SystemDescriptionSettingsProps {
  contextId: string;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  onUpdate?: (hasCustomDescription: boolean) => void;
  userId?: string;
  userName?: string;
}

interface SystemDescriptionState {
  contextId: string;
  originalDescription: string | null;
  currentDescription: string | null;
  hasCustomDescription: boolean;
  isLoading: boolean;
  isDirty: boolean;
  error: string | null;
  isEditing: boolean;
}

const CHARACTER_LIMIT = 2000;

export const SystemDescriptionSettings: React.FC<SystemDescriptionSettingsProps> = ({
  contextId,
  authenticatedFetch,
  onUpdate,
  userId,
  userName
}) => {
  const [state, setState] = useState<SystemDescriptionState>({
    contextId,
    originalDescription: null,
    currentDescription: null,
    hasCustomDescription: false,
    isLoading: true,
    isDirty: false,
    error: null,
    isEditing: false
  });

  // Create a simple logger
  const logger = {
    debug: (message: string, data?: any) => {
      if (process.env.NODE_ENV !== 'production') {
        console.log(`[SYSTEM_DESC DEBUG] ${message}`, data || '');
      }
    },
    error: (message: string, data?: any) => {
      console.error(`[SYSTEM_DESC ERROR] ${message}`, data || '');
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

  // Load system description
  const loadSystemDescription = async () => {
    // Don't load if user info is not available
    if (!userId || !userName) {
      logger.debug('Cannot load system description without user info', { userId, userName });
      return;
    }

    try {
      setState(prev => ({ ...prev, isLoading: true, error: null }));
      
      // Get chat configuration and set the API URL
      const config = await configService.getChatConfig();
      systemDescriptionService.setApiUrl(config.chatApiUrl);
      logger.debug(`System description API URL configured: ${config.chatApiUrl}`);
      
      // Get authentication token
      const accessToken = await getAuthToken();
      
      // Fetch system description
      const response = await systemDescriptionService.getSystemDescription(contextId, accessToken, userId, userName);
      logger.debug('System description loaded:', response);
      logger.debug('systemDescription value:', response.systemDescription);
      logger.debug('hasCustomSystemDescription value:', response.hasCustomSystemDescription);
      
      setState(prev => ({
        ...prev,
        originalDescription: response.systemDescription,
        currentDescription: response.systemDescription,
        hasCustomDescription: response.hasCustomSystemDescription || false,
        isLoading: false,
        isDirty: false
      }));

      // Notify parent component
      if (onUpdate) {
        onUpdate(response.hasCustomSystemDescription || false);
      }
    } catch (error: any) {
      logger.error('Failed to load system description:', error);
      setState(prev => ({
        ...prev,
        error: error.message || 'Failed to load system description',
        isLoading: false
      }));
    }
  };

  // Save system description
  const saveSystemDescription = async () => {
    if (!state.currentDescription) return;
    
    // Don't save if user info is not available
    if (!userId || !userName) {
      logger.error('Cannot save system description without user info', { userId, userName });
      return;
    }
    
    try {
      setState(prev => ({ ...prev, isLoading: true, error: null }));
      
      const accessToken = await getAuthToken();
      
      const response = await systemDescriptionService.updateSystemDescription(
        contextId,
        state.currentDescription,
        accessToken,
        userId,
        userName
      );
      
      logger.debug('System description saved:', response);
      
      setState(prev => ({
        ...prev,
        originalDescription: response.systemDescription,
        currentDescription: response.systemDescription,
        hasCustomDescription: true,
        isLoading: false,
        isDirty: false,
        isEditing: false
      }));

      // Notify parent component
      if (onUpdate) {
        onUpdate(true);
      }
    } catch (error: any) {
      logger.error('Failed to save system description:', error);
      setState(prev => ({
        ...prev,
        error: error.message || 'Failed to save system description',
        isLoading: false
      }));
    }
  };

  // Reset to default
  const resetToDefault = async () => {
    // Don't reset if user info is not available
    if (!userId || !userName) {
      logger.error('Cannot reset system description without user info', { userId, userName });
      return;
    }
    
    try {
      setState(prev => ({ ...prev, isLoading: true, error: null }));
      
      const accessToken = await getAuthToken();
      
      await systemDescriptionService.resetSystemDescription(contextId, accessToken, userId, userName);
      
      // Reload the description to get the new default
      await loadSystemDescription();
      
      setState(prev => ({
        ...prev,
        isEditing: false
      }));

      logger.debug('System description reset to default');
    } catch (error: any) {
      logger.error('Failed to reset system description:', error);
      setState(prev => ({
        ...prev,
        error: error.message || 'Failed to reset system description',
        isLoading: false
      }));
    }
  };

  // Handle text change
  const handleTextChange = (event: React.ChangeEvent<HTMLTextAreaElement>) => {
    const newValue = event.target.value;
    setState(prev => ({
      ...prev,
      currentDescription: newValue,
      isDirty: newValue !== prev.originalDescription
    }));
  };

  // Start editing
  const startEditing = () => {
    setState(prev => ({ ...prev, isEditing: true }));
  };

  // Cancel editing
  const cancelEditing = () => {
    setState(prev => ({
      ...prev,
      currentDescription: prev.originalDescription,
      isDirty: false,
      isEditing: false,
      error: null
    }));
  };

  // Load data on mount and when user info becomes available
  useEffect(() => {
    // Only load system description if we have user information
    if (userId && userName) {
      logger.debug('User info available, loading system description');
      loadSystemDescription();
    } else {
      logger.debug('Waiting for user info before loading system description', { userId, userName });
    }
  }, [contextId, userId, userName]);

  // Show loading state if we're loading OR waiting for user info
  if (state.isLoading || (!userId || !userName)) {
    return (
      <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-700 p-6">
        <div className="animate-pulse">
          <div className="h-4 bg-zinc-200 dark:bg-zinc-700 rounded w-1/4 mb-4"></div>
          <div className="h-32 bg-zinc-200 dark:bg-zinc-700 rounded mb-4"></div>
          <div className="h-8 bg-zinc-200 dark:bg-zinc-700 rounded w-1/6"></div>
        </div>
      </div>
    );
  }

  const characterCount = state.currentDescription?.length || 0;
  const isOverLimit = characterCount > CHARACTER_LIMIT;
  const canSave = state.isDirty && !isOverLimit && state.currentDescription?.trim();

  return (
    <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-700 p-6">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center space-x-3">
          <Heading level={3} className="text-lg font-medium">System Description</Heading>
          {state.hasCustomDescription && (
            <Badge color="blue">Custom</Badge>
          )}
        </div>
        {!state.isEditing && (
          <Button onClick={startEditing} color="zinc" className="text-sm">
            <PencilIcon className="w-4 h-4 mr-1" />
            Edit
          </Button>
        )}
      </div>

      <div className="mb-4">
        <Text color="subtle" className="text-sm">
          Context: <code className="text-xs bg-zinc-100 dark:bg-zinc-800 px-1 py-0.5 rounded">{contextId}</code>
        </Text>
      </div>

      {state.error && (
        <div className="mb-4 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-md">
          <Text className="text-red-800 dark:text-red-200 text-sm">{state.error}</Text>
        </div>
      )}

      <div className="mb-4">
        {state.isEditing ? (
          <div>
            <textarea
              value={state.currentDescription || ''}
              onChange={handleTextChange}
              className="w-full h-32 p-3 border border-zinc-300 dark:border-zinc-600 rounded-md resize-none focus:ring-2 focus:ring-blue-500 focus:border-transparent dark:bg-zinc-800 dark:text-white"
              placeholder="Enter system description..."
              disabled={state.isLoading}
            />
            <div className="flex justify-between items-center mt-2">
              <Text className={`text-sm ${isOverLimit ? 'text-red-600 dark:text-red-400' : 'text-zinc-500 dark:text-zinc-400'}`}>
                Characters: {characterCount}/{CHARACTER_LIMIT}
              </Text>
              {isOverLimit && (
                <Text className="text-red-600 dark:text-red-400 text-sm">
                  Description is too long
                </Text>
              )}
            </div>
          </div>
        ) : (
          <div className="bg-zinc-50 dark:bg-zinc-800 rounded-md p-4">
            <Text className="text-sm whitespace-pre-wrap font-mono">
              {state.currentDescription || 'No system description set'}
            </Text>
          </div>
        )}
      </div>

      {state.isEditing && (
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <Button
              onClick={saveSystemDescription}
              disabled={!canSave || state.isLoading}
              color="blue"
              className="text-sm"
            >
              <CheckIcon className="w-4 h-4 mr-1" />
              Save
            </Button>
            <Button
              onClick={cancelEditing}
              disabled={state.isLoading}
              color="zinc"
              className="text-sm"
            >
              <XMarkIcon className="w-4 h-4 mr-1" />
              Cancel
            </Button>
          </div>
          <Button
            onClick={resetToDefault}
            disabled={state.isLoading}
            color="red"
            className="text-sm"
          >
            <ArrowPathIcon className="w-4 h-4 mr-1" />
            Reset to Default
          </Button>
        </div>
      )}

      {!state.isEditing && (
        <div className="pt-4 border-t border-zinc-200 dark:border-zinc-700">
          <div className="flex items-start space-x-2">
            <InformationCircleIcon className="w-5 h-5 text-blue-500 flex-shrink-0 mt-0.5" />
            <Text className="text-sm text-zinc-600 dark:text-zinc-400">
              The system description defines how the AI assistant behaves and responds in this channel's chat. 
              Changes take effect for new chat sessions. Template variables like{' '}
              <code className="text-xs bg-zinc-100 dark:bg-zinc-800 px-1 py-0.5 rounded">
                {'{'}{'}'}{'{'}TimePlugin.Now{'}'}{'}'} 
              </code>{' '}
              are supported.
            </Text>
          </div>
        </div>
      )}
    </div>
  );
};