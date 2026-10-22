import { useRef, useCallback } from 'react';
import { ActualTokenUsage } from '../../../types/tokenUsage';
import { ChatVariable } from '../../../services/chat/types';
import { createLogger, Logger } from '../../../utils/logger';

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
  logger?: Logger;
}

interface UseTokenTrackingReturn {
  capturedTokenUsageRef: React.MutableRefObject<Record<string, Record<string, number> | boolean>>;
  /** Reports an answer; resolves to the balance in USD micros after the fee, or null. */
  reportTokenUsage: (
    messageId: string,
    chatSessionId: string,
    tokenUsage: ActualTokenUsage
  ) => Promise<number | null>;
  extractTokenUsage: (message: TokenUsageMessage) => ActualTokenUsage | null;
}

/**
 * Custom hook for the after-answer report of a dashboard chat message (Issue #34 R5). The server
 * charges the flat per-answer fee on that report once chat-copilot confirms the answer; the token
 * usage it carries is recorded for analytics only. Nothing is estimated or priced in the browser.
 */
export function useTokenTracking({
  authenticatedFetch,
  logger = createLogger('TOKEN_TRACKING')
}: UseTokenTrackingOptions): UseTokenTrackingReturn {
  // Ref to store captured token usage per message (since message object gets mutated during streaming)
  // Also stores boolean flags for reported status using messageId + '_reported' keys
  const capturedTokenUsageRef = useRef<Record<string, Record<string, number> | boolean>>({});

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
   * Report an answer to the backend, which charges its fee (R5).
   */
  const reportTokenUsage = useCallback(async (
    messageId: string,
    chatSessionId: string,
    tokenUsage: ActualTokenUsage
  ): Promise<number | null> => {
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
        return null;
      }

      const result = await response.json();
      logger.debug('Answer reported:', result.data);
      return typeof result.data?.balanceUsdMicros === 'number' ? result.data.balanceUsdMicros : null;
    } catch (error) {
      logger.error('Error reporting token usage:', error);
      // Don't throw - this is non-critical and shouldn't break the chat flow
      return null;
    }
  }, [authenticatedFetch, logger]);

  return {
    capturedTokenUsageRef,
    reportTokenUsage,
    extractTokenUsage
  };
}
