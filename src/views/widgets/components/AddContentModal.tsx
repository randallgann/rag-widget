import React, { useState } from 'react';
import { Heading } from '../../../components/heading';
import { Text } from '../../../components/text';
import { Button } from '../../../components/button';
import { Input } from '../../../components/input';
import {
  XMarkIcon,
  VideoCameraIcon,
  DocumentTextIcon,
  GlobeAltIcon
} from '@heroicons/react/16/solid';
import { formatUploadLimit, useUploadLimits } from '../../../contexts/UploadContext';

interface AddContentModalProps {
  isOpen: boolean;
  onClose: () => void;
  widgetId: string;
  onAddYouTube: (data: AddYouTubeData) => Promise<void>;
  onAddDocument: (data: AddDocumentData) => Promise<void>;
  onAddUrl: (data: AddUrlData) => Promise<void>;
}

export interface AddYouTubeData {
  youtubeVideoId: string;
  title: string;
  description?: string;
  thumbnailUrl?: string;
  channelTitle?: string;
  duration?: string;
  durationSeconds?: number;
}

export interface AddDocumentData {
  title: string;
  description?: string;
  file: File;
}

export interface AddUrlData {
  url: string;
  title?: string;
  description?: string;
  crawlDepth: number;
}

type TabType = 'youtube' | 'document' | 'url';

/**
 * Modal for adding different types of content to a widget
 */
export const AddContentModal: React.FC<AddContentModalProps> = ({
  isOpen,
  onClose,
  widgetId: _widgetId,
  onAddYouTube,
  onAddDocument,
  onAddUrl
}) => {
  // Issue #38: the document cap the server enforces (GET /api/config).
  const { maxDocumentBytes } = useUploadLimits();
  const [activeTab, setActiveTab] = useState<TabType>('youtube');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // YouTube form state
  const [youtubeUrl, setYoutubeUrl] = useState('');
  const [youtubeTitle, setYoutubeTitle] = useState('');
  const [youtubeDescription, setYoutubeDescription] = useState('');
  const [_youtubeLoading, _setYoutubeLoading] = useState(false);
  const [youtubeVideoId, setYoutubeVideoId] = useState<string | null>(null);
  const [youtubeThumbnail, setYoutubeThumbnail] = useState<string | null>(null);

  // Document form state
  const [documentFile, setDocumentFile] = useState<File | null>(null);
  const [documentTitle, setDocumentTitle] = useState('');
  const [documentDescription, setDocumentDescription] = useState('');

  // URL form state
  const [urlInput, setUrlInput] = useState('');
  const [urlTitle, setUrlTitle] = useState('');
  const [urlDescription, setUrlDescription] = useState('');
  const [urlCrawlDepth, setUrlCrawlDepth] = useState(0);

  if (!isOpen) return null;

  const resetForm = () => {
    setYoutubeUrl('');
    setYoutubeTitle('');
    setYoutubeDescription('');
    setYoutubeVideoId(null);
    setYoutubeThumbnail(null);
    setDocumentFile(null);
    setDocumentTitle('');
    setDocumentDescription('');
    setUrlInput('');
    setUrlTitle('');
    setUrlDescription('');
    setUrlCrawlDepth(0);
    setError(null);
  };

  /**
   * Extract YouTube video ID from URL
   */
  const extractYouTubeVideoId = (url: string): string | null => {
    // Regular expression to match various YouTube URL formats
    const patterns = [
      /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/v\/)([^&\n?#]+)/,
      /^([a-zA-Z0-9_-]{11})$/ // Direct video ID
    ];

    for (const pattern of patterns) {
      const match = url.match(pattern);
      if (match) {
        return match[1];
      }
    }
    return null;
  };

  /**
   * Handle YouTube URL change and auto-fetch video info
   */
  const handleYouTubeUrlChange = async (url: string) => {
    setYoutubeUrl(url);
    setError(null);

    const videoId = extractYouTubeVideoId(url);
    if (videoId) {
      setYoutubeVideoId(videoId);
      setYoutubeThumbnail(`https://img.youtube.com/vi/${videoId}/mqdefault.jpg`);

      // Auto-generate title if not already set
      if (!youtubeTitle) {
        setYoutubeTitle(`Video ${videoId}`);
      }
    } else {
      setYoutubeVideoId(null);
      setYoutubeThumbnail(null);
    }
  };

  /**
   * Handle YouTube form submission
   */
  const handleSubmitYouTube = async () => {
    if (!youtubeVideoId) {
      setError('Please enter a valid YouTube URL or video ID');
      return;
    }
    if (!youtubeTitle.trim()) {
      setError('Please enter a title for the video');
      return;
    }

    setIsSubmitting(true);
    setError(null);

    try {
      await onAddYouTube({
        youtubeVideoId,
        title: youtubeTitle.trim(),
        description: youtubeDescription.trim() || undefined,
        thumbnailUrl: youtubeThumbnail || undefined
      });
      resetForm();
      onClose();
    } catch (err: any) {
      setError(err.message || 'Failed to add YouTube video');
    } finally {
      setIsSubmitting(false);
    }
  };

  /**
   * Handle file selection
   */
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      setDocumentFile(file);
      // Auto-set title from filename if not already set
      if (!documentTitle) {
        const nameWithoutExt = file.name.replace(/\.[^/.]+$/, '');
        setDocumentTitle(nameWithoutExt);
      }
    }
  };

  /**
   * Handle document form submission
   */
  const handleSubmitDocument = async () => {
    if (!documentFile) {
      setError('Please select a file to upload');
      return;
    }
    if (!documentTitle.trim()) {
      setError('Please enter a title for the document');
      return;
    }

    setIsSubmitting(true);
    setError(null);

    try {
      await onAddDocument({
        title: documentTitle.trim(),
        description: documentDescription.trim() || undefined,
        file: documentFile
      });
      resetForm();
      onClose();
    } catch (err: any) {
      setError(err.message || 'Failed to upload document');
    } finally {
      setIsSubmitting(false);
    }
  };

  /**
   * Handle URL form submission
   */
  const handleSubmitUrl = async () => {
    if (!urlInput.trim()) {
      setError('Please enter a URL');
      return;
    }

    // Validate URL format
    try {
      new URL(urlInput);
    } catch {
      setError('Please enter a valid URL');
      return;
    }

    setIsSubmitting(true);
    setError(null);

    try {
      await onAddUrl({
        url: urlInput.trim(),
        title: urlTitle.trim() || undefined,
        description: urlDescription.trim() || undefined,
        crawlDepth: urlCrawlDepth
      });
      resetForm();
      onClose();
    } catch (err: any) {
      setError(err.message || 'Failed to add URL');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Every account gets every tab (Issue #34 R2: no Creator/Studio split).
  const tabs: { id: TabType; label: string; icon: React.ReactNode }[] = [
    { id: 'youtube', label: 'YouTube', icon: <VideoCameraIcon className="h-4 w-4" /> },
    { id: 'document', label: 'Document', icon: <DocumentTextIcon className="h-4 w-4" /> },
    { id: 'url', label: 'URL', icon: <GlobeAltIcon className="h-4 w-4" /> }
  ];

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-white dark:bg-zinc-900 rounded-lg p-6 max-w-lg w-full mx-4 max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between mb-4">
          <Heading level={3}>Add Content</Heading>
          <button onClick={onClose} className="p-1 hover:bg-gray-100 dark:hover:bg-zinc-800 rounded">
            <XMarkIcon className="h-5 w-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="border-b border-gray-200 dark:border-zinc-700 mb-4">
          <nav className="flex gap-4">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                onClick={() => { setActiveTab(tab.id); setError(null); }}
                className={`py-2 px-1 border-b-2 font-medium text-sm flex items-center gap-2 ${
                  activeTab === tab.id
                    ? 'border-blue-600 text-blue-600'
                    : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-zinc-300 hover:border-gray-300'
                }`}
              >
                {tab.icon}
                {tab.label}
              </button>
            ))}
          </nav>
        </div>

        {/* Error display */}
        {error && (
          <div className="mb-4 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
            <Text className="text-red-700 dark:text-red-400 text-sm">{error}</Text>
          </div>
        )}

        {/* YouTube Tab */}
        {activeTab === 'youtube' && (
          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">
                YouTube URL or Video ID
              </label>
              <Input
                value={youtubeUrl}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => handleYouTubeUrlChange(e.target.value)}
                placeholder="https://www.youtube.com/watch?v=... or video ID"
              />
            </div>

            {youtubeThumbnail && (
              <div className="rounded-lg overflow-hidden border border-gray-200 dark:border-zinc-700">
                <img src={youtubeThumbnail} alt="Video thumbnail" className="w-full h-auto" />
              </div>
            )}

            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">
                Title <span className="text-red-500">*</span>
              </label>
              <Input
                value={youtubeTitle}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setYoutubeTitle(e.target.value)}
                placeholder="Video title"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">Description</label>
              <textarea
                value={youtubeDescription}
                onChange={(e) => setYoutubeDescription(e.target.value)}
                placeholder="Optional description"
                className="w-full rounded-lg border border-gray-300 dark:border-zinc-600 dark:bg-zinc-800 dark:text-white px-3 py-2 text-sm"
                rows={3}
              />
            </div>

            <div className="flex justify-end gap-2">
              <Button outline onClick={onClose}>Cancel</Button>
              <Button
                onClick={handleSubmitYouTube}
                disabled={isSubmitting || !youtubeVideoId || !youtubeTitle.trim()}
              >
                {isSubmitting ? 'Adding...' : 'Add YouTube Video'}
              </Button>
            </div>
          </div>
        )}

        {/* Document Tab */}
        {activeTab === 'document' && (
          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">
                File <span className="text-red-500">*</span>
              </label>
              <input
                type="file"
                accept=".pdf,.docx,.txt"
                onChange={handleFileChange}
                className="w-full text-sm text-gray-500 dark:text-gray-400 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-sm file:font-medium file:bg-blue-50 dark:file:bg-blue-900/30 file:text-blue-700 dark:file:text-blue-400 hover:file:bg-blue-100 dark:hover:file:bg-blue-900/50"
              />
              <Text className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                Supported formats: PDF, DOCX, TXT (max {formatUploadLimit(maxDocumentBytes)})
              </Text>
            </div>

            {documentFile && (
              <div className="p-3 bg-gray-50 dark:bg-zinc-800 rounded-lg">
                <Text className="font-medium">{documentFile.name}</Text>
                <Text className="text-sm text-gray-500 dark:text-gray-400">
                  {(documentFile.size / (1024 * 1024)).toFixed(2)} MB
                </Text>
              </div>
            )}

            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">
                Title <span className="text-red-500">*</span>
              </label>
              <Input
                value={documentTitle}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setDocumentTitle(e.target.value)}
                placeholder="Document title"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">Description</label>
              <textarea
                value={documentDescription}
                onChange={(e) => setDocumentDescription(e.target.value)}
                placeholder="Optional description"
                className="w-full rounded-lg border border-gray-300 dark:border-zinc-600 dark:bg-zinc-800 dark:text-white px-3 py-2 text-sm"
                rows={3}
              />
            </div>

            <div className="flex justify-end gap-2">
              <Button outline onClick={onClose}>Cancel</Button>
              <Button
                onClick={handleSubmitDocument}
                disabled={isSubmitting || !documentFile || !documentTitle.trim()}
              >
                {isSubmitting ? 'Uploading...' : 'Upload Document'}
              </Button>
            </div>
          </div>
        )}

        {/* URL Tab */}
        {activeTab === 'url' && (
          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">
                URL <span className="text-red-500">*</span>
              </label>
              <Input
                value={urlInput}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setUrlInput(e.target.value)}
                placeholder="https://example.com/page"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">Title</label>
              <Input
                value={urlTitle}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setUrlTitle(e.target.value)}
                placeholder="Optional title (will be auto-detected)"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">Description</label>
              <textarea
                value={urlDescription}
                onChange={(e) => setUrlDescription(e.target.value)}
                placeholder="Optional description"
                className="w-full rounded-lg border border-gray-300 dark:border-zinc-600 dark:bg-zinc-800 dark:text-white px-3 py-2 text-sm"
                rows={2}
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">
                Crawl Depth
              </label>
              <select
                value={urlCrawlDepth}
                onChange={(e) => setUrlCrawlDepth(parseInt(e.target.value))}
                className="w-full rounded-lg border border-gray-300 dark:border-zinc-600 dark:bg-zinc-800 dark:text-white px-3 py-2 text-sm"
              >
                <option value={0}>Single page only</option>
                <option value={1}>Include linked pages (depth 1)</option>
                <option value={2}>Include 2 levels of links</option>
              </select>
              <Text className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                Higher depth will crawl more pages but take longer.
              </Text>
            </div>

            <div className="flex justify-end gap-2">
              <Button outline onClick={onClose}>Cancel</Button>
              <Button
                onClick={handleSubmitUrl}
                disabled={isSubmitting || !urlInput.trim()}
              >
                {isSubmitting ? 'Adding...' : 'Add URL'}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default AddContentModal;
