import { logger } from '../../config/logger';

export interface TextChunk {
  text: string;
  index: number;
  startPosition: number;
  endPosition: number;
  estimatedTokens: number;
}

export interface ChunkingOptions {
  targetChars?: number;      // Target characters per chunk (default: 1000, ~250 tokens)
  overlapChars?: number;     // Overlap between chunks (default: 200, ~50 tokens)
  maxChars?: number;         // Hard maximum characters (default: 2000, ~500 tokens)
}

const DEFAULT_OPTIONS: Required<ChunkingOptions> = {
  targetChars: 1000,    // ~250 tokens
  overlapChars: 200,    // ~50 tokens
  maxChars: 2000        // ~500 tokens
};

// Simple token estimation: ~4 characters per token for English text
const CHARS_PER_TOKEN = 4;

/**
 * Split text at sentence boundaries
 */
function splitIntoSentences(text: string): string[] {
  // Split on sentence-ending punctuation followed by whitespace
  // This handles: periods, exclamation marks, question marks
  // Keeps abbreviations like "Dr.", "Mr.", "Inc." etc. together
  const sentences: string[] = [];
  const _currentSentence = '';

  // Simple sentence boundary detection
  const parts = text.split(/(?<=[.!?])\s+/);

  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed) {
      sentences.push(trimmed);
    }
  }

  // Handle case where text doesn't have sentence punctuation
  if (sentences.length === 0 && text.trim()) {
    sentences.push(text.trim());
  }

  return sentences;
}

/**
 * Split a long sentence at word boundaries
 */
function splitLongSentence(sentence: string, maxChars: number, overlapChars: number): string[] {
  const words = sentence.split(/\s+/);
  const chunks: string[] = [];
  let currentChunk: string[] = [];
  let currentLength = 0;

  for (const word of words) {
    const wordLength = word.length + 1; // +1 for space

    if (currentLength + wordLength > maxChars && currentChunk.length > 0) {
      // Save current chunk
      chunks.push(currentChunk.join(' '));

      // Calculate overlap: keep last N words worth of characters
      const overlapWords: string[] = [];
      let overlapLength = 0;
      for (let i = currentChunk.length - 1; i >= 0 && overlapLength < overlapChars; i--) {
        overlapWords.unshift(currentChunk[i]);
        overlapLength += currentChunk[i].length + 1;
      }

      currentChunk = overlapWords;
      currentLength = currentChunk.join(' ').length;
    }

    currentChunk.push(word);
    currentLength += wordLength;
  }

  // Add remaining chunk
  if (currentChunk.length > 0) {
    chunks.push(currentChunk.join(' '));
  }

  return chunks;
}

/**
 * Chunk text into segments optimized for embedding/RAG
 */
export function chunkText(text: string, options: ChunkingOptions = {}): TextChunk[] {
  const opts = { ...DEFAULT_OPTIONS, ...options };

  // Normalize whitespace
  const normalizedText = text.replace(/\s+/g, ' ').trim();

  if (!normalizedText) {
    return [];
  }

  // Split into sentences
  const sentences = splitIntoSentences(normalizedText);

  if (sentences.length === 0) {
    return [];
  }

  const chunks: TextChunk[] = [];
  let currentChunkSentences: string[] = [];
  let currentLength = 0;
  let textPosition = 0;
  let chunkStartPos = 0;

  for (const sentence of sentences) {
    // Handle very long sentences by splitting them
    if (sentence.length > opts.maxChars) {
      // First, flush current chunk
      if (currentChunkSentences.length > 0) {
        const chunkText = currentChunkSentences.join(' ');
        chunks.push({
          text: chunkText,
          index: chunks.length,
          startPosition: chunkStartPos,
          endPosition: textPosition,
          estimatedTokens: Math.ceil(chunkText.length / CHARS_PER_TOKEN)
        });
        currentChunkSentences = [];
        currentLength = 0;
      }

      // Split the long sentence
      const subChunks = splitLongSentence(sentence, opts.targetChars, opts.overlapChars);
      for (const subChunk of subChunks) {
        chunks.push({
          text: subChunk,
          index: chunks.length,
          startPosition: textPosition,
          endPosition: textPosition + subChunk.length,
          estimatedTokens: Math.ceil(subChunk.length / CHARS_PER_TOKEN)
        });
      }

      textPosition += sentence.length + 1;
      chunkStartPos = textPosition;
      continue;
    }

    // Check if adding this sentence would exceed target
    const sentenceLength = sentence.length + (currentChunkSentences.length > 0 ? 1 : 0); // +1 for space

    if (currentLength + sentenceLength > opts.targetChars && currentChunkSentences.length > 0) {
      // Save current chunk
      const chunkText = currentChunkSentences.join(' ');
      chunks.push({
        text: chunkText,
        index: chunks.length,
        startPosition: chunkStartPos,
        endPosition: textPosition,
        estimatedTokens: Math.ceil(chunkText.length / CHARS_PER_TOKEN)
      });

      // Calculate overlap: keep last sentences until we have ~overlapChars
      const overlapSentences: string[] = [];
      let overlapLength = 0;
      for (let i = currentChunkSentences.length - 1; i >= 0 && overlapLength < opts.overlapChars; i--) {
        overlapSentences.unshift(currentChunkSentences[i]);
        overlapLength += currentChunkSentences[i].length + 1;
      }

      currentChunkSentences = overlapSentences;
      currentLength = overlapLength;
      chunkStartPos = textPosition - overlapLength;
    }

    currentChunkSentences.push(sentence);
    currentLength += sentenceLength;
    textPosition += sentence.length + 1;
  }

  // Add final chunk
  if (currentChunkSentences.length > 0) {
    const chunkText = currentChunkSentences.join(' ');
    chunks.push({
      text: chunkText,
      index: chunks.length,
      startPosition: chunkStartPos,
      endPosition: textPosition,
      estimatedTokens: Math.ceil(chunkText.length / CHARS_PER_TOKEN)
    });
  }

  logger.debug(`Created ${chunks.length} chunks from ${normalizedText.length} characters`);

  return chunks;
}

/**
 * Get statistics about the chunks
 */
export function getChunkStats(chunks: TextChunk[]): {
  totalChunks: number;
  totalCharacters: number;
  totalEstimatedTokens: number;
  avgChunkLength: number;
  avgEstimatedTokens: number;
} {
  if (chunks.length === 0) {
    return {
      totalChunks: 0,
      totalCharacters: 0,
      totalEstimatedTokens: 0,
      avgChunkLength: 0,
      avgEstimatedTokens: 0
    };
  }

  const totalCharacters = chunks.reduce((sum, chunk) => sum + chunk.text.length, 0);
  const totalEstimatedTokens = chunks.reduce((sum, chunk) => sum + chunk.estimatedTokens, 0);

  return {
    totalChunks: chunks.length,
    totalCharacters,
    totalEstimatedTokens,
    avgChunkLength: Math.round(totalCharacters / chunks.length),
    avgEstimatedTokens: Math.round(totalEstimatedTokens / chunks.length)
  };
}
