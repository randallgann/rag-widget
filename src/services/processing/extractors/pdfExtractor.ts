import * as pdfParse from 'pdf-parse';
import { logger } from '../../../config/logger';

// pdf-parse exports a default function - access it properly
const pdf = (pdfParse as any).default || pdfParse;

export interface PDFExtractionResult {
  success: boolean;
  text?: string;
  pageCount?: number;
  info?: {
    title?: string;
    author?: string;
    creationDate?: Date;
  };
  error?: {
    code: 'PASSWORD_REQUIRED' | 'CORRUPTED' | 'EXTRACTION_FAILED' | 'NO_TEXT';
    message: string;
  };
}

/**
 * Extract text content from a PDF buffer
 */
export async function extractPdfText(buffer: Buffer): Promise<PDFExtractionResult> {
  try {
    const data = await pdf(buffer);

    // Check for scanned PDF (no text extracted)
    if (!data.text || data.text.trim().length === 0) {
      return {
        success: false,
        pageCount: data.numpages,
        error: {
          code: 'NO_TEXT',
          message: 'No text content found. This may be a scanned PDF (OCR not supported).'
        }
      };
    }

    return {
      success: true,
      text: data.text,
      pageCount: data.numpages,
      info: {
        title: data.info?.Title,
        author: data.info?.Author,
        creationDate: data.info?.CreationDate ? new Date(data.info.CreationDate) : undefined
      }
    };
  } catch (error: any) {
    logger.error('PDF extraction error:', error);

    // Check for password-protected PDF
    if (error.message?.includes('password') || error.message?.includes('encrypted')) {
      return {
        success: false,
        error: {
          code: 'PASSWORD_REQUIRED',
          message: 'This PDF is password-protected. Please upload an unlocked version.'
        }
      };
    }

    // Check for corrupted PDF
    if (error.message?.includes('Invalid') || error.message?.includes('not a PDF')) {
      return {
        success: false,
        error: {
          code: 'CORRUPTED',
          message: 'The PDF file appears to be corrupted or invalid.'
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
