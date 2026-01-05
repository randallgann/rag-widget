import React, { useState } from 'react';
import { Button } from '../../../components/button';
import { Input } from '../../../components/input';
import { Text } from '../../../components/text';
import { PlusIcon } from '@heroicons/react/16/solid';

interface AddUrlFormProps {
  onAddUrl: (url: string, crawlDepth: number) => Promise<void>;
  onAddBulkUrls: (urls: string[], crawlDepth: number) => Promise<void>;
  isSubmitting: boolean;
}

/**
 * Form component for adding URLs to a widget
 */
export const AddUrlForm: React.FC<AddUrlFormProps> = ({
  onAddUrl,
  onAddBulkUrls,
  isSubmitting
}) => {
  const [url, setUrl] = useState('');
  const [crawlDepth, setCrawlDepth] = useState(1);
  const [bulkMode, setBulkMode] = useState(false);
  const [bulkUrls, setBulkUrls] = useState('');
  const [error, setError] = useState<string | null>(null);

  const validateUrl = (urlString: string): boolean => {
    try {
      const parsed = new URL(urlString);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (bulkMode) {
      // Parse bulk URLs (one per line)
      const urls = bulkUrls
        .split('\n')
        .map(u => u.trim())
        .filter(u => u.length > 0);

      if (urls.length === 0) {
        setError('Please enter at least one URL');
        return;
      }

      // Validate all URLs
      const invalidUrls = urls.filter(u => !validateUrl(u));
      if (invalidUrls.length > 0) {
        setError(`Invalid URLs: ${invalidUrls.slice(0, 3).join(', ')}${invalidUrls.length > 3 ? '...' : ''}`);
        return;
      }

      try {
        await onAddBulkUrls(urls, crawlDepth);
        setBulkUrls('');
      } catch (err: any) {
        setError(err.message);
      }
    } else {
      if (!url.trim()) {
        setError('Please enter a URL');
        return;
      }

      if (!validateUrl(url.trim())) {
        setError('Please enter a valid URL (http:// or https://)');
        return;
      }

      try {
        await onAddUrl(url.trim(), crawlDepth);
        setUrl('');
      } catch (err: any) {
        setError(err.message);
      }
    }
  };

  return (
    <div className="bg-white rounded-lg border border-gray-200 p-4">
      <div className="flex items-center justify-between mb-4">
        <Text className="font-medium">Add URL</Text>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setBulkMode(false)}
            className={`text-sm px-3 py-1 rounded ${!bulkMode ? 'bg-blue-100 text-blue-700' : 'text-gray-600 hover:bg-gray-100'}`}
          >
            Single
          </button>
          <button
            type="button"
            onClick={() => setBulkMode(true)}
            className={`text-sm px-3 py-1 rounded ${bulkMode ? 'bg-blue-100 text-blue-700' : 'text-gray-600 hover:bg-gray-100'}`}
          >
            Bulk
          </button>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        {bulkMode ? (
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              URLs (one per line)
            </label>
            <textarea
              value={bulkUrls}
              onChange={(e) => setBulkUrls(e.target.value)}
              placeholder="https://example.com/page1&#10;https://example.com/page2&#10;https://example.com/page3"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 min-h-[100px]"
              disabled={isSubmitting}
            />
          </div>
        ) : (
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              URL
            </label>
            <Input
              type="url"
              value={url}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => setUrl(e.target.value)}
              placeholder="https://example.com/article"
              disabled={isSubmitting}
            />
          </div>
        )}

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            Crawl Depth
          </label>
          <select
            value={crawlDepth}
            onChange={(e) => setCrawlDepth(parseInt(e.target.value))}
            className="w-full rounded-lg border border-gray-300 px-3 py-2"
            disabled={isSubmitting}
          >
            <option value={1}>Single page only</option>
            <option value={2}>Include linked pages (depth 2)</option>
            <option value={3}>Deep crawl (depth 3)</option>
          </select>
          <Text className="text-xs text-gray-500 mt-1">
            {crawlDepth === 1
              ? 'Only the specified URL will be crawled'
              : crawlDepth === 2
                ? 'The URL and pages linked from it will be crawled'
                : 'The URL and up to 2 levels of linked pages will be crawled'}
          </Text>
        </div>

        {error && (
          <div className="p-3 bg-red-50 border border-red-200 rounded-lg">
            <Text className="text-red-700 text-sm">{error}</Text>
          </div>
        )}

        <div className="flex justify-end">
          <Button type="submit" disabled={isSubmitting}>
            <PlusIcon className="h-4 w-4 mr-1" />
            {isSubmitting ? 'Adding...' : bulkMode ? 'Add URLs' : 'Add URL'}
          </Button>
        </div>
      </form>
    </div>
  );
};

export default AddUrlForm;
