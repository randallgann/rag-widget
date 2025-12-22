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
 * Result of token usage reconciliation
 */
export interface ReconciliationResult {
  originalEstimate: number;
  actualUsage: number;
  difference: number;
  percentDifference: number;
  adjustmentApplied: boolean;
  adjustmentAmount: number;
  adjustmentDirection: 'credit' | 'debit' | 'none';
  newBalance: {
    tokenBalance: number;
    trialTokensRemaining: number;
  };
}

/**
 * Response from POST /api/chat/usage
 */
export interface ReportTokenUsageResponse {
  success: boolean;
  data?: ReconciliationResult;
  error?: string;
}

/**
 * Thresholds for determining when to apply token adjustments
 */
export const RECONCILIATION_THRESHOLDS = {
  // Adjust if difference exceeds this percentage (10%)
  PERCENT_THRESHOLD: 0.10,
  // Adjust if difference exceeds this absolute value (50 tokens)
  ABSOLUTE_THRESHOLD: 50,
} as const;
