import React, { useState, useCallback, useEffect } from 'react';
import { Button } from './button';
import { Text } from './text';
import { Heading } from './heading';
import { Input } from './input';
import { Badge } from './badge';
import { FolderTree } from './folder-tree';
import {
  MagnifyingGlassIcon,
  VideoCameraIcon,
  CloudArrowUpIcon,
  DocumentIcon,
  CalendarIcon,
  ClockIcon,
  ShareIcon,
  TrashIcon,
  EyeIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  Bars3Icon,
  Squares2X2Icon
} from '@heroicons/react/24/outline';
import { Upload, Folder } from '../contexts/UploadContext';
import clsx from 'clsx';

interface Video {
  id: string;
  title: string;
  description?: string;
  url: string;
  duration?: string;
  thumbnailUrl?: string;
  createdAt: Date;
  updatedAt: Date;
  status: 'active' | 'inactive' | 'processing' | 'failed';
  processingProgress?: number;
}

interface ContentItem {
  id: string;
  title: string;
  description?: string;
  type: 'youtube' | 'upload';
  status: 'active' | 'inactive' | 'processing' | 'failed' | 'pending';
  createdAt: Date;
  updatedAt: Date;
  // YouTube specific
  url?: string;
  thumbnailUrl?: string;
  // Upload specific
  filename?: string;
  fileSize?: number;
  mimeType?: string;
  // Common
  duration?: string;
  transcriptPath?: string;
  folderId?: string;
  tags?: string[];
  processingProgress?: number;
}

interface ContentLibraryProps {
  uploads?: Upload[];
  videos?: Video[];
  folders?: Folder[];
  loading?: boolean;
  onCreateFolder?: (name: string, parentId?: string) => Promise<Folder>;
  onDeleteFolder?: (folderId: string) => Promise<void>;
  onDeleteContent?: (id: string, type: 'youtube' | 'upload') => Promise<void>;
  onViewTranscript?: (id: string, type: 'youtube' | 'upload') => void;
  onShareContent?: (id: string, type: 'youtube' | 'upload') => void;
  className?: string;
}

type ViewMode = 'grid' | 'list';
type ContentType = 'all' | 'youtube' | 'upload';
type SortBy = 'date' | 'title' | 'status' | 'duration';
type SortOrder = 'asc' | 'desc';

export const ContentLibrary: React.FC<ContentLibraryProps> = ({
  uploads = [],
  videos = [],
  folders = [],
  loading = false,
  onCreateFolder,
  onDeleteFolder,
  onDeleteContent,
  onViewTranscript,
  onShareContent,
  className
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedFolder, setSelectedFolder] = useState<string | undefined>(undefined);
  const [contentType, setContentType] = useState<ContentType>('all');
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [sortBy, setSortBy] = useState<SortBy>('date');
  const [sortOrder, setSortOrder] = useState<SortOrder>('desc');
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 12;

  // Convert data to unified content items
  const contentItems: ContentItem[] = [
    ...uploads.map(upload => ({
      id: upload.id,
      title: upload.title,
      description: upload.description,
      type: 'upload' as const,
      status: upload.status as 'active' | 'inactive' | 'processing' | 'failed' | 'pending',
      createdAt: upload.createdAt,
      updatedAt: upload.updatedAt,
      filename: upload.originalFilename,
      fileSize: upload.fileSize,
      mimeType: upload.mimeType,
      duration: upload.durationSeconds ? formatDuration(upload.durationSeconds) : undefined,
      transcriptPath: upload.transcriptPath,
      folderId: upload.folderId,
      tags: upload.tags,
      processingProgress: upload.processingProgress
    })),
    ...videos.map(video => ({
      id: video.id,
      title: video.title,
      description: video.description,
      type: 'youtube' as const,
      status: video.status as 'active' | 'inactive' | 'processing' | 'failed' | 'pending',
      createdAt: video.createdAt,
      updatedAt: video.updatedAt,
      url: video.url,
      thumbnailUrl: video.thumbnailUrl,
      duration: video.duration,
      processingProgress: video.processingProgress
    }))
  ];

  // Format duration from seconds
  function formatDuration(seconds: number): string {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    
    if (hours > 0) {
      return `${hours}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }
    return `${minutes}:${secs.toString().padStart(2, '0')}`;
  }

  // Format file size
  const formatFileSize = useCallback((bytes: number): string => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  }, []);

  // Filter and search content
  const filteredContent = contentItems.filter(item => {
    // Filter by search query
    if (searchQuery && !item.title.toLowerCase().includes(searchQuery.toLowerCase()) &&
        !item.description?.toLowerCase().includes(searchQuery.toLowerCase())) {
      return false;
    }
    
    // Filter by content type
    if (contentType !== 'all' && item.type !== contentType) {
      return false;
    }
    
    // Filter by folder
    if (selectedFolder && item.folderId !== selectedFolder) {
      return false;
    } else if (selectedFolder === undefined && item.folderId) {
      return false; // Show only items without folder when no folder selected
    }
    
    return true;
  });

  // Sort content
  const sortedContent = [...filteredContent].sort((a, b) => {
    const order = sortOrder === 'asc' ? 1 : -1;
    
    switch (sortBy) {
      case 'title':
        return a.title.localeCompare(b.title) * order;
      case 'status':
        return a.status.localeCompare(b.status) * order;
      case 'duration': {
        const aDuration = a.duration ? parseDuration(a.duration) : 0;
        const bDuration = b.duration ? parseDuration(b.duration) : 0;
        return (aDuration - bDuration) * order;
      }
      case 'date':
      default:
        return (new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()) * order;
    }
  });

  // Parse duration string to seconds
  function parseDuration(duration: string): number {
    const parts = duration.split(':').map(Number);
    if (parts.length === 3) {
      return parts[0] * 3600 + parts[1] * 60 + parts[2];
    } else if (parts.length === 2) {
      return parts[0] * 60 + parts[1];
    }
    return 0;
  }

  // Pagination
  const totalPages = Math.ceil(sortedContent.length / itemsPerPage);
  const startIndex = (currentPage - 1) * itemsPerPage;
  const paginatedContent = sortedContent.slice(startIndex, startIndex + itemsPerPage);

  // Get status color
  const getStatusColor = (status: string): 'green' | 'blue' | 'red' | 'zinc' => {
    switch (status) {
      case 'active':
        return 'green';
      case 'processing':
        return 'blue';
      case 'failed':
        return 'red';
      case 'inactive':
      case 'pending':
      default:
        return 'zinc';
    }
  };

  // Get content type icon
  const getContentTypeIcon = (type: 'youtube' | 'upload', className?: string) => {
    if (type === 'youtube') {
      return <VideoCameraIcon className={clsx('w-4 h-4 text-red-500', className)} />;
    }
    return <CloudArrowUpIcon className={clsx('w-4 h-4 text-blue-500', className)} />;
  };

  // Reset page when filters change
  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, contentType, selectedFolder, sortBy, sortOrder]);

  return (
    <div className={clsx('space-y-6', className)}>
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <Heading level={2}>Content Library</Heading>
          <Text color="subtle" className="mt-1">
            Browse and manage all your transcribed content in one place
          </Text>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-5 gap-6">
        {/* Sidebar */}
        <div className="xl:col-span-1">
          <div className="space-y-4">
            {/* Folder Tree */}
            {onCreateFolder && (
              <div className="bg-white dark:bg-zinc-800 border border-gray-200 dark:border-zinc-700 rounded-lg shadow-sm">
                <FolderTree
                  folders={folders}
                  selectedFolderId={selectedFolder}
                  onSelectFolder={setSelectedFolder}
                  onCreateFolder={onCreateFolder}
                  onDeleteFolder={onDeleteFolder}
                  className="p-2"
                />
              </div>
            )}

            {/* Content Type Filter */}
            <div className="bg-white dark:bg-zinc-800 border border-gray-200 dark:border-zinc-700 rounded-lg shadow-sm p-4">
              <Text className="font-medium mb-3">Content Type</Text>
              <div className="space-y-2">
                <button
                  onClick={() => setContentType('all')}
                  className={clsx(
                    'w-full flex items-center justify-between px-3 py-2 rounded-md text-sm transition-colors',
                    contentType === 'all'
                      ? 'bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300'
                      : 'hover:bg-gray-50 dark:hover:bg-zinc-700'
                  )}
                >
                  <div className="flex items-center space-x-2">
                    <DocumentIcon className="w-4 h-4" />
                    <span>All Content</span>
                  </div>
                  <Badge color="zinc">{contentItems.length}</Badge>
                </button>
                
                <button
                  onClick={() => setContentType('youtube')}
                  className={clsx(
                    'w-full flex items-center justify-between px-3 py-2 rounded-md text-sm transition-colors',
                    contentType === 'youtube'
                      ? 'bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300'
                      : 'hover:bg-gray-50 dark:hover:bg-zinc-700'
                  )}
                >
                  <div className="flex items-center space-x-2">
                    <VideoCameraIcon className="w-4 h-4 text-red-500" />
                    <span>YouTube</span>
                  </div>
                  <Badge color="zinc">{videos.length}</Badge>
                </button>
                
                <button
                  onClick={() => setContentType('upload')}
                  className={clsx(
                    'w-full flex items-center justify-between px-3 py-2 rounded-md text-sm transition-colors',
                    contentType === 'upload'
                      ? 'bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300'
                      : 'hover:bg-gray-50 dark:hover:bg-zinc-700'
                  )}
                >
                  <div className="flex items-center space-x-2">
                    <CloudArrowUpIcon className="w-4 h-4 text-blue-500" />
                    <span>Uploads</span>
                  </div>
                  <Badge color="zinc">{uploads.length}</Badge>
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Main Content */}
        <div className="xl:col-span-4">
          {/* Search and Controls */}
          <div className="bg-white dark:bg-zinc-800 border border-gray-200 dark:border-zinc-700 rounded-lg shadow-sm p-4 mb-6">
            <div className="flex flex-col sm:flex-row gap-4">
              {/* Search */}
              <div className="flex-1">
                <div className="relative">
                  <MagnifyingGlassIcon className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-gray-400" />
                  <Input
                    value={searchQuery}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setSearchQuery(e.target.value)}
                    placeholder="Search content..."
                    className="pl-9"
                  />
                </div>
              </div>

              {/* Sort Controls */}
              <div className="flex items-center space-x-2">
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortBy)}
                  className="px-3 py-2 border border-gray-300 dark:border-zinc-600 rounded-lg text-sm bg-white dark:bg-zinc-800"
                >
                  <option value="date">Sort by Date</option>
                  <option value="title">Sort by Title</option>
                  <option value="status">Sort by Status</option>
                  <option value="duration">Sort by Duration</option>
                </select>

                <button
                  onClick={() => setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc')}
                  className="px-3 py-2 border border-gray-300 dark:border-zinc-600 rounded-lg text-sm hover:bg-gray-50 dark:hover:bg-zinc-700"
                >
                  {sortOrder === 'asc' ? '↑' : '↓'}
                </button>

                {/* View Mode Toggle */}
                <div className="flex border border-gray-300 dark:border-zinc-600 rounded-lg overflow-hidden">
                  <button
                    onClick={() => setViewMode('grid')}
                    className={clsx(
                      'px-3 py-2 text-sm',
                      viewMode === 'grid'
                        ? 'bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300'
                        : 'hover:bg-gray-50 dark:hover:bg-zinc-700'
                    )}
                  >
                    <Squares2X2Icon className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => setViewMode('list')}
                    className={clsx(
                      'px-3 py-2 text-sm border-l border-gray-300 dark:border-zinc-600',
                      viewMode === 'list'
                        ? 'bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300'
                        : 'hover:bg-gray-50 dark:hover:bg-zinc-700'
                    )}
                  >
                    <Bars3Icon className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Content Display */}
          {loading ? (
            <div className="flex items-center justify-center py-12">
              <Text>Loading content...</Text>
            </div>
          ) : paginatedContent.length === 0 ? (
            <div className="text-center py-12">
              <DocumentIcon className="w-12 h-12 text-gray-400 mx-auto mb-4" />
              <Heading level={3} className="mb-2">No content found</Heading>
              <Text color="subtle">
                {searchQuery || contentType !== 'all' || selectedFolder
                  ? 'Try adjusting your search or filters'
                  : 'Upload files or add YouTube channels to get started'}
              </Text>
            </div>
          ) : (
            <>
              {/* Content Grid/List */}
              <div className={clsx(
                viewMode === 'grid' 
                  ? 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4'
                  : 'space-y-4'
              )}>
                {paginatedContent.map((item) => (
                  <ContentCard
                    key={`${item.type}-${item.id}`}
                    item={item}
                    viewMode={viewMode}
                    // Issue #43: YouTube videos are managed from Channels; there is no delete-video route.
                    onDelete={item.type === 'upload' ? onDeleteContent : undefined}
                    onViewTranscript={onViewTranscript}
                    onShare={onShareContent}
                    formatFileSize={formatFileSize}
                    getStatusColor={getStatusColor}
                    getContentTypeIcon={getContentTypeIcon}
                  />
                ))}
              </div>

              {/* Pagination */}
              {totalPages > 1 && (
                <div className="flex items-center justify-center space-x-4 mt-8">
                  <Button
                    plain
                    disabled={currentPage === 1}
                    onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
                  >
                    <ChevronLeftIcon className="w-4 h-4" />
                    Previous
                  </Button>
                  
                  <div className="flex items-center space-x-2">
                    {Array.from({ length: Math.min(totalPages, 5) }, (_, i) => {
                      const page = i + 1;
                      return (
                        <button
                          key={page}
                          onClick={() => setCurrentPage(page)}
                          className={clsx(
                            'px-3 py-1 rounded-md text-sm',
                            currentPage === page
                              ? 'bg-blue-600 text-white'
                              : 'hover:bg-gray-100 dark:hover:bg-zinc-700'
                          )}
                        >
                          {page}
                        </button>
                      );
                    })}
                    {totalPages > 5 && <Text className="text-sm">... {totalPages}</Text>}
                  </div>
                  
                  <Button
                    plain
                    disabled={currentPage === totalPages}
                    onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))}
                  >
                    Next
                    <ChevronRightIcon className="w-4 h-4" />
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};

// Content Card Component
interface ContentCardProps {
  item: ContentItem;
  viewMode: ViewMode;
  onDelete?: (id: string, type: 'youtube' | 'upload') => Promise<void>;
  onViewTranscript?: (id: string, type: 'youtube' | 'upload') => void;
  onShare?: (id: string, type: 'youtube' | 'upload') => void;
  formatFileSize: (bytes: number) => string;
  getStatusColor: (status: string) => 'green' | 'blue' | 'red' | 'zinc';
  getContentTypeIcon: (type: 'youtube' | 'upload', className?: string) => React.ReactNode;
}

const ContentCard: React.FC<ContentCardProps> = ({
  item,
  viewMode,
  onDelete,
  onViewTranscript,
  onShare,
  formatFileSize,
  getStatusColor,
  getContentTypeIcon
}) => {
  if (viewMode === 'list') {
    return (
      <div className="bg-white dark:bg-zinc-800 border border-gray-200 dark:border-zinc-700 rounded-lg p-4 hover:shadow-md transition-shadow">
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-4 flex-1">
            {/* Thumbnail/Icon */}
            <div className="flex-shrink-0 w-16 h-12 bg-gray-100 dark:bg-zinc-700 rounded-lg flex items-center justify-center">
              {item.thumbnailUrl ? (
                <img 
                  src={item.thumbnailUrl} 
                  alt={item.title}
                  className="w-full h-full object-cover rounded-lg"
                />
              ) : (
                getContentTypeIcon(item.type, 'w-6 h-6')
              )}
            </div>

            {/* Content Info */}
            <div className="flex-1 min-w-0">
              <div className="flex items-center space-x-2 mb-1">
                <Text className="font-medium truncate">{item.title}</Text>
                <Badge color={getStatusColor(item.status)}>{item.status}</Badge>
                {getContentTypeIcon(item.type)}
              </div>
              
              <div className="flex items-center space-x-4 text-sm text-gray-500 dark:text-gray-400">
                <div className="flex items-center space-x-1">
                  <CalendarIcon className="w-4 h-4" />
                  <span>{new Date(item.createdAt).toLocaleDateString()}</span>
                </div>
                
                {item.duration && (
                  <div className="flex items-center space-x-1">
                    <ClockIcon className="w-4 h-4" />
                    <span>{item.duration}</span>
                  </div>
                )}
                
                {item.fileSize && (
                  <span>{formatFileSize(item.fileSize)}</span>
                )}
              </div>
            </div>
          </div>

          {/* Actions */}
          <div className="flex items-center space-x-1">
            {item.transcriptPath && onViewTranscript && (
              <Button
                plain
                onClick={() => onViewTranscript(item.id, item.type)}
                className="p-2"
              >
                <EyeIcon className="w-4 h-4" />
              </Button>
            )}
            
            {onShare && (
              <Button
                plain
                onClick={() => onShare(item.id, item.type)}
                className="p-2"
              >
                <ShareIcon className="w-4 h-4" />
              </Button>
            )}
            
            {onDelete && (
              <Button
                plain
                onClick={() => onDelete(item.id, item.type)}
                className="p-2 hover:bg-red-50 dark:hover:bg-red-900/20"
              >
                <TrashIcon className="w-4 h-4 text-red-500" />
              </Button>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Grid view
  return (
    <div className="bg-white dark:bg-zinc-800 border border-gray-200 dark:border-zinc-700 rounded-lg overflow-hidden hover:shadow-md transition-shadow">
      {/* Thumbnail */}
      <div className="aspect-video bg-gray-100 dark:bg-zinc-700 flex items-center justify-center">
        {item.thumbnailUrl ? (
          <img 
            src={item.thumbnailUrl} 
            alt={item.title}
            className="w-full h-full object-cover"
          />
        ) : (
          getContentTypeIcon(item.type, 'w-8 h-8')
        )}
      </div>

      {/* Content */}
      <div className="p-4">
        <div className="flex items-start justify-between mb-2">
          <Text className="font-medium line-clamp-2 flex-1">{item.title}</Text>
          {getContentTypeIcon(item.type)}
        </div>
        
        {item.description && (
          <Text className="text-sm text-gray-600 dark:text-gray-400 line-clamp-2 mb-3">
            {item.description}
          </Text>
        )}

        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <Badge color={getStatusColor(item.status)}>{item.status}</Badge>
            {item.duration && (
              <Text className="text-xs text-gray-500">{item.duration}</Text>
            )}
          </div>

          {/* Actions */}
          <div className="flex items-center space-x-1">
            {item.transcriptPath && onViewTranscript && (
              <Button
                plain
                onClick={() => onViewTranscript(item.id, item.type)}
                className="p-1"
              >
                <EyeIcon className="w-4 h-4" />
              </Button>
            )}
            
            {onShare && (
              <Button
                plain
                onClick={() => onShare(item.id, item.type)}
                className="p-1"
              >
                <ShareIcon className="w-4 h-4" />
              </Button>
            )}
          </div>
        </div>

        <Text className="text-xs text-gray-400 mt-2">
          {new Date(item.createdAt).toLocaleDateString()}
          {item.fileSize && ` • ${formatFileSize(item.fileSize)}`}
        </Text>
      </div>
    </div>
  );
};

export default ContentLibrary;