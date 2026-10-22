import { Storage } from '@google-cloud/storage';
import { PubSub } from '@google-cloud/pubsub';
import Upload from '../../db/models/Upload';
import Widget from '../../db/models/Widget';
import ContentSource from '../../db/models/ContentSource';
import { UploadMetadata } from '../../types/contentSource';
import { extractPdfText } from './extractors/pdfExtractor';
import { extractDocxText } from './extractors/docxExtractor';
import { extractTextFile } from './extractors/textExtractor';
import { chunkText, getChunkStats } from './chunker';
import { logger } from '../../config/logger';
import { config } from '../../config/environment';
import { attemptWhere, IN_FLIGHT_STATUSES } from '../billing/attemptGuard';

const storage = new Storage({
  projectId: config.gcp.projectId,
});
const pubsub = new PubSub({
  projectId: config.gcp.projectId,
});

const UPLOAD_BUCKET = process.env.GCS_UPLOAD_BUCKET || 'rag-widget-uploads';
const PROGRESS_TOPIC = config.gcp.pubsub.videoProcessingStatusTopic || 'video-processing-progress';
const RESULTS_TOPIC = config.gcp.pubsub.videoProcessingResultsTopic || 'video-processing-results';

/**
 * Interface for document processing request message (legacy - upload-based)
 */
export interface DocumentProcessingRequest {
  uploadId: string;
  userId: string;
  filePath: string;
  format: string;
  sourceType: 'upload';
  processingOptions?: {
    modelType?: string;
    language?: string;
  };
}

/**
 * Interface for widget-centric document processing request
 * Used when processing documents as ContentSource for a Widget
 */
export interface WidgetDocumentProcessingRequest {
  contentSourceId: string;
  widgetId: string;
  userId: string;
  filePath: string;
  format: string;
  title: string;
  originalFilename: string;
  fileSize: number;
  mimeType: string;
  processingOptions?: {
    modelType?: string;
    language?: string;
  };
}

/**
 * Interface for document segment (compatible with TranscriptMemoryService)
 */
export interface DocumentSegment {
  text: string;
  start_time: number;  // Using index as "time" for API compatibility
  end_time: number;
}

/**
 * Publish progress update to Pub/Sub
 */
async function publishProgress(
  uploadId: string,
  userId: string,
  stage: string,
  progress: number,
  details?: string
): Promise<void> {
  try {
    const topic = pubsub.topic(PROGRESS_TOPIC);
    await topic.publishMessage({
      data: Buffer.from(JSON.stringify({
        type: 'document',
        upload_id: uploadId,
        user_id: userId,
        stage,
        progress,
        details,
        timestamp: new Date().toISOString()
      }))
    });
  } catch (error: any) {
    logger.warn(`Failed to publish progress update: ${error.message}`);
  }
}

/**
 * Publish completion message for TranscriptMemoryService to pick up (legacy upload-based)
 */
async function publishCompletion(
  uploadId: string,
  userId: string,
  folderId: string | null,
  segments: DocumentSegment[],
  metadata: Record<string, any>
): Promise<void> {
  const topic = pubsub.topic(RESULTS_TOPIC);
  await topic.publishMessage({
    data: Buffer.from(JSON.stringify({
      message_id: `doc-${uploadId}-${Date.now()}`,
      type: 'document',
      upload_id: uploadId,
      video_id: uploadId,  // For compatibility with TranscriptMemoryService
      user_id: userId,
      channel_id: folderId,
      status: 'completed',
      segments,
      metadata,
      timestamp: new Date().toISOString()
    }))
  });
}

/**
 * Publish widget content completion message for TranscriptMemoryService to pick up
 * Uses the new widget_content message type for widget-centric processing
 */
async function publishWidgetContentCompletion(
  contentSourceId: string,
  widgetId: string,
  userId: string,
  sourceType: 'upload' | 'youtube' | 'url',
  segments: DocumentSegment[],
  metadata: Record<string, any>,
  status: 'completed' | 'failed' = 'completed',
  error?: string
): Promise<void> {
  const topic = pubsub.topic(RESULTS_TOPIC);
  await topic.publishMessage({
    data: Buffer.from(JSON.stringify({
      message_id: `widget-${sourceType}-${contentSourceId}-${Date.now()}`,
      type: 'widget_content',
      content_source_id: contentSourceId,
      widget_id: widgetId,
      user_id: userId,
      source_type: sourceType,
      status,
      segments: segments.map(s => ({
        text: s.text,
        start_time: s.start_time,
        end_time: s.end_time
      })),
      metadata,
      error,
      timestamp: new Date().toISOString()
    }))
  });
}

/**
 * Publish widget content progress update
 */
async function publishWidgetContentProgress(
  contentSourceId: string,
  widgetId: string,
  userId: string,
  stage: string,
  progress: number,
  details?: string
): Promise<void> {
  try {
    const topic = pubsub.topic(PROGRESS_TOPIC);
    await topic.publishMessage({
      data: Buffer.from(JSON.stringify({
        type: 'widget_content',
        content_source_id: contentSourceId,
        widget_id: widgetId,
        user_id: userId,
        stage,
        progress,
        details,
        timestamp: new Date().toISOString()
      }))
    });
  } catch (error: any) {
    logger.warn(`Failed to publish widget content progress update: ${error.message}`);
  }
}

/**
 * Extract GCS path components from full GCS URI
 */
function parseGcsPath(gcsUri: string): { bucket: string; path: string } {
  // Handle both gs:// URIs and direct paths
  const gsMatch = gcsUri.match(/^gs:\/\/([^/]+)\/(.+)$/);
  if (gsMatch) {
    return { bucket: gsMatch[1], path: gsMatch[2] };
  }

  // Assume it's a direct path in the default bucket
  return { bucket: UPLOAD_BUCKET, path: gcsUri };
}

/**
 * Determine file type from format string
 */
function getFileType(format: string): 'pdf' | 'docx' | 'txt' | null {
  const normalizedFormat = format.toLowerCase().trim();

  if (normalizedFormat === 'pdf' || normalizedFormat === 'application/pdf') {
    return 'pdf';
  }
  if (normalizedFormat === 'docx' ||
      normalizedFormat === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    return 'docx';
  }
  if (normalizedFormat === 'txt' || normalizedFormat === 'text/plain') {
    return 'txt';
  }

  return null;
}

/**
 * Check if a format is a document type we can process
 */
export function isDocumentFormat(format: string): boolean {
  return getFileType(format) !== null;
}

/**
 * Process a document upload
 */
export async function processDocument(request: DocumentProcessingRequest): Promise<void> {
  const { uploadId, userId, filePath, format } = request;

  logger.info(`Starting document processing: ${uploadId} (format: ${format})`);
  // This attempt's start (#34 R22): stamped on the row, and the failure write is pinned to it.
  const attemptStartedAt = new Date();

  try {
    // Get the upload record
    const upload = await Upload.findByPk(uploadId);
    if (!upload) {
      throw new Error(`Upload not found: ${uploadId}`);
    }

    // Update status to processing
    await upload.update({
      processingStatus: 'processing',
      processingStage: 'downloading',
      processingProgress: 5,
      processingStartedAt: attemptStartedAt,
      processingLastUpdated: new Date()
    });

    await publishProgress(uploadId, userId, 'downloading', 5, 'Downloading file from storage');

    // 1. Download file from GCS
    const { bucket: bucketName, path: objectPath } = parseGcsPath(filePath);
    const bucket = storage.bucket(bucketName);
    const file = bucket.file(objectPath);

    const [exists] = await file.exists();
    if (!exists) {
      throw new Error(`File not found in storage: ${filePath}`);
    }

    const [buffer] = await file.download();
    logger.info(`Downloaded file: ${buffer.length} bytes`);

    await upload.update({
      processingStage: 'extracting',
      processingProgress: 15,
      processingLastUpdated: new Date()
    });
    await publishProgress(uploadId, userId, 'extracting', 15, 'Extracting text from document');

    // 2. Extract text based on file type
    const fileType = getFileType(format);
    if (!fileType) {
      throw new Error(`Unsupported file format: ${format}`);
    }

    let text: string;
    let pageCount: number | undefined;

    switch (fileType) {
      case 'pdf': {
        const result = await extractPdfText(buffer);
        if (!result.success) {
          throw new Error(result.error?.message || 'PDF extraction failed');
        }
        text = result.text!;
        pageCount = result.pageCount;
        break;
      }
      case 'docx': {
        const result = await extractDocxText(buffer);
        if (!result.success) {
          throw new Error(result.error?.message || 'DOCX extraction failed');
        }
        text = result.text!;
        break;
      }
      case 'txt': {
        const result = await extractTextFile(buffer);
        if (!result.success) {
          throw new Error(result.error?.message || 'Text extraction failed');
        }
        text = result.text!;
        break;
      }
    }

    logger.info(`Extracted ${text.length} characters from ${fileType} (pages: ${pageCount || 'N/A'})`);

    await upload.update({
      processingStage: 'chunking',
      processingProgress: 35,
      processingLastUpdated: new Date()
    });
    await publishProgress(uploadId, userId, 'chunking', 35, 'Analyzing content and creating segments');

    // 3. Chunk the text
    const chunks = chunkText(text);
    const stats = getChunkStats(chunks);

    logger.info(`Created ${stats.totalChunks} chunks (avg ${stats.avgChunkLength} chars, ~${stats.avgEstimatedTokens} tokens)`);

    if (chunks.length === 0) {
      throw new Error('No content could be extracted from the document');
    }

    await upload.update({
      processingStage: 'preparing',
      processingProgress: 55,
      processingLastUpdated: new Date()
    });
    await publishProgress(uploadId, userId, 'preparing', 55, `Prepared ${chunks.length} segments for import`);

    // 4. Prepare segments for TranscriptMemoryService format
    // Using chunk index as start/end time for API compatibility
    const segments: DocumentSegment[] = chunks.map((chunk, index) => ({
      text: chunk.text,
      start_time: index,
      end_time: index + 1
    }));

    // 5. Update status before publishing completion
    await upload.update({
      processingStage: 'importing',
      processingProgress: 75,
      processingLastUpdated: new Date()
    });
    await publishProgress(uploadId, userId, 'importing', 75, 'Sending to knowledge base for embedding');

    // 6. Publish completion for TranscriptMemoryService to import to chat-copilot
    const metadata = {
      documentType: fileType,
      filename: upload.originalFilename,
      title: upload.title,
      pageCount,
      chunkCount: chunks.length,
      totalCharacters: text.length,
      estimatedTokens: stats.totalEstimatedTokens
    };

    await publishCompletion(
      uploadId,
      userId,
      upload.folderId || null,  // Pass null if no folderId, not 'default' (which is not a valid UUID)
      segments,
      metadata
    );

    logger.info(`Published document completion message for: ${uploadId}`);

    // Note: Final status update to 'completed' will be done by TranscriptMemoryService
    // after successfully importing to chat-copilot

  } catch (error: any) {
    logger.error(`Document processing failed for ${uploadId}:`, error);

    // Update database status to failed
    try {
      await Upload.update(
        {
          processingStatus: 'failed',
          processingError: error.message,
          processingStage: 'failed',
          processingLastUpdated: new Date()
        },
        { where: attemptWhere(uploadId, attemptStartedAt, IN_FLIGHT_STATUSES) }
      );
    } catch (updateError: any) {
      logger.error(`Failed to update upload status: ${updateError.message}`);
    }

    await publishProgress(uploadId, userId, 'failed', 0, error.message);

    throw error;
  }
}

/**
 * Process a widget document upload (widget-centric flow)
 * Creates ContentSource records and uses widget context directly
 */
export async function processWidgetDocument(request: WidgetDocumentProcessingRequest): Promise<void> {
  const { contentSourceId, widgetId, userId, filePath, format, title, originalFilename, fileSize, mimeType } = request;

  logger.info(`Starting widget document processing: ${contentSourceId} (format: ${format})`);
  // This attempt's start (#34 R22): stamped on the row, and the failure write is pinned to it.
  const attemptStartedAt = new Date();

  try {
    // Get the content source record
    const contentSource = await ContentSource.findByPk(contentSourceId);
    if (!contentSource) {
      throw new Error(`ContentSource not found: ${contentSourceId}`);
    }

    // Get the widget for context
    const widget = await Widget.findByPk(widgetId);
    if (!widget) {
      throw new Error(`Widget not found: ${widgetId}`);
    }

    // Update status to processing
    await contentSource.update({
      processingStatus: 'processing',
      processingStage: 'downloading',
      processingProgress: 5,
      processingStartedAt: attemptStartedAt,
      processingLastUpdated: new Date()
    });

    await publishWidgetContentProgress(contentSourceId, widgetId, userId, 'downloading', 5, 'Downloading file from storage');

    // 1. Download file from GCS
    const { bucket: bucketName, path: objectPath } = parseGcsPath(filePath);
    const bucket = storage.bucket(bucketName);
    const file = bucket.file(objectPath);

    const [exists] = await file.exists();
    if (!exists) {
      throw new Error(`File not found in storage: ${filePath}`);
    }

    const [buffer] = await file.download();
    logger.info(`Downloaded file: ${buffer.length} bytes`);

    await contentSource.update({
      processingStage: 'extracting',
      processingProgress: 15,
      processingLastUpdated: new Date()
    });
    await publishWidgetContentProgress(contentSourceId, widgetId, userId, 'extracting', 15, 'Extracting text from document');

    // 2. Extract text based on file type
    const fileType = getFileType(format);
    if (!fileType) {
      throw new Error(`Unsupported file format: ${format}`);
    }

    let text: string;
    let pageCount: number | undefined;

    switch (fileType) {
      case 'pdf': {
        const result = await extractPdfText(buffer);
        if (!result.success) {
          throw new Error(result.error?.message || 'PDF extraction failed');
        }
        text = result.text!;
        pageCount = result.pageCount;
        break;
      }
      case 'docx': {
        const result = await extractDocxText(buffer);
        if (!result.success) {
          throw new Error(result.error?.message || 'DOCX extraction failed');
        }
        text = result.text!;
        break;
      }
      case 'txt': {
        const result = await extractTextFile(buffer);
        if (!result.success) {
          throw new Error(result.error?.message || 'Text extraction failed');
        }
        text = result.text!;
        break;
      }
    }

    logger.info(`Extracted ${text.length} characters from ${fileType} (pages: ${pageCount || 'N/A'})`);

    await contentSource.update({
      processingStage: 'chunking',
      processingProgress: 35,
      processingLastUpdated: new Date()
    });
    await publishWidgetContentProgress(contentSourceId, widgetId, userId, 'chunking', 35, 'Analyzing content and creating segments');

    // 3. Chunk the text
    const chunks = chunkText(text);
    const stats = getChunkStats(chunks);

    logger.info(`Created ${stats.totalChunks} chunks (avg ${stats.avgChunkLength} chars, ~${stats.avgEstimatedTokens} tokens)`);

    if (chunks.length === 0) {
      throw new Error('No content could be extracted from the document');
    }

    await contentSource.update({
      processingStage: 'preparing',
      processingProgress: 55,
      processingLastUpdated: new Date()
    });
    await publishWidgetContentProgress(contentSourceId, widgetId, userId, 'preparing', 55, `Prepared ${chunks.length} segments for import`);

    // 4. Prepare segments for TranscriptMemoryService format
    const segments: DocumentSegment[] = chunks.map((chunk, index) => ({
      text: chunk.text,
      start_time: index,
      end_time: index + 1
    }));

    // 5. Update metadata in ContentSource
    const uploadMetadata: UploadMetadata = {
      originalFilename,
      fileSize,
      mimeType,
      format: fileType,
      gcsPath: filePath,
      pageCount
    };

    await contentSource.update({
      processingStage: 'importing',
      processingProgress: 75,
      processingLastUpdated: new Date(),
      metadata: uploadMetadata
    });
    await publishWidgetContentProgress(contentSourceId, widgetId, userId, 'importing', 75, 'Sending to knowledge base for embedding');

    // 6. Publish completion for TranscriptMemoryService to import to chat-copilot
    const completionMetadata = {
      documentType: fileType,
      filename: originalFilename,
      title,
      pageCount,
      chunkCount: chunks.length,
      totalCharacters: text.length,
      estimatedTokens: stats.totalEstimatedTokens
    };

    await publishWidgetContentCompletion(
      contentSourceId,
      widgetId,
      userId,
      'upload',
      segments,
      completionMetadata
    );

    logger.info(`Published widget document completion message for: ${contentSourceId}`);

    // Note: Final status update to 'completed' will be done by TranscriptMemoryService
    // after successfully importing to chat-copilot

  } catch (error: any) {
    logger.error(`Widget document processing failed for ${contentSourceId}:`, error);

    // Update ContentSource status to failed
    try {
      await ContentSource.update(
        {
          processingStatus: 'failed',
          processingError: error.message,
          processingStage: 'failed',
          processingLastUpdated: new Date()
        },
        { where: attemptWhere(contentSourceId, attemptStartedAt, IN_FLIGHT_STATUSES) }
      );
    } catch (updateError: any) {
      logger.error(`Failed to update content source status: ${updateError.message}`);
    }

    // Publish failure message
    await publishWidgetContentCompletion(
      contentSourceId,
      widgetId,
      userId,
      'upload',
      [],
      { title, filename: originalFilename },
      'failed',
      error.message
    );

    throw error;
  }
}
