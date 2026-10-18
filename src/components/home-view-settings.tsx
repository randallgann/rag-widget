import React, { useState, useEffect, useCallback } from 'react';
import { Button } from './button';
import { Heading } from './heading';
import { Text } from './text';
import { Badge } from './badge';
import { Input } from './input';
import {
  HomeIcon,
  PlusIcon,
  TrashIcon,
  ArrowPathIcon,
  ExclamationTriangleIcon,
  LinkIcon,
  BookmarkIcon
} from '@heroicons/react/16/solid';

interface HomeViewSettingsProps {
  widgetId: string;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  onUpdate?: (enabled: boolean) => void;
}

interface Bookmark {
  id: string;
  label: string;
  icon: string;
  url: string;
}

interface HomeViewConfig {
  enabled: boolean;
  greeting: string;
  logoUrl?: string;
  showStartChat: boolean;
  ticketCategories: Array<{
    id: string;
    label: string;
    icon: string;
    enabled: boolean;
  }>;
  bookmarks: Bookmark[];
}

// Common bookmark icons that can be selected
const BOOKMARK_ICONS = [
  { value: '📚', label: 'Documentation' },
  { value: '💬', label: 'Chat' },
  { value: '🔗', label: 'Link' },
  { value: '📧', label: 'Email' },
  { value: '📞', label: 'Phone' },
  { value: '🌐', label: 'Website' },
  { value: '📊', label: 'Status' },
  { value: '💎', label: 'Upgrade' },
  { value: '❓', label: 'Help' },
  { value: '🎯', label: 'Getting Started' }
];

// Generate a unique ID for new bookmarks
const generateId = () => `bm_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

export const HomeViewSettings: React.FC<HomeViewSettingsProps> = ({
  widgetId,
  authenticatedFetch,
  onUpdate
}) => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Form state
  const [enabled, setEnabled] = useState(false);
  const [greeting, setGreeting] = useState('Need help?');
  const [logoUrl, setLogoUrl] = useState('');
  const [showStartChat, setShowStartChat] = useState(true);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);

  // Track if form is dirty
  const [isDirty, setIsDirty] = useState(false);

  // Fetch widget data including homeViewConfig
  const fetchWidgetData = useCallback(async () => {
    try {
      setError(null);
      const response = await authenticatedFetch(`/api/widgets/${widgetId}`);

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.message || 'Failed to fetch widget settings');
      }

      const data = await response.json();
      const widget = data.data?.widget;

      if (widget?.homeViewConfig) {
        setEnabled(widget.homeViewConfig.enabled || false);
        setGreeting(widget.homeViewConfig.greeting || 'Need help?');
        setLogoUrl(widget.homeViewConfig.logoUrl || '');
        setShowStartChat(widget.homeViewConfig.showStartChat !== false);
        setBookmarks(widget.homeViewConfig.bookmarks || []);
      }
      setIsDirty(false);
    } catch (err: any) {
      console.error('Error fetching widget data:', err);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [widgetId, authenticatedFetch]);

  // Save home view configuration
  const saveHomeViewConfig = async () => {
    try {
      setSaving(true);
      setError(null);
      setSuccessMessage(null);

      const homeViewConfig: HomeViewConfig = {
        enabled,
        greeting,
        logoUrl: logoUrl || undefined,
        showStartChat,
        ticketCategories: [], // Empty for now - future feature
        bookmarks
      };

      const response = await authenticatedFetch(`/api/widgets/${widgetId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ homeViewConfig })
      });

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.message || 'Failed to save home view settings');
      }

      setSuccessMessage('Home view settings saved successfully');
      setIsDirty(false);

      if (onUpdate) {
        onUpdate(enabled);
      }

      // Clear success message after 3 seconds
      setTimeout(() => setSuccessMessage(null), 3000);
    } catch (err: any) {
      console.error('Error saving home view config:', err);
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  // Add a new bookmark
  const addBookmark = () => {
    setBookmarks([
      ...bookmarks,
      { id: generateId(), label: '', icon: '🔗', url: '' }
    ]);
    setIsDirty(true);
  };

  // Update a bookmark
  const updateBookmark = (id: string, field: keyof Bookmark, value: string) => {
    setBookmarks(
      bookmarks.map(bm =>
        bm.id === id ? { ...bm, [field]: value } : bm
      )
    );
    setIsDirty(true);
  };

  // Remove a bookmark
  const removeBookmark = (id: string) => {
    setBookmarks(bookmarks.filter(bm => bm.id !== id));
    setIsDirty(true);
  };

  // Handle form field changes
  const handleEnabledChange = (value: boolean) => {
    setEnabled(value);
    setIsDirty(true);
  };

  const handleGreetingChange = (value: string) => {
    setGreeting(value);
    setIsDirty(true);
  };

  const handleLogoUrlChange = (value: string) => {
    setLogoUrl(value);
    setIsDirty(true);
  };

  const handleShowStartChatChange = (value: boolean) => {
    setShowStartChat(value);
    setIsDirty(true);
  };

  // Reset form to saved values
  const resetForm = () => {
    fetchWidgetData();
  };

  // Load data on mount
  useEffect(() => {
    fetchWidgetData();
  }, [fetchWidgetData]);

  if (loading) {
    return (
      <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-700 p-6">
        <div className="animate-pulse">
          <div className="h-4 bg-zinc-200 dark:bg-zinc-700 rounded w-1/4 mb-4"></div>
          <div className="h-20 bg-zinc-200 dark:bg-zinc-700 rounded mb-4"></div>
          <div className="h-8 bg-zinc-200 dark:bg-zinc-700 rounded w-1/6"></div>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-700 p-6">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center space-x-3">
          <HomeIcon className="w-5 h-5 text-blue-500" />
          <Heading level={3} className="text-lg font-medium">Home View Settings</Heading>
          {enabled && (
            <Badge color="green">Enabled</Badge>
          )}
        </div>
      </div>

      <Text color="subtle" className="text-sm mb-4">
        Configure a help center landing page that appears when users open the widget.
        Users can navigate to chat from the home view or access quick links.
      </Text>

      {/* Error display */}
      {error && (
        <div className="mb-4 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-md flex items-start gap-2">
          <ExclamationTriangleIcon className="w-5 h-5 text-red-500 flex-shrink-0" />
          <Text className="text-red-800 dark:text-red-200 text-sm">{error}</Text>
        </div>
      )}

      {/* Success message */}
      {successMessage && (
        <div className="mb-4 p-3 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-md">
          <Text className="text-green-800 dark:text-green-200 text-sm">{successMessage}</Text>
        </div>
      )}

      {/* Enable Toggle */}
      <div className="mb-6">
        <label className="flex items-center cursor-pointer">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => handleEnabledChange(e.target.checked)}
            className="w-4 h-4 text-blue-600 border-zinc-300 dark:border-white/15 rounded focus:ring-blue-500"
          />
          <span className="ml-2 text-sm font-medium text-zinc-700 dark:text-zinc-300">
            Enable Home View
          </span>
        </label>
        <Text color="subtle" className="text-xs mt-1 ml-6">
          When enabled, users see a landing page before the chat interface.
        </Text>
      </div>

      {/* Home View Configuration Fields */}
      {enabled && (
        <>
          {/* Greeting */}
          <div className="mb-4">
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">
              Greeting Text
            </label>
            <Input
              type="text"
              value={greeting}
              onChange={(e) => handleGreetingChange(e.target.value)}
              placeholder="Need help?"
              className="w-full"
              maxLength={100}
            />
            <Text color="subtle" className="text-xs mt-1">
              The main heading displayed on the home view (max 100 characters).
            </Text>
          </div>

          {/* Logo URL */}
          <div className="mb-4">
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">
              Logo URL (optional)
            </label>
            <Input
              type="url"
              value={logoUrl}
              onChange={(e) => handleLogoUrlChange(e.target.value)}
              placeholder="https://example.com/logo.png"
              className="w-full"
            />
            <Text color="subtle" className="text-xs mt-1">
              URL to your company logo. Recommended size: 40x40 pixels.
            </Text>
          </div>

          {/* Show Start Chat Toggle */}
          <div className="mb-6">
            <label className="flex items-center cursor-pointer">
              <input
                type="checkbox"
                checked={showStartChat}
                onChange={(e) => handleShowStartChatChange(e.target.checked)}
                className="w-4 h-4 text-blue-600 border-zinc-300 dark:border-white/15 rounded focus:ring-blue-500"
              />
              <span className="ml-2 text-sm font-medium text-zinc-700 dark:text-zinc-300">
                Show "Start Chat" Button
              </span>
            </label>
            <Text color="subtle" className="text-xs mt-1 ml-6">
              Display a prominent button to start a new conversation.
            </Text>
          </div>

          {/* Bookmarks Section */}
          <div className="border-t border-zinc-200 dark:border-zinc-700 pt-4 mb-4">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <BookmarkIcon className="w-4 h-4 text-zinc-500" />
                <Text className="font-medium">Quick Links / Bookmarks</Text>
              </div>
              <Button
                onClick={addBookmark}
                color="zinc"
                className="text-sm"
                disabled={bookmarks.length >= 6}
              >
                <PlusIcon className="w-4 h-4 mr-1" />
                Add Link
              </Button>
            </div>

            <Text color="subtle" className="text-xs mb-3">
              Add quick links to documentation, status pages, or other resources (max 6).
            </Text>

            {bookmarks.length === 0 ? (
              <div className="bg-zinc-50 dark:bg-zinc-800 rounded-lg p-4 text-center">
                <LinkIcon className="w-8 h-8 text-zinc-300 dark:text-zinc-600 mx-auto mb-2" />
                <Text color="subtle" className="text-sm">
                  No quick links added yet. Click "Add Link" to create one.
                </Text>
              </div>
            ) : (
              <div className="space-y-3">
                {bookmarks.map((bookmark) => (
                  <div
                    key={bookmark.id}
                    className="bg-zinc-50 dark:bg-zinc-800 rounded-lg p-3 border border-zinc-200 dark:border-zinc-700"
                  >
                    <div className="flex items-start gap-3">
                      {/* Icon Selector */}
                      <div className="flex-shrink-0">
                        <label className="block text-xs text-zinc-500 mb-1">Icon</label>
                        <select
                          value={bookmark.icon}
                          onChange={(e) => updateBookmark(bookmark.id, 'icon', e.target.value)}
                          className="w-16 p-2 border border-zinc-300 dark:border-zinc-600 rounded-md bg-white dark:bg-zinc-700 text-lg"
                        >
                          {BOOKMARK_ICONS.map(icon => (
                            <option key={icon.value} value={icon.value}>
                              {icon.value}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* Label */}
                      <div className="flex-1 min-w-0">
                        <label className="block text-xs text-zinc-500 mb-1">Label</label>
                        <Input
                          type="text"
                          value={bookmark.label}
                          onChange={(e) => updateBookmark(bookmark.id, 'label', e.target.value)}
                          placeholder="Documentation"
                          className="w-full text-sm"
                          maxLength={30}
                        />
                      </div>

                      {/* URL */}
                      <div className="flex-[2] min-w-0">
                        <label className="block text-xs text-zinc-500 mb-1">URL</label>
                        <Input
                          type="url"
                          value={bookmark.url}
                          onChange={(e) => updateBookmark(bookmark.id, 'url', e.target.value)}
                          placeholder="https://docs.example.com"
                          className="w-full text-sm"
                        />
                      </div>

                      {/* Delete Button */}
                      <div className="flex-shrink-0 pt-5">
                        <button
                          onClick={() => removeBookmark(bookmark.id)}
                          className="p-2 text-zinc-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-md transition-colors"
                          title="Remove bookmark"
                        >
                          <TrashIcon className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Ticket Categories (Coming Soon) */}
          <div className="border-t border-zinc-200 dark:border-zinc-700 pt-4 mb-4">
            <div className="flex items-center gap-2 mb-2">
              <Text className="font-medium text-zinc-400">Ticket Categories</Text>
              <Badge color="zinc">Coming Soon</Badge>
            </div>
            <Text color="subtle" className="text-xs">
              Support ticket categories will allow users to submit categorized issues directly from the home view.
            </Text>
          </div>
        </>
      )}

      {/* Save/Reset Buttons */}
      {isDirty && (
        <div className="border-t border-zinc-200 dark:border-zinc-700 pt-4 flex justify-end gap-2">
          <Button
            onClick={resetForm}
            color="zinc"
            disabled={saving}
          >
            Reset
          </Button>
          <Button
            onClick={saveHomeViewConfig}
            disabled={saving}
          >
            {saving ? (
              <>
                <ArrowPathIcon className="w-4 h-4 mr-1 animate-spin" />
                Saving...
              </>
            ) : (
              'Save Changes'
            )}
          </Button>
        </div>
      )}

      {/* Preview Section */}
      {enabled && (
        <div className="border-t border-zinc-200 dark:border-zinc-700 pt-4 mt-4">
          <Text className="font-medium mb-3">Preview</Text>
          <div className="bg-zinc-100 dark:bg-zinc-800 rounded-lg p-4 max-w-xs mx-auto">
            {/* Mini preview of home view */}
            <div className="bg-white dark:bg-zinc-900 rounded-lg shadow-sm p-4 space-y-3">
              {logoUrl && (
                <img
                  src={logoUrl}
                  alt="Logo"
                  className="w-10 h-10 object-contain"
                  onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }}
                />
              )}
              <Text className="text-lg font-semibold">{greeting || 'Need help?'}</Text>

              {showStartChat && (
                <div className="bg-blue-500 text-white text-sm rounded-lg px-3 py-2 text-center">
                  Start new chat
                </div>
              )}

              {bookmarks.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-2">
                  {bookmarks.slice(0, 4).map(bm => (
                    <span
                      key={bm.id}
                      className="bg-zinc-100 dark:bg-zinc-800 text-xs px-2 py-1 rounded-md"
                    >
                      {bm.icon} {bm.label || 'Link'}
                    </span>
                  ))}
                  {bookmarks.length > 4 && (
                    <span className="text-xs text-zinc-500">+{bookmarks.length - 4} more</span>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
