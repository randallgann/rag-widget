/**
 * Firecrawl Client
 * Client for the Firecrawl web crawling API
 */

import { logger } from '../../config/logger';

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

// Firecrawl API configuration
const FIRECRAWL_API_KEY = process.env.FIRECRAWL_API_KEY || '';
const FIRECRAWL_API_URL = process.env.FIRECRAWL_API_URL || 'https://api.firecrawl.dev/v1';

// Crawling defaults
const DEFAULT_TIMEOUT = 30000; // 30 seconds
const MAX_PAGES_PER_CRAWL = parseInt(process.env.URL_CRAWL_MAX_PAGES || '100');

interface FirecrawlScrapeOptions {
  formats?: ('markdown' | 'html' | 'rawHtml' | 'links' | 'screenshot')[];
  onlyMainContent?: boolean;
  includeTags?: string[];
  excludeTags?: string[];
  waitFor?: number;
  timeout?: number;
}

interface FirecrawlCrawlOptions {
  limit?: number;
  maxDepth?: number;
  scrapeOptions?: FirecrawlScrapeOptions;
  includePaths?: string[];
  excludePaths?: string[];
}

interface FirecrawlScrapeResponse {
  success: boolean;
  data?: {
    markdown?: string;
    html?: string;
    rawHtml?: string;
    links?: string[];
    metadata?: {
      title?: string;
      description?: string;
      language?: string;
      author?: string;
      publishedDate?: string;
      [key: string]: unknown;
    };
  };
  error?: string;
}

interface FirecrawlCrawlResponse {
  success: boolean;
  id?: string;
  status?: 'scraping' | 'completed' | 'failed';
  total?: number;
  completed?: number;
  data?: Array<{
    markdown?: string;
    html?: string;
    metadata?: {
      title?: string;
      description?: string;
      sourceURL?: string;
      [key: string]: unknown;
    };
  }>;
  error?: string;
}

class FirecrawlClient {
  private apiKey: string;
  private apiUrl: string;

  constructor() {
    this.apiKey = FIRECRAWL_API_KEY;
    this.apiUrl = FIRECRAWL_API_URL;
  }

  /**
   * Check if the client is configured
   */
  isConfigured(): boolean {
    return !!this.apiKey && this.apiKey.length > 0;
  }

  /**
   * Scrape a single URL
   */
  async scrapeUrl(url: string, options: FirecrawlScrapeOptions = {}): Promise<CrawlResult> {
    if (!this.isConfigured()) {
      throw new Error('Firecrawl API key not configured');
    }

    const requestOptions = {
      url,
      formats: options.formats || ['markdown'],
      onlyMainContent: options.onlyMainContent ?? true,
      waitFor: options.waitFor || 0,
      timeout: options.timeout || DEFAULT_TIMEOUT,
    };

    logger.info(`Scraping URL: ${url}`);

    const response = await fetch(`${this.apiUrl}/scrape`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(requestOptions),
    });

    if (!response.ok) {
      const errorText = await response.text();
      logger.error(`Firecrawl scrape failed: ${response.status} ${errorText}`);
      throw new Error(`Firecrawl scrape failed: ${response.status} ${response.statusText}`);
    }

    const result: FirecrawlScrapeResponse = await response.json();

    if (!result.success || !result.data) {
      throw new Error(result.error || 'Firecrawl scrape returned no data');
    }

    return {
      url,
      title: result.data.metadata?.title || '',
      content: result.data.markdown || '',
      markdown: result.data.markdown || '',
      html: result.data.html,
      metadata: result.data.metadata,
    };
  }

  /**
   * Crawl a site (multiple pages)
   */
  async crawlSite(
    url: string,
    options: FirecrawlCrawlOptions = {}
  ): Promise<CrawlResult[]> {
    if (!this.isConfigured()) {
      throw new Error('Firecrawl API key not configured');
    }

    const limit = Math.min(options.limit || MAX_PAGES_PER_CRAWL, MAX_PAGES_PER_CRAWL);

    const requestOptions = {
      url,
      limit,
      maxDepth: options.maxDepth || 2,
      scrapeOptions: {
        formats: options.scrapeOptions?.formats || ['markdown'],
        onlyMainContent: options.scrapeOptions?.onlyMainContent ?? true,
      },
      includePaths: options.includePaths,
      excludePaths: options.excludePaths,
    };

    logger.info(`Starting site crawl: ${url} (limit: ${limit})`);

    // Start the crawl
    const startResponse = await fetch(`${this.apiUrl}/crawl`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(requestOptions),
    });

    if (!startResponse.ok) {
      const errorText = await startResponse.text();
      logger.error(`Firecrawl crawl start failed: ${startResponse.status} ${errorText}`);
      throw new Error(`Firecrawl crawl failed: ${startResponse.status} ${startResponse.statusText}`);
    }

    const startResult: FirecrawlCrawlResponse = await startResponse.json();

    if (!startResult.success || !startResult.id) {
      throw new Error(startResult.error || 'Failed to start crawl');
    }

    // Poll for completion
    const crawlId = startResult.id;
    const results = await this.pollCrawlStatus(crawlId);

    return results;
  }

  /**
   * Poll for crawl completion
   */
  private async pollCrawlStatus(crawlId: string): Promise<CrawlResult[]> {
    const maxAttempts = 120; // 10 minutes max
    const pollInterval = 5000; // 5 seconds

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const response = await fetch(`${this.apiUrl}/crawl/${crawlId}`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${this.apiKey}`,
        },
      });

      if (!response.ok) {
        throw new Error(`Failed to check crawl status: ${response.status}`);
      }

      const result: FirecrawlCrawlResponse = await response.json();

      if (result.status === 'completed' && result.data) {
        logger.info(`Crawl completed: ${result.data.length} pages`);
        return result.data.map((page) => ({
          url: page.metadata?.sourceURL || '',
          title: page.metadata?.title || '',
          content: page.markdown || '',
          markdown: page.markdown || '',
          html: page.html,
          metadata: page.metadata,
        }));
      }

      if (result.status === 'failed') {
        throw new Error(result.error || 'Crawl failed');
      }

      // Log progress
      if (result.completed !== undefined && result.total !== undefined) {
        logger.info(`Crawl progress: ${result.completed}/${result.total} pages`);
      }

      // Wait before next poll
      await new Promise((resolve) => setTimeout(resolve, pollInterval));
    }

    throw new Error('Crawl timed out');
  }

  /**
   * Test the API connection
   */
  async testConnection(): Promise<boolean> {
    if (!this.isConfigured()) {
      return false;
    }

    try {
      // Simple test scrape
      const response = await fetch(`${this.apiUrl}/scrape`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          url: 'https://example.com',
          formats: ['markdown'],
        }),
      });

      return response.ok;
    } catch (error) {
      logger.error('Firecrawl connection test failed:', error);
      return false;
    }
  }
}

export const firecrawlClient = new FirecrawlClient();
