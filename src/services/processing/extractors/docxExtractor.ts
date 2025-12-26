import mammoth from 'mammoth';
import { logger } from '../../../config/logger';

export interface DocxExtractionResult {
  success: boolean;
  text?: string;
  warnings?: string[];
  error?: {
    code: 'INVALID_FORMAT' | 'EXTRACTION_FAILED' | 'NO_TEXT';
    message: string;
  };
}

/**
 * Extract text content from a DOCX buffer
 */
export async function extractDocxText(buffer: Buffer): Promise<DocxExtractionResult> {
  try {
    const result = await mammoth.extractRawText({ buffer });

    // Log any warnings from mammoth
    if (result.messages && result.messages.length > 0) {
      const warnings = result.messages.map((m: any) => m.message);
      logger.warn('DOCX extraction warnings:', warnings);
    }

    if (!result.value || result.value.trim().length === 0) {
      return {
        success: false,
        error: {
          code: 'NO_TEXT',
          message: 'No text content found in document.'
        }
      };
    }

    return {
      success: true,
      text: result.value,
      warnings: result.messages?.map((m: any) => m.message)
    };
  } catch (error: any) {
    logger.error('DOCX extraction error:', error);

    // Check for invalid format
    if (error.message?.includes('Could not find') || error.message?.includes('not a valid')) {
      return {
        success: false,
        error: {
          code: 'INVALID_FORMAT',
          message: 'The file is not a valid DOCX document. Note: Old .doc format is not supported, only .docx.'
        }
      };
    }

    return {
      success: false,
      error: {
        code: 'EXTRACTION_FAILED',
        message: `Failed to extract text: ${error.message}`
      }
    };
  }
}
