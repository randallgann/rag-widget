import { logger } from '../../../config/logger';
import { secretManagerService } from '../../gcp/secretManagerService';
import { Scorer, ScoringInput, StrategyResult } from './types';

/** Cached API key (resolved once, reused) */
let cachedApiKey: string | null = null;

/**
 * Resolve OpenAI API key: Secret Manager first, env var fallback, cached.
 */
async function getApiKey(): Promise<string> {
  if (cachedApiKey) {
    return cachedApiKey;
  }

  try {
    const secret = await secretManagerService.getSecret('OPENAI_API_KEY');
    if (secret) {
      cachedApiKey = secret;
      return secret;
    }
  } catch (error: any) {
    logger.warn('Semantic scorer: Secret Manager unavailable, falling back to env var', {
      error: error.message,
    });
  }

  const envKey = process.env.OPENAI_API_KEY;
  if (!envKey) {
    throw new Error('OpenAI API key not available: neither Secret Manager nor OPENAI_API_KEY env var provided');
  }

  cachedApiKey = envKey;
  return envKey;
}

/**
 * OpenAI embeddings API response shape.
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
 * Compute cosine similarity between two embedding vectors.
 *
 * Pure function: dot product / (magnitude_a * magnitude_b).
 * Returns 0 for zero-magnitude vectors (avoids division by zero).
 *
 * Copied math from embeddingService.computeSimilarity -- NOT imported
 * to avoid coupling to the stateful guardrails singleton.
 */
export function computeCosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new Error(`Embedding dimensions must match: got ${a.length} and ${b.length}`);
  }

  let dotProduct = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  const magnitude = Math.sqrt(normA) * Math.sqrt(normB);
  if (magnitude === 0) {
    return 0;
  }

  return dotProduct / magnitude;
}

/**
 * Fetch embeddings from OpenAI API for an array of texts in a single batch call.
 * Returns embeddings sorted by input index order.
 */
async function fetchEmbeddings(
  texts: string[],
  apiKey: string,
  model: string
): Promise<{ embeddings: number[][]; tokensUsed: number; model: string }> {
  const response = await fetch('https://api.openai.com/v1/embeddings', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      input: texts,
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`OpenAI embeddings API error: ${response.status} - ${errorText}`);
  }

  const data: OpenAIEmbeddingResponse = await response.json();

  // Sort by index to maintain input order
  const sorted = data.data.sort((a, b) => a.index - b.index);

  return {
    embeddings: sorted.map(item => item.embedding),
    tokensUsed: data.usage.total_tokens,
    model: data.model,
  };
}

/**
 * Semantic similarity scorer.
 *
 * Uses OpenAI text-embedding-3-small to compute cosine similarity
 * between the response and expected answer embeddings.
 *
 * For multiple expectedAnswers, scores against each independently
 * (all texts batched in one API call) and returns the maximum
 * similarity score (best-match strategy).
 *
 * Does NOT import or reuse the guardrails embeddingService singleton
 * (locked research finding: it defaults to text-embedding-ada-002
 * and is a stateful singleton).
 */
export const semanticScorer: Scorer = {
  name: 'semantic',

  async score(input: ScoringInput, passThreshold: number): Promise<StrategyResult> {
    const startTime = Date.now();

    const { response, expectedAnswers } = input;

    if (expectedAnswers.length === 0) {
      return {
        strategy: 'semantic',
        reasoning: null,
        verdict: null,
        score: 0,
        passed: false,
        duration_ms: Date.now() - startTime,
        details: { error: 'No expected answers provided' },
      };
    }

    const apiKey = await getApiKey();
    const model = process.env.EVAL_EMBEDDING_MODEL || 'text-embedding-3-small';

    // Batch all texts in one API call: [response, ...expectedAnswers]
    const allTexts = [response, ...expectedAnswers];
    const { embeddings, tokensUsed, model: resolvedModel } = await fetchEmbeddings(allTexts, apiKey, model);

    const responseEmbedding = embeddings[0];

    // Compute cosine similarity of response vs each expected answer
    let bestScore = 0;
    let bestMatchIndex = 0;

    for (let i = 0; i < expectedAnswers.length; i++) {
      const expectedEmbedding = embeddings[i + 1];
      const similarity = computeCosineSimilarity(responseEmbedding, expectedEmbedding);

      if (similarity > bestScore) {
        bestScore = similarity;
        bestMatchIndex = i;
      }
    }

    const duration_ms = Date.now() - startTime;

    return {
      strategy: 'semantic',
      reasoning: null,
      verdict: null,
      score: bestScore,
      passed: bestScore >= passThreshold,
      duration_ms,
      details: {
        model: resolvedModel,
        tokensUsed,
        bestMatchIndex,
        expectedAnswersCount: expectedAnswers.length,
      },
    };
  },
};
