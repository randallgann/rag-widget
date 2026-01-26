/**
 * OpenAI Embedding Service
 *
 * Provides embeddings for query classification using OpenAI's text-embedding-ada-002 model.
 * This is used by the IntentClassifier to compute query vectors for similarity comparison.
 */

import { logger } from '../../config/logger';
import { secretManagerService } from '../gcp/secretManagerService';

/**
 * Configuration for the embedding service
 */
interface EmbeddingServiceConfig {
  apiKey: string | null;
  model: string;
  baseUrl: string;
}

/**
 * Response from OpenAI embeddings API
 */
interface OpenAIEmbeddingResponse {
  object: string;
  data: Array<{
    object: string;
    embedding: number[];
    index: number;
  }>;
  model: string;
  usage: {
    prompt_tokens: number;
    total_tokens: number;
  };
}

/**
 * Result from embedding generation
 */
export interface EmbeddingResult {
  /** The embedding vector */
  embedding: number[];
  /** Tokens used for this embedding */
  tokensUsed: number;
  /** Model used for embedding */
  model: string;
}

/**
 * Service for generating text embeddings using OpenAI API
 */
class EmbeddingService {
  private config: EmbeddingServiceConfig;
  private initialized: boolean = false;
  private initializing: boolean = false;

  constructor() {
    this.config = {
      apiKey: null, // Will be fetched from Secret Manager
      model: process.env.EMBEDDING_MODEL || 'text-embedding-ada-002',
      baseUrl: process.env.OPENAI_API_BASE_URL || 'https://api.openai.com/v1'
    };
  }

  /**
   * Get the OpenAI API key from Secret Manager (with caching)
   */
  private async getApiKey(): Promise<string | null> {
    if (this.config.apiKey) {
      return this.config.apiKey;
    }

    try {
      this.config.apiKey = await secretManagerService.getSecret('OPENAI_API_KEY');
      return this.config.apiKey;
    } catch (error: any) {
      logger.error('EmbeddingService: Failed to get OPENAI_API_KEY from Secret Manager:', error.message);
      return null;
    }
  }

  /**
   * Initialize the service with API key validation
   */
  async initialize(): Promise<void> {
    if (this.initialized || this.initializing) {
      return;
    }

    this.initializing = true;

    try {
      const apiKey = await this.getApiKey();

      if (!apiKey) {
        logger.warn('EmbeddingService: OPENAI_API_KEY not available. Guardrail classification will be disabled.');
        return;
      }

      // Validate API key with a minimal request
      await this.getEmbedding('test');
      this.initialized = true;
      logger.info('EmbeddingService initialized successfully', {
        model: this.config.model
      });
    } catch (error: any) {
      logger.error('EmbeddingService initialization failed:', error.message);
      // Don't throw - service will be in degraded mode
    } finally {
      this.initializing = false;
    }
  }

  /**
   * Check if the service is available
   */
  isAvailable(): boolean {
    return this.initialized && !!this.config.apiKey;
  }

  /**
   * Generate an embedding for a single text string
   *
   * @param text The text to embed
   * @returns The embedding result or null if service is unavailable
   */
  async getEmbedding(text: string): Promise<EmbeddingResult | null> {
    const apiKey = await this.getApiKey();

    if (!apiKey) {
      logger.warn('EmbeddingService: Cannot generate embedding - API key not configured');
      return null;
    }

    try {
      const response = await fetch(`${this.config.baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model: this.config.model,
          input: text
        })
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`OpenAI API error: ${response.status} - ${errorText}`);
      }

      const data: OpenAIEmbeddingResponse = await response.json();

      if (!data.data || data.data.length === 0) {
        throw new Error('Invalid response from OpenAI API: no embeddings returned');
      }

      return {
        embedding: data.data[0].embedding,
        tokensUsed: data.usage.total_tokens,
        model: data.model
      };
    } catch (error: any) {
      logger.error('Error generating embedding:', error.message);
      throw error;
    }
  }

  /**
   * Generate embeddings for multiple texts in a single batch
   *
   * @param texts Array of texts to embed
   * @returns Array of embedding results
   */
  async getEmbeddings(texts: string[]): Promise<EmbeddingResult[] | null> {
    const apiKey = await this.getApiKey();

    if (!apiKey) {
      logger.warn('EmbeddingService: Cannot generate embeddings - API key not configured');
      return null;
    }

    if (texts.length === 0) {
      return [];
    }

    try {
      const response = await fetch(`${this.config.baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model: this.config.model,
          input: texts
        })
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`OpenAI API error: ${response.status} - ${errorText}`);
      }

      const data: OpenAIEmbeddingResponse = await response.json();

      // Sort by index to maintain order
      const sortedData = data.data.sort((a, b) => a.index - b.index);

      return sortedData.map(item => ({
        embedding: item.embedding,
        tokensUsed: Math.ceil(data.usage.total_tokens / texts.length), // Approximate per-text usage
        model: data.model
      }));
    } catch (error: any) {
      logger.error('Error generating batch embeddings:', error.message);
      throw error;
    }
  }

  /**
   * Compute cosine similarity between two embedding vectors
   *
   * @param embedding1 First embedding vector
   * @param embedding2 Second embedding vector
   * @returns Cosine similarity score (0-1)
   */
  computeSimilarity(embedding1: number[], embedding2: number[]): number {
    if (embedding1.length !== embedding2.length) {
      throw new Error('Embedding dimensions must match');
    }

    let dotProduct = 0;
    let norm1 = 0;
    let norm2 = 0;

    for (let i = 0; i < embedding1.length; i++) {
      dotProduct += embedding1[i] * embedding2[i];
      norm1 += embedding1[i] * embedding1[i];
      norm2 += embedding2[i] * embedding2[i];
    }

    const magnitude = Math.sqrt(norm1) * Math.sqrt(norm2);
    if (magnitude === 0) {
      return 0;
    }

    return dotProduct / magnitude;
  }

  /**
   * Get the embedding dimension for the current model
   */
  getEmbeddingDimension(): number {
    // text-embedding-ada-002 uses 1536 dimensions
    // text-embedding-3-small uses 1536 dimensions
    // text-embedding-3-large uses 3072 dimensions
    if (this.config.model.includes('3-large')) {
      return 3072;
    }
    return 1536;
  }
}

// Export singleton instance
export const embeddingService = new EmbeddingService();
