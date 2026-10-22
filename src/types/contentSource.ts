/**
 * Content Source Types
 * Types for the unified content source model that consolidates
 * YouTube videos, document uploads, and URL content
 */

// Content source type enum (matches database)
export type ContentSourceType = 'youtube' | 'upload' | 'url';

// Processing status (matches existing database enum)
export type ContentProcessingStatus = 'pending' | 'processing' | 'completed' | 'failed';

// Processing stages for each content type
export type YouTubeProcessingStage =
  | 'downloading'
  | 'extracting_audio'
  | 'transcribing'
  | 'embedding'
  | 'completed';

export type UploadProcessingStage =
  | 'uploading'
  | 'extracting_text'
  | 'chunking'
  | 'embedding'
  | 'completed';

export type UrlProcessingStage =
  | 'validating'
  | 'crawling'
  | 'extracting'
  | 'chunking'
  | 'embedding'
  | 'completed';

export type ContentProcessingStage = YouTubeProcessingStage | UploadProcessingStage | UrlProcessingStage;

/**
 * YouTube video metadata stored in content_sources.metadata JSONB
 */
export interface YouTubeMetadata {
  youtubeVideoId: string;
  youtubeChannelId?: string;     // YouTube channel ID (external)
  youtubeChannelName?: string;
  channelId?: string;            // Our Channel entity ID (optional, for auth)
  thumbnailUrl?: string;
  duration?: string;             // ISO 8601 duration
  durationSeconds?: number;
  viewCount?: number;
  likeCount?: number;
  publishedAt?: string;          // ISO 8601 date
  tags?: string[];
}

/**
 * Upload metadata stored in content_sources.metadata JSONB
 */
export interface UploadMetadata {
  originalFilename: string;
  fileSize: number;
  mimeType: string;
  format: string;                // pdf, docx, txt, mp3, mp4, etc.
  gcsPath: string;               // GCS bucket path
  audioPath?: string;            // For media files - extracted audio path
  transcriptPath?: string;       // GCS path to transcript file
  pageCount?: number;            // For PDFs/documents
  language?: string;
  tags?: string[];
}

/**
 * URL metadata stored in content_sources.metadata JSONB
 */
export interface UrlMetadata {
  url: string;
  normalizedUrl: string;
  crawlDepth: number;
  maxPages?: number;
  pagesProcessed?: number;
  contentHash?: string;          // SHA-256 for change detection
  characterCount?: number;
  chunkCount?: number;
  lastCrawledAt?: string;        // ISO 8601 date
  // Partial success tracking
  partialSuccess?: boolean;      // True if some pages succeeded but others failed
  pagesFailed?: number;          // Number of pages that failed to crawl
  failedUrls?: string[];         // URLs that failed (limited to avoid DB bloat)
}

/**
 * The paid attempt in flight (Issue #34 R22): set with its debit, in the same transaction, so a
 * failure refunds exactly that attempt. Absent for free sources (URLs, documents).
 */
export interface PaidAttemptMetadata {
  currentAttemptKey?: string;
}

/**
 * Union type for all metadata types
 */
export type ContentMetadata = (YouTubeMetadata | UploadMetadata | UrlMetadata) & PaidAttemptMetadata;

/**
 * Type guard for YouTube metadata
 */
export function isYouTubeMetadata(metadata: ContentMetadata): metadata is YouTubeMetadata {
  return 'youtubeVideoId' in metadata;
}

/**
 * Type guard for Upload metadata
 */
export function isUploadMetadata(metadata: ContentMetadata): metadata is UploadMetadata {
  return 'originalFilename' in metadata && 'gcsPath' in metadata;
}

/**
 * Type guard for URL metadata
 */
export function isUrlMetadata(metadata: ContentMetadata): metadata is UrlMetadata {
  return 'url' in metadata && 'normalizedUrl' in metadata;
}

/**
 * Options for creating a content source
 */
export interface CreateContentSourceOptions {
  widgetId: string;
  userId: string;
  sourceType: ContentSourceType;
  title: string;
  description?: string;
  metadata: ContentMetadata;
}

/**
 * Options for listing content sources
 */
export interface ListContentSourcesOptions {
  widgetId: string;
  userId?: string;
  sourceType?: ContentSourceType;
  processingStatus?: ContentProcessingStatus;
  limit?: number;
  offset?: number;
}

/**
 * Options for updating content source status
 */
export interface UpdateContentSourceStatusOptions {
  contentSourceId: string;
  processingStatus: ContentProcessingStatus;
  processingProgress?: number;
  processingStage?: ContentProcessingStage;
  processingError?: string | null;
  vectorCount?: number;
}

/**
 * Content processing request (Pub/Sub message)
 */
export interface ContentProcessingRequest {
  contentSourceId: string;
  widgetId: string;
  userId: string;
  sourceType: ContentSourceType;
  contextId: string;  // Widget slug or ID for Qdrant collection naming
  metadata: ContentMetadata;
}

/**
 * Content processing status update (Pub/Sub message)
 */
export interface ContentProcessingStatusUpdate {
  contentSourceId: string;
  widgetId: string;
  sourceType: ContentSourceType;
  processingStatus: ContentProcessingStatus;
  processingProgress: number;
  processingStage: ContentProcessingStage;
  vectorCount?: number;
  error?: string;
}

/**
 * Qdrant vector metadata for content source
 */
export interface ContentSourceQdrantMetadata {
  content_source_id: string;     // Required for targeted deletion
  widget_id: string;             // Tenant filter
  user_id: string;               // User context
  source_type: ContentSourceType;

  // Content fields
  text: string;
  title: string;
  chunk_index: number;

  // YouTube-specific (optional)
  youtube_video_id?: string;
  timestamp_start?: number;
  timestamp_end?: number;

  // Upload-specific (optional)
  page_number?: number;
  filename?: string;

  // URL-specific (optional)
  page_url?: string;
  crawled_at?: string;
}

/**
 * Content source response (for API)
 */
export interface ContentSourceResponse {
  id: string;
  widgetId: string;
  userId: string;
  sourceType: ContentSourceType;
  title: string;
  description: string | null;
  processingStatus: ContentProcessingStatus;
  processingProgress: number;
  processingStage: string | null;
  processingError: string | null;
  vectorCount: number;
  lastProcessedAt: string | null;
  metadata: ContentMetadata;
  status: 'active' | 'inactive' | 'pending';
  createdAt: string;
  updatedAt: string;
}

/**
 * Content source summary for widget list view
 */
export interface ContentSourceSummary {
  total: number;
  byType: {
    youtube: number;
    upload: number;
    url: number;
  };
  byStatus: {
    pending: number;
    processing: number;
    completed: number;
    failed: number;
  };
}

/**
 * Widget kernel status types (matches database CHECK constraint)
 */
export type WidgetKernelStatus = 'pending' | 'creating' | 'created' | 'failed';

/**
 * Widget Qdrant collection status types (matches database CHECK constraint)
 */
export type WidgetQdrantStatus = 'pending' | 'creating' | 'created' | 'failed';

/**
 * Home View Configuration Types
 * Configuration for the help center landing page in the widget
 */

/**
 * Ticket category displayed in home view
 */
export interface TicketCategory {
  id: string;
  label: string;
  icon: string;
  enabled: boolean;
}

/**
 * Bookmark/quick link displayed in home view
 */
export interface Bookmark {
  id: string;
  label: string;
  icon: string;
  url: string;
}

/**
 * Home view configuration for widget
 * Stored in widgets.home_view_config JSONB column
 */
export interface HomeViewConfig {
  enabled: boolean;
  greeting: string;
  logoUrl?: string;
  showStartChat: boolean;
  ticketCategories: TicketCategory[];
  bookmarks: Bookmark[];
}
