import { stemmer } from 'stemmer';
import { Scorer, ScoringInput, StrategyResult, KeywordMatchDetail } from './types';

/**
 * Common English stop words to filter from keyword extraction.
 * Kept short (~25 words) to avoid over-filtering meaningful terms.
 */
const STOP_WORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'in', 'on', 'at',
  'to', 'for', 'of', 'with', 'and', 'or', 'but', 'not', 'it', 'this',
  'that', 'by', 'from', 'as', 'be', 'has', 'have', 'had', 'do', 'does',
]);

/**
 * Normalize a text string for matching:
 * - Lowercase
 * - Trim whitespace
 * - Collapse multiple spaces to single space
 */
function normalize(text: string): string {
  return text.toLowerCase().trim().replace(/\s+/g, ' ');
}

/**
 * Extract keywords from an expected answer string.
 * Splits on whitespace/punctuation, filters stop words, returns normalized keywords.
 */
function extractKeywords(text: string): string[] {
  const normalized = normalize(text);
  // Split on non-alphanumeric characters (keeping hyphenated words and apostrophes within words)
  const tokens = normalized.split(/[\s,;:!?()[\]{}"]+/).filter(Boolean);

  // Filter stop words and empty tokens
  return tokens.filter(token => {
    const cleaned = token.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
    return cleaned.length > 0 && !STOP_WORDS.has(cleaned);
  }).map(token => token.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, ''));
}

/**
 * Tokenize a text string and stem each token using Porter stemmer.
 * Returns an array of stemmed tokens for comparison.
 */
function tokenizeAndStem(text: string): string[] {
  const normalized = normalize(text);
  const tokens = normalized.split(/[\s,;:!?()[\]{}"]+/).filter(Boolean);
  return tokens.map(token => {
    const cleaned = token.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
    return cleaned.length > 0 ? stemmer(cleaned) : '';
  }).filter(Boolean);
}

/**
 * Score a response against a single expected answer.
 * Returns the score (0-1) and per-keyword match details.
 */
function scoreAgainstAnswer(
  normalizedResponse: string,
  stemmedResponseTokens: string[],
  expectedAnswer: string
): { score: number; matches: KeywordMatchDetail[] } {
  const keywords = extractKeywords(expectedAnswer);

  // If no keywords extracted, score is 0
  if (keywords.length === 0) {
    return { score: 0, matches: [] };
  }

  const matches: KeywordMatchDetail[] = keywords.map(keyword => {
    // Try exact substring match on the normalized response (case-insensitive)
    if (normalizedResponse.includes(keyword)) {
      return { keyword, found: true, matchedAs: 'exact' as const };
    }

    // Try stemmed match: stem the keyword and check against stemmed response tokens
    const stemmedKeyword = stemmer(keyword);
    if (stemmedResponseTokens.includes(stemmedKeyword)) {
      return { keyword, found: true, matchedAs: 'stemmed' as const };
    }

    return { keyword, found: false };
  });

  const matchedCount = matches.filter(m => m.found).length;
  const score = matchedCount / keywords.length;

  return { score, matches };
}

/**
 * Keyword scorer implementation.
 *
 * Scoring behavior:
 * 1. Extracts keywords from each expectedAnswer (filtering stop words)
 * 2. Normalizes response and keywords to lowercase
 * 3. For each keyword: tries exact substring match, then stemmed match (Porter stemmer)
 * 4. Reports per-keyword match details (keyword, found, matchedAs)
 * 5. Score = matchedCount / totalKeywords (0-1 normalized)
 * 6. Multi-answer best-match: scores against each expectedAnswer, returns highest
 * 7. Measures wall-clock time in duration_ms
 */
export const keywordScorer: Scorer = {
  name: 'keyword',

  async score(input: ScoringInput, passThreshold: number): Promise<StrategyResult> {
    const startTime = Date.now();

    const { response, expectedAnswers } = input;

    // Normalize the response once
    const normalizedResponse = normalize(response);
    const stemmedResponseTokens = tokenizeAndStem(response);

    // Score against each expected answer independently (multi-answer best-match)
    let bestScore = 0;
    let bestMatches: KeywordMatchDetail[] = [];
    let bestAnswerIndex = 0;

    for (let i = 0; i < expectedAnswers.length; i++) {
      const result = scoreAgainstAnswer(normalizedResponse, stemmedResponseTokens, expectedAnswers[i]);

      if (result.score > bestScore || (i === 0 && result.score === 0)) {
        bestScore = result.score;
        bestMatches = result.matches;
        bestAnswerIndex = i;
      }
    }

    // If no expected answers provided, score is 0
    if (expectedAnswers.length === 0) {
      bestScore = 0;
      bestMatches = [];
    }

    const duration_ms = Date.now() - startTime;

    return {
      strategy: 'keyword',
      reasoning: null,
      verdict: null,
      score: bestScore,
      passed: bestScore >= passThreshold,
      duration_ms,
      details: {
        matches: bestMatches,
        bestAnswerIndex,
        totalKeywords: bestMatches.length,
        matchedKeywords: bestMatches.filter(m => m.found).length,
        expectedAnswersCount: expectedAnswers.length,
      },
    };
  },
};
