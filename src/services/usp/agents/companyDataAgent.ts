import { QdrantClient } from '@qdrant/js-client-rest';
import { createLogger } from '../../../utils/logger';
import Widget from '../../../db/models/Widget';
import { kernelService } from '../../kernel/kernelService';

const logger = createLogger('COMPANY_DATA_AGENT');

export interface CompanyDataResult {
  success: boolean;
  content?: string;
  documentCount?: number;
  error?: string;
}

export class CompanyDataAgent {
  private qdrantClient: QdrantClient | null = null;

  /**
   * Lazily initialize the Qdrant client
   */
  private getQdrantClient(): QdrantClient {
    if (!this.qdrantClient) {
      const qdrantUrl = process.env.QDRANT_URL || 'http://qdrant:6333';

      // Parse the URL to extract host and port
      const url = new URL(qdrantUrl);

      this.qdrantClient = new QdrantClient({
        host: url.hostname,
        port: parseInt(url.port || '6333', 10),
      });

      logger.debug(`Qdrant client initialized for ${qdrantUrl}`);
    }
    return this.qdrantClient;
  }

  /**
   * Gather company data from Qdrant for a widget
   */
  async gatherData(widget: Widget): Promise<CompanyDataResult> {
    try {
      // Get the collection name from the widget or generate it
      let collectionName = widget.qdrantCollectionName;

      if (!collectionName) {
        // Try to generate collection name from widget context
        try {
          collectionName = await kernelService.getWidgetCollectionName(widget);
        } catch (error: any) {
          logger.warn(`Could not generate collection name for widget ${widget.id}: ${error.message}`);
          return {
            success: false,
            error: 'No content found in knowledge base. Please add content to your widget first.',
          };
        }
      }

      logger.debug(`Gathering data from collection: ${collectionName}`);

      const client = this.getQdrantClient();

      // Check if collection exists
      try {
        const collectionInfo = await client.getCollection(collectionName);
        logger.debug(`Collection ${collectionName} has ${collectionInfo.points_count} points`);

        if (!collectionInfo.points_count || collectionInfo.points_count === 0) {
          return {
            success: false,
            error: 'Knowledge base is empty. Please add content to your widget first.',
          };
        }
      } catch (error: any) {
        if (error.status === 404 || error.message?.includes('not found')) {
          logger.warn(`Collection ${collectionName} not found for widget ${widget.id}`);
          return {
            success: false,
            error: 'No content found in knowledge base. Please add content to your widget first.',
          };
        }
        throw error;
      }

      // Scroll through collection to get documents
      // Limit to 50 documents to keep context size manageable
      const scrollResult = await client.scroll(collectionName, {
        limit: 50,
        with_payload: true,
        with_vector: false,
      });

      // Extract text from points - handle nested payload structure from chat-copilot
      // The payload field is a JSON string containing { text: "...", ... }
      const documents = scrollResult.points
        .map((p: any) => {
          // First check if payload itself is a string (chat-copilot format)
          if (typeof p.payload?.payload === 'string') {
            try {
              const parsed = JSON.parse(p.payload.payload);
              return parsed.text || parsed.content || '';
            } catch {
              return '';
            }
          }
          // Fallback to direct text/content fields
          return p.payload?.text || p.payload?.content || '';
        })
        .filter((text: string) => text.length > 0);

      if (documents.length === 0) {
        return {
          success: false,
          error: 'Knowledge base contains no readable content. Please add documents or URLs to your widget.',
        };
      }

      // Combine documents, prioritizing variety
      const combinedContent = this.selectRepresentativeContent(documents);

      logger.info(`Gathered ${documents.length} documents from ${collectionName}, combined into ${combinedContent.length} chars`);

      return {
        success: true,
        content: combinedContent,
        documentCount: documents.length,
      };

    } catch (error: any) {
      logger.error('Failed to gather company data:', error);
      return {
        success: false,
        error: `Failed to access knowledge base: ${error.message}`,
      };
    }
  }

  /**
   * Select representative content from documents
   * Takes first chunk of each unique document to get variety
   * Limits total content to ~4000 tokens (~16000 chars)
   */
  private selectRepresentativeContent(documents: string[]): string {
    const maxTotalChars = 16000;
    const maxPerDoc = 2000;

    let totalChars = 0;
    const selected: string[] = [];

    for (const doc of documents) {
      if (totalChars >= maxTotalChars) break;

      const chunk = doc.slice(0, maxPerDoc).trim();
      if (chunk.length > 0) {
        selected.push(chunk);
        totalChars += chunk.length;
      }
    }

    return selected.join('\n\n---\n\n');
  }

  /**
   * Close the Qdrant client connection
   */
  async close(): Promise<void> {
    // The Qdrant client doesn't have an explicit close method
    // but we can clear the reference
    this.qdrantClient = null;
    logger.debug('Qdrant client reference cleared');
  }
}
