import chardet from 'chardet';
import iconv from 'iconv-lite';
import { logger } from '../../../config/logger';

export interface TextExtractionResult {
  success: boolean;
  text?: string;
  encoding?: string;
  error?: {
    code: 'ENCODING_ERROR' | 'EXTRACTION_FAILED' | 'EMPTY_FILE';
    message: string;
  };
}

/**
 * Extract text content from a plain text file buffer with encoding detection
 */
export async function extractTextFile(buffer: Buffer): Promise<TextExtractionResult> {
  try {
    // Check for empty file
    if (buffer.length === 0) {
      return {
        success: false,
        error: {
          code: 'EMPTY_FILE',
          message: 'File is empty.'
        }
      };
    }

    // Detect encoding
    const detectedEncoding = chardet.detect(buffer);
    const encoding = detectedEncoding || 'UTF-8';
    logger.debug(`Detected text encoding: ${encoding}`);

    // Check if iconv-lite supports this encoding
    if (!iconv.encodingExists(encoding)) {
      logger.warn(`Encoding ${encoding} not supported, falling back to UTF-8`);
      // Try UTF-8 as fallback
      const text = buffer.toString('utf-8');
      return {
        success: true,
        text,
        encoding: 'UTF-8'
      };
    }

    // Decode with detected encoding
    const text = iconv.decode(buffer, encoding);

    if (!text || text.trim().length === 0) {
      return {
        success: false,
        error: {
          code: 'EMPTY_FILE',
          message: 'File contains no readable text.'
        }
      };
    }

    return {
      success: true,
      text,
      encoding
    };
  } catch (error: any) {
    logger.error('Text extraction error:', error);
    return {
      success: false,
      error: {
        code: 'ENCODING_ERROR',
        message: `Failed to read text file: ${error.message}`
      }
    };
  }
}
