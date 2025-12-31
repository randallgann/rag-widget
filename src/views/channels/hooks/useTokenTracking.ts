import { useState, useRef, useCallback } from 'react';
import { ActualTokenUsage } from '../../../types/tokenUsage';
import { ChatVariable } from '../../../services/chat/types';

/**
 * SignalR message structure for token usage extraction
 */
interface TokenUsageMessage {
  tokenUsage?: Record<string, number>;
  variables?: ChatVariable[];
  model?: string;
}

interface UseTokenTrackingOptions {
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  logger?: {
    debug: (message: string, data?: unknown) => void;
    error: (message: string, data?: unknown) => void;
  };
}

interface UseTokenTrackingReturn {
  estimatedTokens: number;
  setEstimatedTokens: React.Dispatch<React.SetStateAction<number>>;
  lastEstimatedTokensRef: React.MutableRefObject<number>;
  capturedTokenUsageRef: React.MutableRefObject<Record<string, Record<string, number> | boolean>>;
  reportTokenUsage: (
    messageId: string,
    chatSessionId: string,
    tokenUsage: ActualTokenUsage
  ) => Promise<void>;
  extractTokenUsage: (message: TokenUsageMessage) => ActualTokenUsage | null;
  estimateTokenConsumption: (message: string) => number;
}

/**
 * Custom hook for handling token tracking, estimation, and reconciliation.
 * Extracts token-related logic from the chat component for better separation of concerns.
 */
export function useTokenTracking({
  authenticatedFetch,
  logger = {
    debug: (message: string, data?: unknown) => console.log(`[TOKEN TRACKING DEBUG] ${message}`, data || ''),
    error: (message: string, data?: unknown) => console.error(`[TOKEN TRACKING ERROR] ${message}`, data || '')
  }
}: UseTokenTrackingOptions): UseTokenTrackingReturn {
  // Token estimation state
  const [estimatedTokens, setEstimatedTokens] = useState<number>(0);

  // Ref to track last estimated tokens for reconciliation
  const lastEstimatedTokensRef = useRef<number>(0);

  // Ref to store captured token usage per message (since message object gets mutated during streaming)
  // Also stores boolean flags for reported status using messageId + '_reported' keys
  const capturedTokenUsageRef = useRef<Record<string, Record<string, number> | boolean>>({});

  /**
   * Estimate token consumption for a message.
   * Simple estimation: ~4 characters per token, with minimum of 100 tokens for any message.
   */
  const estimateTokenConsumption = useCallback((message: string): number => {
    const baseTokens = Math.max(100, Math.ceil(message.length / 4));
    // Add some overhead for system messages and response generation
    return Math.ceil(baseTokens * 1.5);
  }, []);

  /**
   * Extract token usage from SignalR message.
   * Handles different message formats from chat-copilot.
   */
  const extractTokenUsage = useCallback((message: TokenUsageMessage): ActualTokenUsage | null => {
    logger.debug('extractTokenUsage called with message:', message);
    try {
      // The tokenUsage can be in different locations depending on the SignalR message format
      // It might already be ActualTokenUsage format or a raw Record<string, number>
      let tokenUsageData: Record<string, number> | ActualTokenUsage | null = null;

      // Option 1: Direct tokenUsage property on the message
      logger.debug('Checking Option 1: message.tokenUsage =', message?.tokenUsage);
      if (message.tokenUsage) {
        logger.debug('Found tokenUsage directly on message');
        tokenUsageData = message.tokenUsage;
      }
      // Option 2: In the variables array (chat-copilot format)
      else if (message.variables && Array.isArray(message.variables)) {
        logger.debug('Checking Option 2: variables array, length =', message.variables.length);
        logger.debug('Variables contents:', JSON.stringify(message.variables));
        const tokenVar = message.variables.find(
          (v: ChatVariable) => v.key === 'tokenUsage'
        );
        logger.debug('Token variable search result:', tokenVar);
        if (tokenVar) {
          try {
            logger.debug('Found tokenUsage in variables, value type:', typeof tokenVar.value);
            logger.debug('Token variable value:', tokenVar.value);
            tokenUsageData = typeof tokenVar.value === 'string'
              ? JSON.parse(tokenVar.value)
              : tokenVar.value;
            logger.debug('Parsed tokenUsageData:', tokenUsageData);
          } catch (e) {
            logger.error('Failed to parse token usage from variables:', e);
            return null;
          }
        } else {
          logger.debug('No tokenUsage key found in variables array');
        }
      } else {
        logger.debug('No tokenUsage property and no variables array found');
      }

      if (!tokenUsageData) {
        logger.debug('tokenUsageData is null after all checks');
        return null;
      }

      logger.debug('tokenUsageData before normalization:', tokenUsageData);

      // If it's already in our expected format (has totalTokens as a number)
      if ('totalTokens' in tokenUsageData && typeof tokenUsageData.totalTokens === 'number') {
        return tokenUsageData as ActualTokenUsage;
      }

      // If it's a dictionary of function -> token count (chat-copilot format)
      if (typeof tokenUsageData === 'object') {
        // Sum up all token counts from the function breakdown
        let totalTokens = 0;
        const functionBreakdown: Record<string, number> = {};

        for (const [funcName, tokens] of Object.entries(tokenUsageData)) {
          if (typeof tokens === 'number') {
            totalTokens += tokens;
            functionBreakdown[funcName] = tokens;
          }
        }

        if (totalTokens > 0) {
          return {
            totalTokens,
            functionBreakdown,
            model: message.model || undefined,
            timestamp: new Date().toISOString()
          };
        }
      }

      return null;
    } catch (error) {
      logger.error('Error extracting token usage:', error);
      return null;
    }
  }, [logger]);

  /**
   * Report actual token usage to the backend for reconciliation.
   */
  const reportTokenUsage = useCallback(async (
    messageId: string,
    chatSessionId: string,
    tokenUsage: ActualTokenUsage
  ): Promise<void> => {
    try {
      logger.debug('Reporting token usage to backend:', { messageId, chatSessionId, tokenUsage });

      const response = await authenticatedFetch('/api/chat/usage', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messageId,
          chatSessionId,
          tokenUsage
        }),
      });

      if (!response.ok) {
        const errorData = await response.json();
        logger.error('Failed to report token usage:', errorData);
        return;
      }

      const result = await response.json();
      logger.debug('Token usage reconciliation result:', result);

      // If there was an adjustment, log it for debugging
      if (result.data?.adjustmentApplied) {
        logger.debug(`Token adjustment applied: ${result.data.adjustmentDirection} ${result.data.adjustmentAmount} tokens`);
        logger.debug(`New balance: ${result.data.newBalance?.tokenBalance} paid, ${result.data.newBalance?.trialTokensRemaining} trial`);
      }
    } catch (error) {
      logger.error('Error reporting token usage:', error);
      // Don't throw - this is non-critical and shouldn't break the chat flow
    }
  }, [authenticatedFetch, logger]);

  return {
    estimatedTokens,
    setEstimatedTokens,
    lastEstimatedTokensRef,
    capturedTokenUsageRef,
    reportTokenUsage,
    extractTokenUsage,
    estimateTokenConsumption
  };
}
