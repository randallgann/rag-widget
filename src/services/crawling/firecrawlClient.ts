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
    statusCode?: number;
    [key: string]: unknown;
  };
}

/**
 * Summary of a crawl operation including partial success info
 */
export interface CrawlSummary {
  results: CrawlResult[];
  totalRequested: number;
  totalSucceeded: number;
  totalFailed: number;
  failedUrls: string[];
  partialSuccess: boolean;
  errorMessage?: string;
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
   * Returns CrawlResult[] for backward compatibility
   * Use crawlSiteWithSummary for detailed success/failure information
   */
  async crawlSite(
    url: string,
    options: FirecrawlCrawlOptions = {}
  ): Promise<CrawlResult[]> {
    const summary = await this.crawlSiteWithSummary(url, options);

    // For backward compatibility, throw if no results at all
    if (summary.results.length === 0) {
      throw new Error(summary.errorMessage || 'No content extracted from URL');
    }

    return summary.results;
  }

  /**
   * Crawl a site with detailed summary including partial success info
   */
  async crawlSiteWithSummary(
    url: string,
    options: FirecrawlCrawlOptions = {}
  ): Promise<CrawlSummary> {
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
    const summary = await this.pollCrawlStatusWithSummary(crawlId, limit);

    return summary;
  }

  /**
   * Poll for crawl completion (backward compatible)
   */
  private async pollCrawlStatus(crawlId: string): Promise<CrawlResult[]> {
    const summary = await this.pollCrawlStatusWithSummary(crawlId, 100);
    return summary.results;
  }

  /**
   * Poll for crawl completion with detailed summary
   */
  private async pollCrawlStatusWithSummary(crawlId: string, totalRequested: number): Promise<CrawlSummary> {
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

      // Handle completed status - check if we have any data
      if (result.status === 'completed') {
        return this.buildCrawlSummary(result.data || [], totalRequested, result.total);
      }

      // Handle failed status - but still check if we have partial data
      if (result.status === 'failed') {
        // Even on failure, we might have partial results
        if (result.data && result.data.length > 0) {
          logger.warn(`Crawl failed but has ${result.data.length} partial results. Error: ${result.error}`);
          const summary = this.buildCrawlSummary(result.data, totalRequested, result.total);
          summary.errorMessage = result.error || 'Crawl completed with errors';
          return summary;
        }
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
   * Build a summary from crawl results, filtering successful vs failed
   */
  private buildCrawlSummary(
    data: FirecrawlCrawlResponse['data'],
    totalRequested: number,
    totalFromApi?: number
  ): CrawlSummary {
    const results: CrawlResult[] = [];
    const failedUrls: string[] = [];

    for (const page of data || []) {
      const statusCode = page.metadata?.statusCode as number | undefined;
      const pageUrl = page.metadata?.sourceURL || '';

      // Consider a page successful if it has content and status code is 2xx (or undefined)
      const hasContent = !!(page.markdown || page.html);
      const isSuccessStatus = statusCode === undefined || (statusCode >= 200 && statusCode < 400);

      if (hasContent && isSuccessStatus) {
        results.push({
          url: pageUrl,
          title: page.metadata?.title || '',
          content: page.markdown || '',
          markdown: page.markdown || '',
          html: page.html,
          metadata: page.metadata,
        });
      } else {
        if (pageUrl) {
          failedUrls.push(pageUrl);
        }
        logger.warn(`Crawl page failed or empty: ${pageUrl} (status: ${statusCode})`);
      }
    }

    const totalFromData = data?.length || 0;
    const actualTotal = totalFromApi || totalFromData || totalRequested;
    const totalFailed = failedUrls.length + Math.max(0, actualTotal - totalFromData);

    const summary: CrawlSummary = {
      results,
      totalRequested,
      totalSucceeded: results.length,
      totalFailed,
      failedUrls,
      partialSuccess: results.length > 0 && totalFailed > 0,
    };

    if (summary.partialSuccess) {
      logger.info(`Crawl partial success: ${results.length} succeeded, ${totalFailed} failed`);
    } else {
      logger.info(`Crawl completed: ${results.length} pages`);
    }

    return summary;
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
