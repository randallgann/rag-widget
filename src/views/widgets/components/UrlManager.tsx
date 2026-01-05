import React, { useState, useEffect, useCallback } from 'react';
import { Heading } from '../../../components/heading';
import { Text } from '../../../components/text';
import { AddUrlForm } from './AddUrlForm';
import { UrlList } from './UrlList';
import { GlobeAltIcon } from '@heroicons/react/16/solid';

interface UrlSource {
  id: string;
  url: string;
  title?: string;
  processingStatus: 'pending' | 'processing' | 'completed' | 'failed';
  processingProgress?: number;
  processingStage?: string;
  processingError?: string;
  pageCount?: number;
  chunkCount?: number;
  lastCrawledAt?: string;
  createdAt: string;
}

interface UrlStats {
  total: number;
  pending: number;
  processing: number;
  completed: number;
  failed: number;
}

interface UrlManagerProps {
  widgetId: string;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
}

/**
 * Main component for managing URLs in a widget
 */
export const UrlManager: React.FC<UrlManagerProps> = ({
  widgetId,
  authenticatedFetch
}) => {
  const [urls, setUrls] = useState<UrlSource[]>([]);
  const [stats, setStats] = useState<UrlStats | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Fetch URLs for the widget
  const fetchUrls = useCallback(async () => {
    try {
      const response = await authenticatedFetch(`/api/widgets/${widgetId}/urls`);
      if (!response.ok) {
        throw new Error('Failed to fetch URLs');
      }
      const data = await response.json();
      setUrls(data.data || []);
    } catch (err: any) {
      console.error('Error fetching URLs:', err);
      setError(err.message);
    }
  }, [widgetId, authenticatedFetch]);

  // Fetch stats
  const fetchStats = useCallback(async () => {
    try {
      const response = await authenticatedFetch(`/api/widgets/${widgetId}/urls/stats`);
      if (!response.ok) {
        throw new Error('Failed to fetch stats');
      }
      const data = await response.json();
      setStats(data.data || null);
    } catch (err: any) {
      console.error('Error fetching stats:', err);
    }
  }, [widgetId, authenticatedFetch]);

  // Initial load
  useEffect(() => {
    const loadData = async () => {
      setIsLoading(true);
      await Promise.all([fetchUrls(), fetchStats()]);
      setIsLoading(false);
    };
    loadData();
  }, [fetchUrls, fetchStats]);

  // Polling for processing updates
  useEffect(() => {
    // Only poll if there are URLs currently processing
    const hasProcessingUrls = urls.some(
      url => url.processingStatus === 'pending' || url.processingStatus === 'processing'
    );

    if (!hasProcessingUrls) return;

    const pollInterval = setInterval(() => {
      fetchUrls();
      fetchStats();
    }, 5000); // Poll every 5 seconds

    return () => clearInterval(pollInterval);
  }, [urls, fetchUrls, fetchStats]);

  // Add single URL
  const handleAddUrl = async (url: string, crawlDepth: number) => {
    setIsSubmitting(true);
    setError(null);
    try {
      const response = await authenticatedFetch(`/api/widgets/${widgetId}/urls`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, crawlDepth })
      });

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.message || 'Failed to add URL');
      }

      await fetchUrls();
      await fetchStats();
    } catch (err: any) {
      setError(err.message);
      throw err;
    } finally {
      setIsSubmitting(false);
    }
  };

  // Add multiple URLs
  const handleAddBulkUrls = async (urlList: string[], crawlDepth: number) => {
    setIsSubmitting(true);
    setError(null);
    try {
      const response = await authenticatedFetch(`/api/widgets/${widgetId}/urls/bulk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls: urlList, crawlDepth })
      });

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.message || 'Failed to add URLs');
      }

      await fetchUrls();
      await fetchStats();
    } catch (err: any) {
      setError(err.message);
      throw err;
    } finally {
      setIsSubmitting(false);
    }
  };

  // Delete URL
  const handleDelete = async (urlId: string) => {
    if (!confirm('Are you sure you want to delete this URL? The content will be removed from the knowledge base.')) {
      return;
    }

    try {
      const response = await authenticatedFetch(`/api/widgets/${widgetId}/urls/${urlId}`, {
        method: 'DELETE'
      });

      if (!response.ok) {
        throw new Error('Failed to delete URL');
      }

      await fetchUrls();
      await fetchStats();
    } catch (err: any) {
      setError(err.message);
    }
  };

  // Recrawl URL
  const handleRecrawl = async (urlId: string) => {
    try {
      const response = await authenticatedFetch(`/api/widgets/${widgetId}/urls/${urlId}/recrawl`, {
        method: 'POST'
      });

      if (!response.ok) {
        throw new Error('Failed to start recrawl');
      }

      await fetchUrls();
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <GlobeAltIcon className="h-6 w-6 text-blue-600" />
        <div>
          <Heading level={3}>URL Content</Heading>
          <Text className="text-gray-500 text-sm">
            Add web pages to include their content in your widget's knowledge base.
          </Text>
        </div>
      </div>

      {/* Stats */}
      {stats && stats.total > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
          <div className="bg-gray-50 rounded-lg p-3 text-center">
            <div className="text-2xl font-bold text-gray-900">{stats.total}</div>
            <div className="text-xs text-gray-500">Total URLs</div>
          </div>
          <div className="bg-yellow-50 rounded-lg p-3 text-center">
            <div className="text-2xl font-bold text-yellow-600">{stats.pending}</div>
            <div className="text-xs text-gray-500">Pending</div>
          </div>
          <div className="bg-blue-50 rounded-lg p-3 text-center">
            <div className="text-2xl font-bold text-blue-600">{stats.processing}</div>
            <div className="text-xs text-gray-500">Processing</div>
          </div>
          <div className="bg-green-50 rounded-lg p-3 text-center">
            <div className="text-2xl font-bold text-green-600">{stats.completed}</div>
            <div className="text-xs text-gray-500">Completed</div>
          </div>
          <div className="bg-red-50 rounded-lg p-3 text-center">
            <div className="text-2xl font-bold text-red-600">{stats.failed}</div>
            <div className="text-xs text-gray-500">Failed</div>
          </div>
        </div>
      )}

      {/* Error display */}
      {error && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-lg">
          <Text className="text-red-700">{error}</Text>
        </div>
      )}

      {/* Add URL Form */}
      <AddUrlForm
        onAddUrl={handleAddUrl}
        onAddBulkUrls={handleAddBulkUrls}
        isSubmitting={isSubmitting}
      />

      {/* URL List */}
      <UrlList
        urls={urls}
        onDelete={handleDelete}
        onRecrawl={handleRecrawl}
        isLoading={isLoading}
      />
    </div>
  );
};

export default UrlManager;
