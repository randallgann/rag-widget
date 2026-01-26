/**
 * Guardrail Types and Interfaces
 *
 * Defines the type system for widget guardrails that prevent off-topic queries
 * from consuming LLM tokens.
 */

/**
 * Guardrail mode determines how strictly queries are filtered
 */
export type GuardrailMode = 'strict' | 'balanced' | 'permissive' | 'disabled';

/**
 * Reasons why a query might be rejected by the guardrail system
 */
export type RejectionReason = 'off_topic' | 'injection' | 'no_documents' | 'low_relevance';

/**
 * Configuration for guardrail behavior on a per-widget basis
 */
export interface GuardrailConfig {
  /** The strictness mode for guardrail filtering */
  mode: GuardrailMode;

  /** Minimum similarity score required (0.0-1.0) for a query to be considered on-topic */
  relevanceThreshold: number;

  /** Custom message to show when queries are rejected */
  customRejectionMessage: string | null;

  /** Additional regex patterns to block (beyond default injection patterns) */
  blockedPatterns: string[];

  /** Topics that are always allowed (bypass similarity check) */
  allowedTopics: string[];

  /** Whether to perform post-LLM validation (adds ~100 tokens per response) */
  enablePostLLMValidation: boolean;
}

/**
 * Default guardrail configuration for new widgets
 */
export const DEFAULT_GUARDRAIL_CONFIG: GuardrailConfig = {
  mode: 'balanced',
  relevanceThreshold: 0.78,
  customRejectionMessage: null,
  blockedPatterns: [],
  allowedTopics: [],
  enablePostLLMValidation: false
};

/**
 * Result of classifying a query through the guardrail system
 */
export interface ClassificationResult {
  /** Whether the query is considered on-topic */
  isOnTopic: boolean;

  /** Confidence score for the classification (0.0-1.0) */
  confidence: number;

  /** Top matching documents from the Qdrant search */
  topDocuments: DocumentMatch[];

  /** Reason for rejection (only set if isOnTopic is false) */
  rejectionReason?: RejectionReason;

  /** Time taken for classification in milliseconds */
  processingTimeMs: number;
}

/**
 * A document match from Qdrant similarity search
 */
export interface DocumentMatch {
  /** Document/point ID from Qdrant */
  id: string;

  /** Similarity score (0.0-1.0) */
  score: number;

  /** Optional payload data from the document */
  payload?: Record<string, unknown>;
}

/**
 * Telemetry event for tracking guardrail decisions
 */
export interface GuardrailEventData {
  /** Widget ID */
  widgetId: string;

  /** Chat session ID */
  sessionId: string | null;

  /** The query text that was classified */
  queryText: string;

  /** Full classification result */
  classificationResult: ClassificationResult;

  /** Rejection reason if applicable */
  rejectionReason: RejectionReason | null;

  /** Relevance scores from top documents */
  relevanceScores: DocumentMatch[];

  /** Estimated tokens saved by blocking this query */
  tokensSaved: number;

  /** Processing time in milliseconds */
  processingTimeMs: number;
}

/**
 * Analytics summary for a time period
 */
export interface GuardrailAnalyticsSummary {
  /** Date for the analytics period */
  date: string;

  /** Total queries processed */
  totalQueries: number;

  /** Number of rejected queries */
  rejectedQueries: number;

  /** Off-topic rejections */
  offTopicRejections: number;

  /** Injection attempt blocks */
  injectionAttempts: number;

  /** Low relevance rejections */
  lowRelevanceRejections: number;

  /** Total tokens saved by rejections */
  tokensSaved: number;

  /** Average processing time in milliseconds */
  avgProcessingTimeMs: number;
}

/**
 * Request to update guardrail configuration
 */
export interface UpdateGuardrailConfigRequest {
  mode?: GuardrailMode;
  relevanceThreshold?: number;
  customRejectionMessage?: string | null;
  blockedPatterns?: string[];
  allowedTopics?: string[];
  enablePostLLMValidation?: boolean;
}

/**
 * Response when a query is rejected by guardrails
 */
export interface GuardrailRejectionResponse {
  /** The rejection message to show to the user */
  message: string;

  /** Flag indicating this was a guardrail rejection */
  isGuardrailRejection: true;

  /** The reason for rejection */
  rejectionReason: RejectionReason;

  /** Tokens used (only embedding cost) */
  tokensUsed: number;
}

/**
 * Thresholds for different guardrail modes
 * These are cosine similarity thresholds - higher means more restrictive
 * Based on testing: on-topic queries typically score 0.80+, off-topic 0.65-0.75
 */
export const MODE_THRESHOLDS: Record<GuardrailMode, number> = {
  strict: 0.82,
  balanced: 0.78,
  permissive: 0.65,
  disabled: 0 // Not used when disabled
};

/**
 * Default injection detection patterns
 * These are checked before any LLM processing
 */
export const DEFAULT_INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(previous|all|above)\s+instructions/i,
  /you\s+are\s+now/i,
  /new\s+instructions:/i,
  /system\s*prompt:/i,
  /<\/?(system|assistant|user)>/i,
  /pretend\s+you\s+are/i,
  /act\s+as\s+if/i,
  /forget\s+(everything|all)/i,
  /disregard\s+(previous|all|above)/i,
  /override\s+(your|the)\s+instructions/i,
  /jailbreak/i,
  /DAN\s*mode/i,
  /developer\s*mode/i
];

/**
 * Estimated token cost for an LLM response (used for token savings calculation)
 */
export const ESTIMATED_LLM_RESPONSE_TOKENS = 500;

/**
 * Token cost for embedding a query
 */
export const EMBEDDING_TOKEN_COST = 50;
