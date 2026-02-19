import React from 'react';
import { Text, Strong } from '../../../components/text';
import { Table, TableHead, TableRow, TableHeader, TableBody, TableCell } from '../../../components/table';
import { Badge } from '../../../components/badge';
import {
  TrashIcon,
  ArrowPathIcon,
  GlobeAltIcon,
  DocumentTextIcon,
  VideoCameraIcon,
  ExclamationCircleIcon
} from '@heroicons/react/16/solid';
import {
  ContentSourceType,
  ContentProcessingStatus,
  YouTubeMetadata,
  UploadMetadata,
  UrlMetadata,
  isYouTubeMetadata,
  isUploadMetadata,
  isUrlMetadata,
  ContentMetadata
} from '../../../types/contentSource';

export interface ContentSourceItem {
  id: string;
  sourceType: ContentSourceType;
  title: string;
  description: string | null;
  processingStatus: ContentProcessingStatus;
  processingProgress: number;
  processingStage: string | null;
  processingError: string | null;
  vectorCount: number;
  metadata: ContentMetadata;
  createdAt: string;
}

interface ContentListProps {
  content: ContentSourceItem[];
  onDelete: (contentId: string) => Promise<void>;
  onRetry: (contentId: string) => Promise<void>;
  isLoading: boolean;
  filterType?: ContentSourceType | 'all';
}

/**
 * Get the icon component for a content source type
 */
const getSourceTypeIcon = (sourceType: ContentSourceType) => {
  switch (sourceType) {
    case 'youtube':
      return <VideoCameraIcon className="h-4 w-4 text-red-500" />;
    case 'upload':
      return <DocumentTextIcon className="h-4 w-4 text-blue-500" />;
    case 'url':
      return <GlobeAltIcon className="h-4 w-4 text-green-500" />;
    default:
      return <DocumentTextIcon className="h-4 w-4 text-gray-500" />;
  }
};

/**
 * Get badge color for processing status
 */
const getStatusBadgeColor = (status: ContentProcessingStatus, hasPartialSuccess?: boolean): 'yellow' | 'blue' | 'green' | 'red' | 'orange' => {
  switch (status) {
    case 'pending':
      return 'yellow';
    case 'processing':
      return 'blue';
    case 'completed':
      return hasPartialSuccess ? 'orange' : 'green';
    case 'failed':
      return 'red';
    default:
      return 'yellow';
  }
};

/**
 * Check if URL metadata indicates partial success
 */
const hasPartialSuccess = (metadata: ContentMetadata): boolean => {
  if (isUrlMetadata(metadata)) {
    return (metadata as UrlMetadata).partialSuccess === true;
  }
  return false;
};

/**
 * Get source-specific detail text
 */
const getSourceDetail = (sourceType: ContentSourceType, metadata: ContentMetadata): string => {
  if (sourceType === 'youtube' && isYouTubeMetadata(metadata)) {
    const ytMeta = metadata as YouTubeMetadata;
    return ytMeta.youtubeChannelName || ytMeta.youtubeVideoId || 'YouTube Video';
  }
  if (sourceType === 'upload' && isUploadMetadata(metadata)) {
    const uploadMeta = metadata as UploadMetadata;
    return `${uploadMeta.originalFilename} (${formatFileSize(uploadMeta.fileSize)})`;
  }
  if (sourceType === 'url' && isUrlMetadata(metadata)) {
    const urlMeta = metadata as UrlMetadata;
    return truncateUrl(urlMeta.url, 40);
  }
  return '';
};

/**
 * Format file size in human readable format
 */
const formatFileSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
};

/**
 * Truncate URL for display
 */
const truncateUrl = (url: string, maxLength: number = 50): string => {
  if (url.length <= maxLength) return url;
  return url.substring(0, maxLength) + '...';
};

/**
 * Format date for display
 */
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

/**
 * Table component for displaying unified content sources
 */
export const ContentList: React.FC<ContentListProps> = ({
  content,
  onDelete,
  onRetry,
  isLoading,
  filterType = 'all'
}) => {
  // Filter content by type if specified
  const filteredContent = filterType === 'all'
    ? content
    : content.filter(item => item.sourceType === filterType);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center p-8">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  if (filteredContent.length === 0) {
    return (
      <div className="text-center p-8 bg-gray-50 dark:bg-zinc-800 rounded-lg border-2 border-dashed border-gray-300 dark:border-zinc-600">
        <DocumentTextIcon className="h-12 w-12 text-gray-400 mx-auto mb-4" />
        <Text className="text-gray-500 dark:text-gray-400 font-medium">No content added yet</Text>
        <Text className="text-gray-400 text-sm mt-1">
          Add YouTube videos, documents, or URLs to build your widget's knowledge base.
        </Text>
      </div>
    );
  }

  return (
    <div className="bg-white dark:bg-zinc-900 rounded-lg border border-gray-200 dark:border-zinc-700 overflow-hidden">
      <Table>
        <TableHead>
          <TableRow>
            <TableHeader>Type</TableHeader>
            <TableHeader>Content</TableHeader>
            <TableHeader>Status</TableHeader>
            <TableHeader>Vectors</TableHeader>
            <TableHeader>Added</TableHeader>
            <TableHeader>Actions</TableHeader>
          </TableRow>
        </TableHead>
        <TableBody>
          {filteredContent.map((item) => (
            <TableRow key={item.id}>
              <TableCell>
                <div className="flex items-center gap-2">
                  {getSourceTypeIcon(item.sourceType)}
                  <span className="text-xs text-gray-500 dark:text-gray-400 capitalize">{item.sourceType}</span>
                </div>
              </TableCell>
              <TableCell className="max-w-xs">
                <div>
                  <Strong className="block truncate" title={item.title}>
                    {item.title}
                  </Strong>
                  <span className="text-xs text-gray-500 dark:text-gray-400 truncate block">
                    {getSourceDetail(item.sourceType, item.metadata)}
                  </span>
                </div>
              </TableCell>
              <TableCell>
                <div className="flex flex-col gap-1">
                  <Badge color={getStatusBadgeColor(item.processingStatus, hasPartialSuccess(item.metadata))}>
                    {hasPartialSuccess(item.metadata) && item.processingStatus === 'completed'
                      ? 'partial'
                      : item.processingStatus}
                  </Badge>
                  {item.processingStatus === 'processing' && item.processingStage && (
                    <span className="text-xs text-gray-500 dark:text-gray-400">
                      {item.processingStage} ({item.processingProgress}%)
                    </span>
                  )}
                  {item.processingStatus === 'completed' && hasPartialSuccess(item.metadata) && item.processingError && (
                    <div className="flex items-center gap-1 text-xs text-orange-600" title={item.processingError}>
                      <ExclamationCircleIcon className="h-3 w-3" />
                      <span className="truncate max-w-[150px]">{item.processingError}</span>
                    </div>
                  )}
                  {item.processingStatus === 'failed' && item.processingError && (
                    <div className="flex items-center gap-1 text-xs text-red-600" title={item.processingError}>
                      <ExclamationCircleIcon className="h-3 w-3" />
                      <span className="truncate max-w-[100px]">{item.processingError}</span>
                    </div>
                  )}
                </div>
              </TableCell>
              <TableCell>
                <Text className="text-sm">
                  {item.processingStatus === 'completed' ? item.vectorCount : '-'}
                </Text>
              </TableCell>
              <TableCell>
                <Text className="text-sm text-gray-600 dark:text-zinc-400">
                  {formatDate(item.createdAt)}
                </Text>
              </TableCell>
              <TableCell>
                <div className="flex items-center gap-1">
                  {item.processingStatus === 'failed' && (
                    <button
                      onClick={() => onRetry(item.id)}
                      className="p-1 hover:bg-gray-100 dark:hover:bg-zinc-800 rounded"
                      title="Retry processing"
                    >
                      <ArrowPathIcon className="h-4 w-4 text-blue-500" />
                    </button>
                  )}
                  <button
                    onClick={() => onDelete(item.id)}
                    className="p-1 hover:bg-gray-100 dark:hover:bg-zinc-800 rounded"
                    title="Delete content"
                    disabled={item.processingStatus === 'processing'}
                  >
                    <TrashIcon
                      className={`h-4 w-4 ${
                        item.processingStatus === 'processing'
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

export default ContentList;
