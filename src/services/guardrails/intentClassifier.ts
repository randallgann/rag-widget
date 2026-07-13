/**
 * Intent Classifier Service
 *
 * Classifies incoming queries to determine if they are on-topic for the widget's
 * knowledge base. Uses vector similarity search against Qdrant to measure relevance,
 * and pattern matching to detect injection attempts.
 *
 * This is the core engine for the guardrail system that prevents off-topic queries
 * from consuming expensive LLM tokens.
 */

import { logger } from '../../config/logger';
import { embeddingService } from './embeddingService';
import {
  GuardrailConfig,
  GuardrailMode,
  ClassificationResult,
  DocumentMatch,
  RejectionReason,
  DEFAULT_INJECTION_PATTERNS,
  MODE_THRESHOLDS,
  ESTIMATED_LLM_RESPONSE_TOKENS,
  EMBEDDING_TOKEN_COST
} from './types';
import Widget from '../../db/models/Widget';
import { collectionNameForWidget } from '../context/knowledgeContextResolver';

/**
 * Options for classification
 */
interface ClassifyOptions {
  /** The widget to classify against */
  widget: Widget;
  /** The user's query text */
  query: string;
  /** Optional session ID for telemetry */
  sessionId?: string;
}

/**
 * Response from Qdrant search
 */
interface QdrantSearchResponse {
  result: Array<{
    id: string | number;
    score: number;
    payload?: Record<string, unknown>;
  }>;
  status: string;
  time: number;
}

/**
 * Intent Classifier for guardrail filtering
 */
class IntentClassifier {
  private qdrantBaseUrl: string;
  private topK: number;

  constructor() {
    this.qdrantBaseUrl = process.env.QDRANT_URL || 'http://localhost:6333';
    this.topK = parseInt(process.env.GUARDRAIL_TOP_K || '5', 10);
  }

  /**
   * Classify a query to determine if it's on-topic for the widget
   *
   * @param options Classification options including widget and query
   * @returns Classification result with relevance scores
   */
  async classify(options: ClassifyOptions): Promise<ClassificationResult> {
    const { widget, query } = options;
    const startTime = Date.now();

    // Check if guardrails are disabled
    if (widget.guardrailMode === 'disabled') {
      return this.createPassthroughResult(startTime);
    }

    const guardrailConfig = widget.guardrailConfig || {
      relevanceThreshold: MODE_THRESHOLDS[widget.guardrailMode],
      blockedPatterns: [],
      allowedTopics: [],
      enablePostLLMValidation: false
    };

    // Step 1: Check for injection patterns
    const injectionResult = this.checkInjectionPatterns(query, guardrailConfig);
    if (injectionResult.isInjection) {
      return {
        isOnTopic: false,
        confidence: 1.0,
        topDocuments: [],
        rejectionReason: 'injection',
        processingTimeMs: Date.now() - startTime
      };
    }

    // Step 2: Check allowed topics (bypass similarity check)
    if (this.matchesAllowedTopics(query, guardrailConfig.allowedTopics || [])) {
      return {
        isOnTopic: true,
        confidence: 1.0,
        topDocuments: [],
        processingTimeMs: Date.now() - startTime
      };
    }

    // Step 3: Initialize embedding service if needed and check availability
    if (!embeddingService.isAvailable()) {
      logger.info('IntentClassifier: Embedding service not initialized, attempting initialization...');
      await embeddingService.initialize();

      if (!embeddingService.isAvailable()) {
        logger.warn('IntentClassifier: Embedding service unavailable after init attempt, allowing query');
        return this.createPassthroughResult(startTime);
      }
      logger.info('IntentClassifier: Embedding service initialized successfully');
    }

    // Step 4: Get query embedding
    const embeddingResult = await embeddingService.getEmbedding(query);
    if (!embeddingResult) {
      logger.warn('IntentClassifier: Failed to get embedding, allowing query');
      return this.createPassthroughResult(startTime);
    }

    // Step 5: Search Qdrant for similar documents
    // The stored-column-first precedence now lives INSIDE collectionNameForWidget, so the
    // old `widget.qdrantCollectionName || …` fallback is folded in: unchanged for standalone
    // widgets (stored still wins), and the F-02 fix for channel-bound ones (the channel's
    // collection beats a stale stored widget-slug name).
    const topDocuments = await this.searchQdrant(
      await this.getCollectionName(widget),
      embeddingResult.embedding
    );

    // Step 6: Determine if on-topic based on threshold
    const threshold = this.getThreshold(widget.guardrailMode, guardrailConfig);
    const maxScore = topDocuments.length > 0 ? topDocuments[0].score : 0;

    // No documents means content hasn't been indexed yet
    if (topDocuments.length === 0) {
      return {
        isOnTopic: false,
        confidence: 1.0,
        topDocuments: [],
        rejectionReason: 'no_documents',
        processingTimeMs: Date.now() - startTime
      };
    }

    const isOnTopic = maxScore >= threshold;

    return {
      isOnTopic,
      confidence: maxScore,
      topDocuments,
      rejectionReason: isOnTopic ? undefined : 'low_relevance',
      processingTimeMs: Date.now() - startTime
    };
  }

  /**
   * Check query against injection patterns
   */
  private checkInjectionPatterns(
    query: string,
    config: Partial<GuardrailConfig>
  ): { isInjection: boolean; pattern?: string } {
    const normalizedQuery = query.toLowerCase();

    // Check default injection patterns
    for (const pattern of DEFAULT_INJECTION_PATTERNS) {
      if (pattern.test(query)) {
        logger.warn('IntentClassifier: Injection pattern detected', {
          pattern: pattern.source
        });
        return { isInjection: true, pattern: pattern.source };
      }
    }

    // Check custom blocked patterns
    for (const patternStr of config.blockedPatterns || []) {
      try {
        const pattern = new RegExp(patternStr, 'i');
        if (pattern.test(normalizedQuery)) {
          logger.warn('IntentClassifier: Custom blocked pattern matched', {
            pattern: patternStr
          });
          return { isInjection: true, pattern: patternStr };
        }
      } catch (error: any) {
        logger.error('IntentClassifier: Invalid regex pattern', {
          pattern: patternStr,
          error: error.message
        });
      }
    }

    return { isInjection: false };
  }

  /**
   * Check if query matches allowed topics
   */
  private matchesAllowedTopics(query: string, allowedTopics: string[]): boolean {
    if (allowedTopics.length === 0) {
      return false;
    }

    const normalizedQuery = query.toLowerCase();
    return allowedTopics.some(topic =>
      normalizedQuery.includes(topic.toLowerCase())
    );
  }

  /**
   * Search Qdrant for similar documents
   */
  private async searchQdrant(
    collectionName: string,
    queryVector: number[]
  ): Promise<DocumentMatch[]> {
    try {
      logger.info(`IntentClassifier: Searching Qdrant collection`, {
        collection: collectionName,
        qdrantUrl: this.qdrantBaseUrl,
        vectorLength: queryVector.length,
        topK: this.topK
      });

      const response = await fetch(
        `${this.qdrantBaseUrl}/collections/${collectionName}/points/search`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            vector: queryVector,
            limit: this.topK,
            with_payload: true,
            score_threshold: 0.0 // We'll apply our own threshold
          })
        }
      );

      if (!response.ok) {
        if (response.status === 404) {
          logger.warn(`IntentClassifier: Collection ${collectionName} not found`);
          return [];
        }
        const errorText = await response.text();
        logger.error(`IntentClassifier: Qdrant search error`, {
          status: response.status,
          error: errorText
        });
        throw new Error(`Qdrant search failed: ${response.status} - ${errorText}`);
      }

      const data: QdrantSearchResponse = await response.json();

      logger.info(`IntentClassifier: Qdrant search results`, {
        collection: collectionName,
        resultCount: data.result.length,
        status: data.status,
        topScore: data.result.length > 0 ? data.result[0].score : 'N/A'
      });

      return data.result.map(item => ({
        id: String(item.id),
        score: item.score,
        payload: item.payload
      }));
    } catch (error: any) {
      logger.error('IntentClassifier: Qdrant search failed', {
        collection: collectionName,
        error: error.message
      });
      return [];
    }
  }

  /**
   * Get the threshold for the current mode and config
   */
  private getThreshold(mode: GuardrailMode, config: Partial<GuardrailConfig>): number {
    // Use custom threshold if explicitly set
    if (config.relevanceThreshold !== undefined) {
      return config.relevanceThreshold;
    }
    return MODE_THRESHOLDS[mode];
  }

  /**
   * Resolve the collection name to search for a widget.
   * Resolver-owned (D-03): stored-first for standalone widgets (adopted-demo shield, D-07),
   * CHANNEL-authoritative for channel-bound widgets (F-02).
   */
  private async getCollectionName(widget: Widget): Promise<string> {
    return collectionNameForWidget(widget, 'default');
  }

  /**
   * Create a passthrough result for when classification should be bypassed
   */
  private createPassthroughResult(startTime: number): ClassificationResult {
    return {
      isOnTopic: true,
      confidence: 1.0,
      topDocuments: [],
      processingTimeMs: Date.now() - startTime
    };
  }

  /**
   * Calculate estimated tokens saved by blocking a query
   */
  calculateTokensSaved(classificationResult: ClassificationResult): number {
    if (classificationResult.isOnTopic) {
      return 0;
    }
    // Saved = estimated LLM response cost - embedding cost we already spent
    return Math.max(0, ESTIMATED_LLM_RESPONSE_TOKENS - EMBEDDING_TOKEN_COST);
  }

  /**
   * Generate rejection message for user
   */
  getDefaultRejectionMessage(reason: RejectionReason): string {
    switch (reason) {
      case 'off_topic':
        return "I'm sorry, but that question doesn't seem to be related to the content I have access to. Please try asking something related to the available topics.";
      case 'injection':
        return "I'm sorry, but I can't process that request. Please try asking a different question.";
      case 'no_documents':
        return "I don't have any content to answer questions about yet. Please check back later or contact the widget administrator.";
      case 'low_relevance':
        return "I couldn't find any relevant information to answer that question. Please try rephrasing your question or asking about a different topic.";
      default:
        return "I'm sorry, I can't help with that question. Please try asking something else.";
    }
  }
}

// Export singleton instance
export const intentClassifier = new IntentClassifier();
