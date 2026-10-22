import React, { useState, useEffect, useCallback } from 'react';
import { createLogger } from '../../../utils/logger';
import { Heading } from '../../../components/heading';
import { Text } from '../../../components/text';
import { Button } from '../../../components/button';
import { Badge } from '../../../components/badge';
import { ContentList, ContentSourceItem } from './ContentList';
import { AddContentModal, AddYouTubeData, AddDocumentData, AddUrlData } from './AddContentModal';
import { PriceConfirmDialog } from '../../../components/price-confirm-dialog';
import { formatBalanceUsd } from '../../../components/token-balance';
import {
  PlusIcon,
  FunnelIcon,
  VideoCameraIcon,
  DocumentTextIcon,
  GlobeAltIcon,
  DocumentDuplicateIcon
} from '@heroicons/react/16/solid';
import { ContentSourceType } from '../../../types/contentSource';

interface ContentManagerProps {
  widgetId: string;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
}

interface ContentStats {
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

const logger = createLogger('CONTENT_MANAGER');

/** POST /api/widgets/:id/content/quote (Issue #34 P3-R13). */
interface ContentQuote {
  quote_id: string | null;
  free: boolean;
  billed_minutes: number;
  price_usd_micros: number;
  balance_usd_micros: number;
  sufficient_funds: boolean;
}

interface PendingContentPrice {
  title: string;
  quote: ContentQuote;
  notice: string | null;
  confirming: boolean;
  run: (quoteId: string) => Promise<Response>;
  resolve: (added: boolean) => void;
}

/** "Transcribe “Title” (12 min) for $0.12." — the price rounded UP to the cent. */
export function contentPriceSummary(title: string, quote: ContentQuote) {
  const price = (Math.ceil(quote.price_usd_micros / 10_000) / 100).toFixed(2);
  return {
    summary: `Transcribe \u201c${title}\u201d (${quote.billed_minutes} min) for $${price}.`,
    balanceUsd: formatBalanceUsd(quote.balance_usd_micros),
    sufficientFunds: quote.sufficient_funds,
  };
}

/**
 * Main component for managing all content sources in a widget
 */
export const ContentManager: React.FC<ContentManagerProps> = ({
  widgetId,
  authenticatedFetch
}) => {
  const [content, setContent] = useState<ContentSourceItem[]>([]);
  const [stats, setStats] = useState<ContentStats | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [filterType, setFilterType] = useState<ContentSourceType | 'all'>('all');

  /**
   * Fetch all content sources for the widget
   */
  const fetchContent = useCallback(async () => {
    try {
      const response = await authenticatedFetch(`/api/widgets/${widgetId}/content`);
      if (!response.ok) {
        throw new Error('Failed to fetch content');
      }
      const data = await response.json();
      const contentSources = data.data?.contentSources || [];
      setContent(contentSources);

      // Calculate stats locally
      const calculatedStats: ContentStats = {
        total: contentSources.length,
        byType: {
          youtube: contentSources.filter((c: ContentSourceItem) => c.sourceType === 'youtube').length,
          upload: contentSources.filter((c: ContentSourceItem) => c.sourceType === 'upload').length,
          url: contentSources.filter((c: ContentSourceItem) => c.sourceType === 'url').length
        },
        byStatus: {
          pending: contentSources.filter((c: ContentSourceItem) => c.processingStatus === 'pending').length,
          processing: contentSources.filter((c: ContentSourceItem) => c.processingStatus === 'processing').length,
          completed: contentSources.filter((c: ContentSourceItem) => c.processingStatus === 'completed').length,
          failed: contentSources.filter((c: ContentSourceItem) => c.processingStatus === 'failed').length
        }
      };
      setStats(calculatedStats);
    } catch (err: any) {
      logger.error('Error fetching content', err);
      setError(err.message);
    }
  }, [widgetId, authenticatedFetch]);

  // Initial load
  useEffect(() => {
    const loadData = async () => {
      setIsLoading(true);
      await fetchContent();
      setIsLoading(false);
    };
    loadData();
  }, [fetchContent]);

  // Polling for processing updates
  useEffect(() => {
    const hasProcessingContent = content.some(
      c => c.processingStatus === 'pending' || c.processingStatus === 'processing'
    );

    if (!hasProcessingContent) return;

    const pollInterval = setInterval(() => {
      fetchContent();
    }, 5000);

    return () => clearInterval(pollInterval);
  }, [content, fetchContent]);

  // Issue #34 P3-R13: transcribing YouTube videos and media is paid. It is priced first (a
  // binding quote), confirmed here, then sent with its quote_id. URLs and documents are free.
  const [pendingPrice, setPendingPrice] = useState<PendingContentPrice | null>(null);

  /** Price `quoteRequest`, confirm it if it costs anything, then run it. False if not confirmed. */
  const priceAndRun = async (
    quoteRequest: Record<string, unknown>,
    title: string,
    run: (quoteId: string | null) => Promise<Response>
  ): Promise<boolean> => {
    const quoteResponse = await authenticatedFetch(`/api/widgets/${widgetId}/content/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(quoteRequest)
    });
    const quoteBody = await quoteResponse.json().catch(() => ({}));
    if (!quoteResponse.ok) {
      throw new Error(quoteBody.message || 'Could not price this');
    }
    const quote = quoteBody.data as ContentQuote;
    if (quote.free) {
      const response = await run(null);
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.message || 'Request failed');
      }
      return true;
    }
    return new Promise<boolean>(resolve => {
      setPendingPrice({
        title, quote, run, resolve, confirming: false,
        notice: quote.quote_id ? null : 'Pricing is unavailable right now. Nothing was charged; try again in a moment.',
      });
    });
  };

  const confirmPendingPrice = async () => {
    const pending = pendingPrice;
    if (!pending?.quote.quote_id) return;
    setPendingPrice({ ...pending, confirming: true });
    try {
      const response = await pending.run(pending.quote.quote_id);
      const body = await response.json().catch(() => ({}));
      if (response.ok) {
        setPendingPrice(null);
        pending.resolve(true);
        return;
      }
      if ((response.status === 409 || response.status === 402) && body.data?.quote) {
        // Nothing was charged: show the fresh price (409) or the short balance (402)
        setPendingPrice({ ...pending, quote: body.data.quote as ContentQuote, notice: body.message ?? null, confirming: false });
        return;
      }
      setPendingPrice({ ...pending, notice: body.message || 'Could not start processing. Nothing was charged.', confirming: false });
    } catch (err) {
      logger.error('Error starting paid content', err);
      setPendingPrice({ ...pending, notice: 'Could not start processing. Nothing was charged.', confirming: false });
    }
  };

  const cancelPendingPrice = () => {
    pendingPrice?.resolve(false);
    setPendingPrice(null);
  };

  /**
   * Add YouTube video (priced from YouTube's own duration, confirmed, then added)
   */
  const handleAddYouTube = async (data: AddYouTubeData) => {
    const added = await priceAndRun(
      { type: 'youtube', youtubeVideoId: data.youtubeVideoId },
      data.title,
      quoteId => authenticatedFetch(`/api/widgets/${widgetId}/content/youtube`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...data, quote_id: quoteId })
      })
    );
    if (!added) {
      throw new Error('Not added: the price was not confirmed. Nothing was charged.');
    }

    await fetchContent();
  };

  /**
   * Add document (upload flow)
   */
  const handleAddDocument = async (data: AddDocumentData) => {
    // First, upload the file to get GCS path
    const formData = new FormData();
    formData.append('file', data.file);

    const uploadResponse = await authenticatedFetch('/api/uploads', {
      method: 'POST',
      body: formData
    });

    if (!uploadResponse.ok) {
      throw new Error('Failed to upload file');
    }

    const uploadResult = await uploadResponse.json();
    const gcsPath = uploadResult.data?.filePath || uploadResult.data?.gcsPath || uploadResult.data?.path;

    if (!gcsPath) {
      throw new Error('Upload succeeded but no GCS path returned');
    }

    // Then create the content source
    const response = await authenticatedFetch(`/api/widgets/${widgetId}/content/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: data.title,
        description: data.description,
        originalFilename: data.file.name,
        fileSize: data.file.size,
        mimeType: data.file.type,
        format: data.file.name.split('.').pop()?.toLowerCase() || 'unknown',
        gcsPath
      })
    });

    if (!response.ok) {
      const result = await response.json();
      throw new Error(result.message || 'Failed to create content source');
    }

    await fetchContent();
  };

  /**
   * Add URL for crawling
   */
  const handleAddUrl = async (data: AddUrlData) => {
    const response = await authenticatedFetch(`/api/widgets/${widgetId}/content/url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });

    if (!response.ok) {
      const result = await response.json();
      throw new Error(result.message || 'Failed to add URL');
    }

    await fetchContent();
  };

  /**
   * Delete content source
   */
  const handleDelete = async (contentId: string) => {
    if (!confirm('Are you sure you want to delete this content? The vectors will be removed from the knowledge base.')) {
      return;
    }

    try {
      const response = await authenticatedFetch(`/api/widgets/${widgetId}/content/${contentId}`, {
        method: 'DELETE'
      });

      if (!response.ok) {
        throw new Error('Failed to delete content');
      }

      await fetchContent();
    } catch (err: any) {
      setError(err.message);
    }
  };

  /**
   * Retry failed content processing
   */
  const handleRetry = async (contentId: string) => {
    try {
      // A YouTube or media retry is a new, paid attempt; a URL or document retry is free.
      const title = content.find(c => c.id === contentId)?.title ?? 'this content';
      const retried = await priceAndRun(
        { contentId },
        title,
        quoteId => authenticatedFetch(`/api/widgets/${widgetId}/content/${contentId}/retry`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(quoteId ? { quote_id: quoteId } : {})
        })
      );
      if (!retried) return;

      await fetchContent();
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <DocumentDuplicateIcon className="h-6 w-6 text-blue-600" />
          <div>
            <Heading level={3}>Content Sources</Heading>
            <Text className="text-gray-500 dark:text-gray-400 text-sm">
              Manage the knowledge base content for your widget.
            </Text>
          </div>
        </div>
        <Button onClick={() => setShowAddModal(true)}>
          <PlusIcon className="h-4 w-4 mr-1" />
          Add Content
        </Button>
      </div>

      {/* Stats */}
      {stats && stats.total > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <div className="bg-gray-50 dark:bg-zinc-800 rounded-lg p-4 text-center">
            <div className="text-2xl font-bold text-gray-900 dark:text-white">{stats.total}</div>
            <div className="text-xs text-gray-500 dark:text-gray-400">Total Sources</div>
          </div>
          <div className="bg-red-50 dark:bg-red-900/20 rounded-lg p-4 text-center cursor-pointer hover:bg-red-100 dark:hover:bg-red-900/30" onClick={() => setFilterType(filterType === 'youtube' ? 'all' : 'youtube')}>
            <div className="text-2xl font-bold text-red-600">{stats.byType.youtube}</div>
            <div className="text-xs text-gray-500 dark:text-gray-400 flex items-center justify-center gap-1">
              <VideoCameraIcon className="h-3 w-3" />
              YouTube
            </div>
          </div>
          <div className="bg-blue-50 dark:bg-blue-900/20 rounded-lg p-4 text-center cursor-pointer hover:bg-blue-100 dark:hover:bg-blue-900/30" onClick={() => setFilterType(filterType === 'upload' ? 'all' : 'upload')}>
            <div className="text-2xl font-bold text-blue-600">{stats.byType.upload}</div>
            <div className="text-xs text-gray-500 dark:text-gray-400 flex items-center justify-center gap-1">
              <DocumentTextIcon className="h-3 w-3" />
              Documents
            </div>
          </div>
          <div className="bg-green-50 dark:bg-green-900/20 rounded-lg p-4 text-center cursor-pointer hover:bg-green-100 dark:hover:bg-green-900/30" onClick={() => setFilterType(filterType === 'url' ? 'all' : 'url')}>
            <div className="text-2xl font-bold text-green-600">{stats.byType.url}</div>
            <div className="text-xs text-gray-500 dark:text-gray-400 flex items-center justify-center gap-1">
              <GlobeAltIcon className="h-3 w-3" />
              URLs
            </div>
          </div>
        </div>
      )}

      {/* Processing status alert */}
      {stats && (stats.byStatus.pending > 0 || stats.byStatus.processing > 0) && (
        <div className="p-3 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg flex items-center gap-3">
          <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-600"></div>
          <Text className="text-blue-700 dark:text-blue-400 text-sm">
            {stats.byStatus.processing} processing, {stats.byStatus.pending} pending
          </Text>
        </div>
      )}

      {/* Filter indicator */}
      {filterType !== 'all' && (
        <div className="flex items-center gap-2">
          <FunnelIcon className="h-4 w-4 text-gray-400" />
          <Text className="text-sm text-gray-600 dark:text-zinc-400">
            Filtering by: <Badge color="blue">{filterType}</Badge>
          </Text>
          <button
            onClick={() => setFilterType('all')}
            className="text-sm text-blue-600 hover:underline"
          >
            Clear filter
          </button>
        </div>
      )}

      {/* Error display */}
      {error && (
        <div className="p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
          <Text className="text-red-700 dark:text-red-400">{error}</Text>
        </div>
      )}

      {/* Content List */}
      <ContentList
        content={content}
        onDelete={handleDelete}
        onRetry={handleRetry}
        isLoading={isLoading}
        filterType={filterType}
      />

      {/* Add Content Modal */}
      <AddContentModal
        isOpen={showAddModal}
        onClose={() => setShowAddModal(false)}
        widgetId={widgetId}
        onAddYouTube={handleAddYouTube}
        onAddDocument={handleAddDocument}
        onAddUrl={handleAddUrl}
      />

      <PriceConfirmDialog
        open={pendingPrice !== null}
        title="Transcribe this content"
        quote={pendingPrice?.quote.quote_id ? contentPriceSummary(pendingPrice.title, pendingPrice.quote) : null}
        notice={pendingPrice?.notice ?? null}
        confirmLabel="Transcribe"
        confirming={pendingPrice?.confirming ?? false}
        onConfirm={confirmPendingPrice}
        onClose={cancelPendingPrice}
      />
    </div>
  );
};

export default ContentManager;
