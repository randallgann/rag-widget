/**
 * URL Source Types
 * Types for URL content crawling feature
 */

// Processing stages for URL crawling
export type UrlProcessingStage =
  | 'validating'
  | 'crawling'
  | 'extracting'
  | 'chunking'
  | 'embedding'
  | 'completed';

// Processing status (matches database enum)
export type ProcessingStatus = 'pending' | 'processing' | 'completed' | 'failed';

/**
 * URL validation result
 */
export interface UrlValidationResult {
  isValid: boolean;
  normalizedUrl: string | null;
  errors: string[];
}

/**
 * Options for creating a URL source
 */
export interface CreateUrlSourceOptions {
  widgetId: string;
  userId: string;
  url: string;
  crawlDepth?: number;
}

/**
 * Options for listing URL sources
 */
export interface ListUrlSourcesOptions {
  widgetId: string;
  userId: string;
  status?: ProcessingStatus;
  limit?: number;
  offset?: number;
}

/**
 * Options for updating URL source status
 */
export interface UpdateUrlSourceStatusOptions {
  urlSourceId: string;
  status: ProcessingStatus;
  progress?: number;
  stage?: UrlProcessingStage;
  error?: string | null;
}

/**
 * Crawl result from Firecrawl
 */
export interface CrawlResult {
  url: string;
  title: string;
  content: string;
  markdown: string;
  html?: string;
  metadata?: {
    title?: string;
    description?: string;
    language?: string;
    author?: string;
    publishedDate?: string;
    [key: string]: unknown;
  };
}

/**
 * URL processing request (Pub/Sub message)
 */
export interface UrlProcessingRequest {
  type: 'url';
  urlSourceId: string;
  widgetId: string;
  userId: string;
  url: string;
  crawlDepth: number;
  contextId: string;  // For Qdrant collection naming
}

/**
 * URL processing status update (Pub/Sub message)
 */
export interface UrlProcessingStatusUpdate {
  urlSourceId: string;
  status: ProcessingStatus;
  progress: number;
  stage: UrlProcessingStage;
  pageCount?: number;
  chunkCount?: number;
  characterCount?: number;
  error?: string;
}

/**
 * Qdrant metadata for URL source content
 */
export interface UrlSourceQdrantMetadata {
  sourceType: 'url';
  sourceId: string;        // urlSourceId
  sourceUrl: string;       // original URL
  pageTitle: string;
  pageUrl: string;         // specific page if multi-page crawl
  crawledAt: string;       // ISO timestamp
  chunkIndex: number;
}

/**
 * Bulk URL import result
 */
export interface BulkUrlImportResult {
  added: Array<{
    id: string;
    url: string;
  }>;
  failed: Array<{
    url: string;
    error: string;
  }>;
}

/**
 * URL source response (for API)
 */
export interface UrlSourceResponse {
  id: string;
  widgetId: string;
  url: string;
  normalizedUrl: string;
  title: string | null;
  description: string | null;
  processingStatus: ProcessingStatus;
  processingProgress: number;
  processingStage: string | null;
  processingError: string | null;
  pageCount: number;
  chunkCount: number;
  characterCount: number;
  lastCrawledAt: string | null;
  crawlDepth: number;
  createdAt: string;
  updatedAt: string;
}
