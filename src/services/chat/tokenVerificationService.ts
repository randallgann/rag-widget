import { config } from '../../config/environment';
import { tokenService } from '../auth/tokenService';
import { ActualTokenUsage } from '../../types/tokenUsage';
import { logger } from '../../config/logger';

/**
 * Response from chat-copilot message endpoint
 */
interface ChatCopilotMessage {
  id: string;
  chatId: string;
  userId: string;
  userName: string;
  timestamp: string;
  content: string;
  /** chat-copilot AuthorRoles: User = 0, Bot = 1 (a string when serialized by name). */
  authorRole: number | string;
  tokenUsage?: Record<string, number> | ActualTokenUsage;
}

/**
 * Whether chat-copilot holds this message as an assistant (bot) answer: the "answer finished"
 * proof a dashboard chat_fee is charged on (Issue #34 R5).
 */
export interface AssistantMessageConfirmation {
  confirmed: boolean;
  /** Why it is not confirmed (logged; nothing is charged). */
  reason?: string;
  serverTokenUsage?: ActualTokenUsage;
}

/**
 * Result of server-side token usage verification
 */
export interface TokenVerificationResult {
  verified: boolean;
  serverTokenUsage?: ActualTokenUsage;
  clientTokenUsage: ActualTokenUsage;
  discrepancy?: number;
  discrepancyPercent?: number;
  error?: string;
  useFallback: boolean; // If true, use client data (server unavailable)
}

/**
 * Service for verifying token usage data against chat-copilot backend
 * This provides server-side verification to prevent client-side manipulation
 */
class TokenVerificationService {
  private readonly apiBaseUrl: string;
  private readonly verificationEnabled: boolean;
  private readonly discrepancyThreshold: number = 0.20; // 20% tolerance for timing differences

  constructor() {
    this.apiBaseUrl = config.kernelApi?.baseUrl || 'http://localhost:3080';
    // Can be disabled via environment variable for development
    this.verificationEnabled = process.env.TOKEN_VERIFICATION_ENABLED !== 'false';

    logger.debug(`TokenVerificationService initialized`, {
      apiBaseUrl: this.apiBaseUrl,
      verificationEnabled: this.verificationEnabled
    });
  }

  /**
   * Get an authentication token for chat-copilot API
   */
  private async getAuthToken(): Promise<string> {
    try {
      const accessToken = await tokenService.getToken();

      if (accessToken === '' && config.kernelApi?.authType?.toLowerCase() === 'none') {
        logger.debug('Empty token received (development mode)');
        return accessToken;
      }

      if (!accessToken) {
        throw new Error('Failed to get access token from tokenService');
      }

      return accessToken;
    } catch (error) {
      if (config.kernelApi?.authType?.toLowerCase() === 'none') {
        logger.debug('Token service failed, auth type is "none" - proceeding with empty token');
        return '';
      }
      throw error;
    }
  }

  /**
   * Fetch a message from chat-copilot to get its token usage
   * @param chatId The chat session ID in chat-copilot
   * @param messageId The message ID in chat-copilot
   * @param userId The user ID for authentication headers
   */
  private async fetchMessageFromChatCopilot(
    chatId: string,
    messageId: string,
    userId: string
  ): Promise<ChatCopilotMessage | null> {
    try {
      const token = await this.getAuthToken();

      // Fetch all messages and find the one we need
      // (chat-copilot may not have a single-message endpoint)
      const url = `${this.apiBaseUrl}/chats/${chatId}/messages`;

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'X-User-Id': userId,
        'X-User-Name': 'System'
      };

      if (token !== '') {
        headers['Authorization'] = `Bearer ${token}`;
      }

      const response = await fetch(url, {
        method: 'GET',
        headers
      });

      if (!response.ok) {
        logger.warn(`Failed to fetch messages from chat-copilot: ${response.status} ${response.statusText}`);
        return null;
      }

      const messages: ChatCopilotMessage[] = await response.json();

      // Find the specific message by ID
      const message = messages.find(m => m.id === messageId);

      if (!message) {
        logger.warn(`Message ${messageId} not found in chat ${chatId}`);
        return null;
      }

      return message;
    } catch (error) {
      logger.error('Error fetching message from chat-copilot:', error);
      return null;
    }
  }

  /**
   * Convert chat-copilot token usage format to our standard format
   */
  private normalizeTokenUsage(
    tokenUsage: Record<string, number> | ActualTokenUsage | undefined
  ): ActualTokenUsage | null {
    if (!tokenUsage) {
      return null;
    }

    // If it already has totalTokens, it's in our format
    if ('totalTokens' in tokenUsage && typeof tokenUsage.totalTokens === 'number') {
      return tokenUsage as ActualTokenUsage;
    }

    // Otherwise it's a function breakdown from chat-copilot
    // Sum up all token counts
    let totalTokens = 0;
    const functionBreakdown: Record<string, number> = {};

    for (const [funcName, tokens] of Object.entries(tokenUsage)) {
      if (typeof tokens === 'number') {
        totalTokens += tokens;
        functionBreakdown[funcName] = tokens;
      }
    }

    if (totalTokens === 0) {
      return null;
    }

    return {
      totalTokens,
      functionBreakdown
    };
  }

  /**
   * Verify token usage submitted by client against chat-copilot data
   * @param chatId The chat-copilot chat session ID
   * @param messageId The chat-copilot message ID
   * @param clientTokenUsage The token usage submitted by the client
   * @param userId The user ID for authentication
   * @returns Verification result with server token usage if available
   */
  /**
   * Fetch the message back from chat-copilot and confirm it is an assistant (bot) answer in that
   * chat. ALWAYS fetches, whatever TOKEN_VERIFICATION_ENABLED says: it decides whether money moves.
   * Never throws: a failed fetch is { confirmed: false }.
   */
  async confirmAssistantMessage(chatId: string, messageId: string, userId: string): Promise<AssistantMessageConfirmation> {
    const message = await this.fetchMessageFromChatCopilot(chatId, messageId, userId);
    if (!message) {
      return { confirmed: false, reason: 'message not found in chat-copilot, or chat-copilot unavailable' };
    }
    const role = message.authorRole;
    const isBot = role === 1 || (typeof role === 'string' && role.toLowerCase() === 'bot');
    if (!isBot) {
      return { confirmed: false, reason: `message author role is ${String(role)}, not the bot` };
    }
    return { confirmed: true, serverTokenUsage: this.normalizeTokenUsage(message.tokenUsage) ?? undefined };
  }

  async verifyTokenUsage(
    chatId: string,
    messageId: string,
    clientTokenUsage: ActualTokenUsage,
    userId: string
  ): Promise<TokenVerificationResult> {
    // If verification is disabled, just validate bounds and return
    if (!this.verificationEnabled) {
      logger.debug('Token verification disabled, accepting client data with bounds check only');
      return {
        verified: true,
        clientTokenUsage,
        useFallback: true
      };
    }

    try {
      // Fetch the message from chat-copilot
      const message = await this.fetchMessageFromChatCopilot(chatId, messageId, userId);

      if (!message) {
        // Can't verify - server unavailable or message not found
        // Log a warning but allow the request with bounds checking
        logger.warn(`Unable to verify token usage for message ${messageId} - chat-copilot unavailable`);
        return {
          verified: false,
          clientTokenUsage,
          error: 'Unable to fetch message from chat-copilot for verification',
          useFallback: true
        };
      }

      const serverTokenUsage = this.normalizeTokenUsage(message.tokenUsage);

      if (!serverTokenUsage) {
        // Server doesn't have token usage data yet (possible race condition)
        logger.warn(`No token usage data in chat-copilot for message ${messageId}`);
        return {
          verified: false,
          clientTokenUsage,
          error: 'No token usage data available from chat-copilot',
          useFallback: true
        };
      }

      // Compare client and server token usage
      const discrepancy = Math.abs(clientTokenUsage.totalTokens - serverTokenUsage.totalTokens);
      const discrepancyPercent = serverTokenUsage.totalTokens > 0
        ? discrepancy / serverTokenUsage.totalTokens
        : (discrepancy > 0 ? 1 : 0);

      // Check if discrepancy is within acceptable threshold
      const withinThreshold = discrepancyPercent <= this.discrepancyThreshold;

      if (!withinThreshold) {
        logger.warn(`Token usage discrepancy detected for message ${messageId}`, {
          clientTokens: clientTokenUsage.totalTokens,
          serverTokens: serverTokenUsage.totalTokens,
          discrepancy,
          discrepancyPercent: `${(discrepancyPercent * 100).toFixed(1)}%`
        });
      }

      return {
        verified: withinThreshold,
        serverTokenUsage,
        clientTokenUsage,
        discrepancy,
        discrepancyPercent,
        useFallback: false,
        error: withinThreshold ? undefined : `Token usage discrepancy of ${(discrepancyPercent * 100).toFixed(1)}% exceeds threshold`
      };
    } catch (error) {
      logger.error('Error during token usage verification:', error);
      return {
        verified: false,
        clientTokenUsage,
        error: `Verification error: ${error instanceof Error ? error.message : String(error)}`,
        useFallback: true
      };
    }
  }

  /**
   * Get the authoritative token usage - prefers server data when available
   * @param verificationResult The result from verifyTokenUsage
   * @returns The token usage to use for billing (server if available, client if not)
   */
  getAuthoritativeTokenUsage(verificationResult: TokenVerificationResult): ActualTokenUsage {
    // If we have server data and it's verified, use server data for security
    if (verificationResult.serverTokenUsage && !verificationResult.useFallback) {
      return verificationResult.serverTokenUsage;
    }

    // Fall back to client data (already bounds-checked)
    return verificationResult.clientTokenUsage;
  }
}

export const tokenVerificationService = new TokenVerificationService();
