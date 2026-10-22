// Token usage types for tracking actual vs estimated token consumption

/**
 * Per-function token breakdown from chat-copilot Semantic Kernel
 * Uses Record<string, number> to allow any function names from chat-copilot
 * Known functions include: audienceExtraction, userIntentExtraction, metaPromptTemplate,
 * responseCompletion, workingMemoryExtraction, longTermMemoryExtraction
 */
export type FunctionTokenBreakdown = Record<string, number>;

/**
 * Actual token usage data received from chat-copilot via SignalR
 */
export interface ActualTokenUsage {
  // Core token counts
  promptTokens?: number;
  completionTokens?: number;
  totalTokens: number;

  // Per-function breakdown from chat-copilot
  functionBreakdown?: FunctionTokenBreakdown;

  // Metadata
  model?: string;
  timestamp?: string;

  // For reconciliation - what we estimated before actual was known
  estimatedTokens?: number;

  // Reconciliation tracking for idempotency (prevents duplicate reconciliations)
  reconciled?: boolean;
  reconciledAt?: string;
}

/**
 * Request body for POST /api/chat/usage
 */
export interface ReportTokenUsageRequest {
  messageId: string;
  chatSessionId: string;
  tokenUsage: ActualTokenUsage;
}

/**
 * Response data of POST /api/chat/usage (Issue #34 R5): whether this answer was charged the flat
 * chat fee. outcome 'not_confirmed' = chat-copilot did not confirm an assistant answer.
 */
export interface ReportTokenUsageResult {
  charged: boolean;
  outcome: 'charged' | 'already_charged' | 'short_balance' | 'user_not_found' | 'not_confirmed';
  fee_usd: string;
  balance_usd?: string;
  balanceUsdMicros?: number;
}

/**
 * Validation bounds for token usage to prevent manipulation
 */
export const TOKEN_VALIDATION_BOUNDS = {
  // Maximum allowed total tokens (prevents DoS and absurd values)
  MAX_TOTAL_TOKENS: 1000000,
  // Minimum allowed value (prevents negative manipulation)
  MIN_TOKENS: 0,
  // Tolerance for sum mismatch between prompt+completion and total (accounts for rounding)
  SUM_MISMATCH_TOLERANCE: 10,
} as const;

/**
 * Validation result for token usage
 */
export interface TokenUsageValidationResult {
  valid: boolean;
  error?: string;
}

/**
 * Validates token usage data for reasonable bounds and consistency
 * @param tokenUsage The token usage data to validate
 * @returns Validation result with error message if invalid
 */
export function validateTokenUsage(tokenUsage: ActualTokenUsage): TokenUsageValidationResult {
  // Check totalTokens is present and is a number
  if (typeof tokenUsage.totalTokens !== 'number' || isNaN(tokenUsage.totalTokens)) {
    return { valid: false, error: 'totalTokens must be a valid number' };
  }

  // Check for negative values
  if (tokenUsage.totalTokens < TOKEN_VALIDATION_BOUNDS.MIN_TOKENS) {
    return { valid: false, error: 'totalTokens cannot be negative' };
  }

  if (tokenUsage.promptTokens !== undefined && tokenUsage.promptTokens < TOKEN_VALIDATION_BOUNDS.MIN_TOKENS) {
    return { valid: false, error: 'promptTokens cannot be negative' };
  }

  if (tokenUsage.completionTokens !== undefined && tokenUsage.completionTokens < TOKEN_VALIDATION_BOUNDS.MIN_TOKENS) {
    return { valid: false, error: 'completionTokens cannot be negative' };
  }

  // Check for unreasonably large values (DoS prevention)
  if (tokenUsage.totalTokens > TOKEN_VALIDATION_BOUNDS.MAX_TOTAL_TOKENS) {
    return { valid: false, error: `totalTokens exceeds maximum allowed value of ${TOKEN_VALIDATION_BOUNDS.MAX_TOTAL_TOKENS}` };
  }

  // Validate sum consistency if both prompt and completion tokens are provided
  if (tokenUsage.promptTokens !== undefined && tokenUsage.completionTokens !== undefined) {
    const sum = tokenUsage.promptTokens + tokenUsage.completionTokens;
    const difference = Math.abs(sum - tokenUsage.totalTokens);

    if (difference > TOKEN_VALIDATION_BOUNDS.SUM_MISMATCH_TOLERANCE) {
      return {
        valid: false,
        error: `Token sum mismatch: promptTokens (${tokenUsage.promptTokens}) + completionTokens (${tokenUsage.completionTokens}) = ${sum}, but totalTokens is ${tokenUsage.totalTokens}`
      };
    }
  }

  return { valid: true };
}
