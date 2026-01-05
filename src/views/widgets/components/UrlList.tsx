import React from 'react';
import { Text, Strong } from '../../../components/text';
import { Table, TableHead, TableRow, TableHeader, TableBody, TableCell } from '../../../components/table';
import { UrlStatusBadge } from './UrlStatusBadge';
import {
  TrashIcon,
  ArrowPathIcon,
  GlobeAltIcon,
  ExclamationCircleIcon
} from '@heroicons/react/16/solid';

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

interface UrlListProps {
  urls: UrlSource[];
  onDelete: (urlId: string) => Promise<void>;
  onRecrawl: (urlId: string) => Promise<void>;
  isLoading: boolean;
}

/**
 * Table component for displaying URL sources
 */
export const UrlList: React.FC<UrlListProps> = ({
  urls,
  onDelete,
  onRecrawl,
  isLoading
}) => {
  const formatDate = (dateString: string): string => {
    const date = new Date(dateString);
    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  const truncateUrl = (url: string, maxLength: number = 50): string => {
    if (url.length <= maxLength) return url;
    return url.substring(0, maxLength) + '...';
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center p-8">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  if (urls.length === 0) {
    return (
      <div className="text-center p-8">
        <GlobeAltIcon className="h-12 w-12 text-gray-400 mx-auto mb-4" />
        <Text className="text-gray-500">No URLs added yet</Text>
        <Text className="text-gray-400 text-sm mt-1">
          Add URLs above to start crawling web content for your widget.
        </Text>
      </div>
    );
  }

  return (
    <div className="bg-white rounded-lg border border-gray-200 overflow-hidden">
      <Table>
        <TableHead>
          <TableRow>
            <TableHeader>URL</TableHeader>
            <TableHeader>Status</TableHeader>
            <TableHeader>Content</TableHeader>
            <TableHeader>Added</TableHeader>
            <TableHeader>Actions</TableHeader>
          </TableRow>
        </TableHead>
        <TableBody>
          {urls.map((urlSource) => (
            <TableRow key={urlSource.id}>
              <TableCell className="max-w-xs">
                <div>
                  <Strong className="block truncate" title={urlSource.url}>
                    {urlSource.title || truncateUrl(urlSource.url)}
                  </Strong>
                  <a
                    href={urlSource.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs text-blue-600 hover:underline truncate block"
                    title={urlSource.url}
                  >
                    {truncateUrl(urlSource.url, 40)}
                  </a>
                </div>
              </TableCell>
              <TableCell>
                <div className="flex flex-col gap-1">
                  <UrlStatusBadge
                    status={urlSource.processingStatus}
                    progress={urlSource.processingProgress}
                    stage={urlSource.processingStage}
                  />
                  {urlSource.processingStatus === 'failed' && urlSource.processingError && (
                    <div className="flex items-center gap-1 text-xs text-red-600" title={urlSource.processingError}>
                      <ExclamationCircleIcon className="h-3 w-3" />
                      <span className="truncate max-w-[100px]">{urlSource.processingError}</span>
                    </div>
                  )}
                </div>
              </TableCell>
              <TableCell>
                {urlSource.processingStatus === 'completed' ? (
                  <div className="text-sm">
                    <Text>{urlSource.pageCount || 0} pages</Text>
                    <Text className="text-gray-500 text-xs">{urlSource.chunkCount || 0} chunks</Text>
                  </div>
                ) : (
                  <Text className="text-gray-400">-</Text>
                )}
              </TableCell>
              <TableCell>
                <Text className="text-sm text-gray-600">
                  {formatDate(urlSource.createdAt)}
                </Text>
                {urlSource.lastCrawledAt && (
                  <Text className="text-xs text-gray-400">
                    Last crawled: {formatDate(urlSource.lastCrawledAt)}
                  </Text>
                )}
              </TableCell>
              <TableCell>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => onRecrawl(urlSource.id)}
                    className="p-1 hover:bg-gray-100 rounded"
                    title="Recrawl URL"
                    disabled={urlSource.processingStatus === 'processing'}
                  >
                    <ArrowPathIcon
                      className={`h-4 w-4 ${
                        urlSource.processingStatus === 'processing'
                          ? 'text-gray-300 animate-spin'
                          : 'text-blue-500'
                      }`}
                    />
                  </button>
                  <button
                    onClick={() => onDelete(urlSource.id)}
                    className="p-1 hover:bg-gray-100 rounded"
                    title="Delete URL"
                    disabled={urlSource.processingStatus === 'processing'}
                  >
                    <TrashIcon
                      className={`h-4 w-4 ${
                        urlSource.processingStatus === 'processing'
                          ? 'text-gray-300'
                          : 'text-red-500'
                      }`}
                    />
                  </button>
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
};

export default UrlList;
