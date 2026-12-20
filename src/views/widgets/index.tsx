import React, { useState, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { createLogger } from '../../utils/logger';
import { UserProfileResponse } from '../../types/api';
import { Heading } from '../../components/heading';
import { Text, Strong } from '../../components/text';
import { Badge } from '../../components/badge';
import { Button } from '../../components/button';
import { Input } from '../../components/input';
import { Table, TableHead, TableRow, TableHeader, TableBody, TableCell } from '../../components/table';
import {
  ClipboardDocumentIcon,
  TrashIcon,
  PlusIcon,
  XMarkIcon,
  CheckIcon,
  ExclamationTriangleIcon,
  CodeBracketIcon,
  PaintBrushIcon,
  ChatBubbleLeftRightIcon,
  GlobeAltIcon
} from '@heroicons/react/16/solid';

interface WidgetData {
  id: string;
  name: string;
  slug?: string;
  channelId?: string;  // Optional for widget-centric mode
  userId?: string;
  config: {
    greeting?: string;
    systemPrompt?: string;
    placeholder?: string;
    theme?: 'light' | 'dark' | 'auto';
  };
  branding: {
    primaryColor?: string;
    logo?: string;
    position?: 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
  };
  showPoweredBy: boolean;
  status: 'active' | 'inactive' | 'pending';
  kernelStatus?: 'pending' | 'creating' | 'created' | 'failed';
  channel?: {
    id: string;
    name: string;
  };
  contentSources?: any[];
  apiKeys?: Array<{
    id: string;
    keyPrefix: string;
    name: string;
    isActive: boolean;
  }>;
  createdAt: string;
}

interface ChannelData {
  id: string;
  name: string;
}

interface EmbedCodeData {
  widgetId: string;
  widgetName: string;
  apiKeys: Array<{
    id: string;
    keyPrefix: string;
    name: string;
  }>;
  embedCode: {
    scriptTag: string;
    react: string;
    npmInstall: string;
  };
}

interface WidgetsPageProps {
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  user?: UserProfileResponse['user'] | null;
}

const logger = createLogger('WIDGETS');

const WidgetsPage: React.FC<WidgetsPageProps> = ({ authenticatedFetch, user: initialUser }) => {
  const location = useLocation();
  const [user, setUser] = useState<UserProfileResponse['user'] | null>(initialUser || null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [widgets, setWidgets] = useState<WidgetData[]>([]);
  const [channels, setChannels] = useState<ChannelData[]>([]);
  // OPENRIG_COLLECTION R5: the caller's API collections (GET /api/collections, user-scoped). A widget can be bound
  // to one exactly like a channel: createWidget takes its id as channelId and checks ownership only.
  const [collections, setCollections] = useState<ChannelData[]>([]);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showEmbedModal, setShowEmbedModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [selectedWidget, setSelectedWidget] = useState<WidgetData | null>(null);
  const [embedCode, setEmbedCode] = useState<EmbedCodeData | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [activeEmbedTab, setActiveEmbedTab] = useState<'script' | 'react'>('script');

  // Form state for creating/editing widget
  const [formName, setFormName] = useState('');
  const [formChannelId, setFormChannelId] = useState('');
  const [formGreeting, setFormGreeting] = useState('');
  const [formPlaceholder, setFormPlaceholder] = useState('');
  const [formPrimaryColor, setFormPrimaryColor] = useState('#3B82F6');
  const [formPosition, setFormPosition] = useState<'bottom-right' | 'bottom-left' | 'top-right' | 'top-left'>('bottom-right');
  const [formShowPoweredBy, setFormShowPoweredBy] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [createMode, setCreateMode] = useState<'widget-centric' | 'channel-based'>('widget-centric');
  // NOTE: there is deliberately no `isAdmin` here any more. Widget-to-channel binding is gated on
  // whether you OWN the channel (it appears in `channels`, which GET /api/channels scopes to the
  // caller) — never on role. The server is the real boundary: widgetController.createWidget 403s
  // when `channel.userId !== userId`. Do not reintroduce a role check to "protect" this; it protects
  // nothing, and the last one locked every non-admin out of their own channels (and out of minting a
  // channel-scoped /v1 API key, since standalone widgets have channel_id = NULL).

  // The number of videos actually INDEXED across this user's channels, from GET /api/overview.
  // `null` = unknown (the fetch failed) — the empty state OMITS the clause rather than printing "0".
  const [indexedVideoCount, setIndexedVideoCount] = useState<number | null>(null);

  // KC-22: the channel this list is filtered to. `null` = unfiltered.
  const [channelFilter, setChannelFilter] = useState<string | null>(null);

  // The URL contract: ?create=true opens the modal; ?channel=<id> filters the list;
  // ?create=true&channel=<id> pre-selects channel-based creation. `create` wins, and the list is
  // NOT also filtered. Deep-linking is keyed on the channel being one of YOUR OWN (it must appear in
  // `channels`, which GET /api/channels scopes to the caller) — not on isAdmin. A stranger's channelId
  // in the URL simply does not match, so the modal opens in standalone mode; and even if it were
  // forced through, widgetController.createWidget 403s on `channel.userId !== userId`.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const createParam = params.get('create') === 'true';
    const channelParam = params.get('channel');

    if (createParam) {
      resetForm();                       // clobbers createMode + formChannelId — must run FIRST
      if (channelParam && [...channels, ...collections].some(c => c.id === channelParam)) {
        setCreateMode('channel-based');
        setFormChannelId(channelParam);
      }
      setShowCreateModal(true);
      setChannelFilter(null);            // create wins; do not also filter the list
    } else {
      setChannelFilter(channelParam);    // null when the param is absent
    }
  }, [location.search, channels, collections]);

  // Fetch user profile if not available
  const fetchUserProfile = async (): Promise<UserProfileResponse['user']> => {
    const response = await authenticatedFetch('/api/auth/profile');
    if (!response.ok) {
      throw new Error(`Failed to fetch user profile: ${response.status}`);
    }
    const data = await response.json();
    if (data.data && data.data.user) {
      return data.data.user;
    } else if (data.data) {
      return data.data;
    } else if (data.user) {
      return data.user;
    }
    throw new Error('Invalid user profile data structure');
  };

  // Fetch widgets - merge both regular and widget-centric widgets
  const fetchWidgets = async () => {
    try {
      // Fetch from both endpoints and merge results
      const [legacyResponse, centricResponse] = await Promise.all([
        authenticatedFetch('/api/widgets'),
        authenticatedFetch('/api/widgets/centric')
      ]);

      const legacyWidgets = legacyResponse.ok
        ? (await legacyResponse.json()).data?.widgets || []
        : [];

      const centricWidgets = centricResponse.ok
        ? (await centricResponse.json()).data?.widgets || []
        : [];

      // Merge and dedupe by ID (widget-centric widgets take priority)
      const widgetMap = new Map<string, WidgetData>();
      legacyWidgets.forEach((w: WidgetData) => widgetMap.set(w.id, w));
      centricWidgets.forEach((w: WidgetData) => widgetMap.set(w.id, w));

      setWidgets(Array.from(widgetMap.values()));
    } catch (err: any) {
      logger.error('Error fetching widgets', err);
      setError(err.message);
    }
  };

  // Fetch channels for the dropdown
  const fetchChannels = async () => {
    try {
      const response = await authenticatedFetch('/api/channels');
      if (!response.ok) {
        throw new Error('Failed to fetch channels');
      }
      const data = await response.json();
      setChannels(data.data?.channels || []);
    } catch (err: any) {
      logger.error('Error fetching channels', err);
    }
  };

  // Fetch API collections for the same dropdown (R5). A failure leaves the channels usable.
  const fetchCollections = async () => {
    try {
      const response = await authenticatedFetch('/api/collections');
      if (!response.ok) {
        throw new Error('Failed to fetch collections');
      }
      const data = await response.json();
      const list: Array<{ id: string; title?: string }> = Array.isArray(data.data?.collections) ? data.data.collections : [];
      setCollections(list.map(c => ({ id: c.id, name: c.title || c.id })));
    } catch (err: unknown) {
      logger.error('Error fetching collections', err);
    }
  };

  // The INDEXED video total comes from GET /api/overview (counts.videos = Video.count({channelId})).
  // It must NEVER be derived from channel.config.videoCount: that is YouTube's reported total for the
  // channel (what the channel HAS on YouTube, e.g. 1077), not what we have INGESTED (e.g. 124). Using it
  // would make /widgets and /knowledge state different numbers for the same channel — a confident,
  // wrong, entirely un-alarming figure. On any failure this stays null and the clause is omitted.
  const fetchIndexedVideoCount = async () => {
    try {
      const response = await authenticatedFetch('/api/overview');
      if (!response.ok) {
        logger.warn('overview fetch failed — indexed video count unknown');
        setIndexedVideoCount(null);
        return;
      }
      const body = await response.json();
      const videos = body?.data?.counts?.videos;
      if (typeof videos !== 'number') {
        logger.warn('overview payload missing counts.videos — indexed video count unknown');
        setIndexedVideoCount(null);
        return;
      }
      setIndexedVideoCount(videos);
    } catch (err: any) {
      logger.error('Error fetching overview', err);
      setIndexedVideoCount(null);
    }
  };

  useEffect(() => {
    const initialize = async () => {
      setLoading(true);
      try {
        if (!user) {
          const userData = await fetchUserProfile();
          setUser(userData);
        }
        await Promise.all([fetchWidgets(), fetchChannels(), fetchCollections(), fetchIndexedVideoCount()]);
      } catch (err: any) {
        setError(err.message);
      } finally {
        setLoading(false);
      }
    };
    initialize();
  }, []);

  const resetForm = () => {
    setFormName('');
    setFormChannelId('');
    setFormGreeting('');
    setFormPlaceholder('');
    setFormPrimaryColor('#3B82F6');
    setFormPosition('bottom-right');
    setFormShowPoweredBy(true);
    setCreateMode('widget-centric');
  };

  const handleCreateWidget = async () => {
    // Validation depends on mode
    if (createMode === 'widget-centric') {
      if (!formName.trim()) {
        setError('Please provide a name for the widget');
        return;
      }
    } else {
      if (!formName.trim() || !formChannelId) {
        setError('Please provide a name and select a channel');
        return;
      }
    }

    setSubmitting(true);
    setError(null);

    try {
      let response: Response;

      if (createMode === 'widget-centric') {
        // Create widget-centric widget (no channel required)
        response = await authenticatedFetch('/api/widgets/centric', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: formName.trim(),
            config: {
              greeting: formGreeting || undefined,
              placeholder: formPlaceholder || undefined
            },
            branding: {
              primaryColor: formPrimaryColor,
              position: formPosition
            },
            showPoweredBy: formShowPoweredBy
          })
        });
      } else {
        // Create channel-based widget (legacy mode)
        response = await authenticatedFetch('/api/widgets', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: formName.trim(),
            channelId: formChannelId,
            config: {
              greeting: formGreeting || undefined,
              placeholder: formPlaceholder || undefined
            },
            branding: {
              primaryColor: formPrimaryColor,
              position: formPosition
            },
            showPoweredBy: formShowPoweredBy
          })
        });
      }

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.message || 'Failed to create widget');
      }

      setShowCreateModal(false);
      resetForm();
      await fetchWidgets();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleEditWidget = async () => {
    if (!selectedWidget || !formName.trim()) {
      setError('Please provide a name');
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const response = await authenticatedFetch(`/api/widgets/${selectedWidget.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: formName.trim(),
          config: {
            greeting: formGreeting || undefined,
            placeholder: formPlaceholder || undefined
          },
          branding: {
            primaryColor: formPrimaryColor,
            position: formPosition
          },
          showPoweredBy: formShowPoweredBy
        })
      });

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.message || 'Failed to update widget');
      }

      setShowEditModal(false);
      setSelectedWidget(null);
      resetForm();
      await fetchWidgets();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteWidget = async (widgetId: string) => {
    if (!confirm('Are you sure you want to delete this widget? All associated API keys will also be deleted.')) {
      return;
    }

    try {
      const response = await authenticatedFetch(`/api/widgets/${widgetId}`, {
        method: 'DELETE'
      });

      if (!response.ok) {
        throw new Error('Failed to delete widget');
      }

      await fetchWidgets();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const openEditModal = (widget: WidgetData) => {
    setSelectedWidget(widget);
    setFormName(widget.name);
    setFormChannelId(widget.channelId || '');
    setFormGreeting(widget.config?.greeting || '');
    setFormPlaceholder(widget.config?.placeholder || '');
    setFormPrimaryColor(widget.branding?.primaryColor || '#3B82F6');
    setFormPosition(widget.branding?.position || 'bottom-right');
    setFormShowPoweredBy(widget.showPoweredBy);
    setShowEditModal(true);
  };

  const openEmbedModal = async (widget: WidgetData) => {
    try {
      const response = await authenticatedFetch(`/api/widgets/${widget.id}/embed-code`);
      if (!response.ok) {
        throw new Error('Failed to get embed code');
      }
      const data = await response.json();
      setEmbedCode(data.data);
      setShowEmbedModal(true);
    } catch (err: any) {
      setError(err.message);
    }
  };

  const copyToClipboard = async (text: string, field: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 2000);
    } catch (err) {
      logger.error('Failed to copy', err);
    }
  };

  // Filter on `channelId`, NOT on the included `channel` object (which is null for standalone rows).
  // There is deliberately NO fallback to the unfiltered list when this comes back empty — a filter
  // that silently shows everything is the bug, not the fix. See the "no widgets for this channel" notice.
  const visibleWidgets = channelFilter
    ? widgets.filter(w => w.channelId === channelFilter)
    : widgets;

  const filteredChannelName = channelFilter
    ? [...channels, ...collections].find(c => c.id === channelFilter)?.name || channelFilter
    : null;

  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto"></div>
          <p className="mt-2 text-gray-600 dark:text-gray-400">Loading...</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex items-center justify-center h-screen">
        <div className="text-center text-red-600 dark:text-red-400">
          <ExclamationTriangleIcon className="h-8 w-8 mx-auto mb-2" />
          <p>Failed to load user data. Please refresh the page.</p>
        </div>
      </div>
    );
  }

  return (
    <>
      {/* Page Header */}
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <Heading level={1}>Widgets</Heading>
          <Text className="mt-1">Create and manage embeddable chat widgets for your knowledge bases.</Text>
        </div>
        <Button color="blue" onClick={() => { resetForm(); setShowCreateModal(true); }}>
          <PlusIcon className="h-4 w-4 mr-1" />
          Create Widget
        </Button>
      </div>

        {error && (
          <div className="mb-4 p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
            <Text className="text-red-700 dark:text-red-400">{error}</Text>
          </div>
        )}

        {/* Create Widget Modal */}
        {showCreateModal && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
            <div className="bg-white dark:bg-zinc-900 rounded-lg p-6 max-w-lg w-full mx-4 max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between mb-4">
                <Heading level={3}>Create Widget</Heading>
                <button onClick={() => setShowCreateModal(false)} className="p-1 hover:bg-gray-100 dark:hover:bg-zinc-800 rounded">
                  <XMarkIcon className="h-5 w-5" />
                </button>
              </div>

              <div className="space-y-4">
                {/* Creation Mode Toggle */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-2">Widget Type</label>
                  {/*
                    Gated on "do you OWN any channels", NOT on isAdmin.

                    This used to be `isAdmin ?`, which locked every non-admin into standalone widgets —
                    including users who owned channels. That cascaded: a standalone widget has
                    channel_id = NULL, so its detail page passed channelId=undefined to
                    <ProgrammaticApiKeys>, whose create handler bails on `!channelId`. The result was a
                    Create-key button that silently did nothing, and no way to mint a /v1 key at all.

                    The gate was never a security control — widgetController.createWidget already 403s
                    when `channel.userId !== userId`, so the API has always enforced ownership. It was
                    also self-defeating: the only two admin accounts owned ZERO channels, while both real
                    users owned two each. It protected a capability only the accounts that couldn't use
                    it were allowed to use.

                    channels[] is the caller's OWN channels (GET /api/channels is user-scoped), so
                    "channels.length > 0" is the condition that actually means something here.
                  */}
                  {channels.length + collections.length > 0 ? (
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        data-testid="mode-widget-centric"
                        onClick={() => setCreateMode('widget-centric')}
                        className={`p-3 border rounded-lg text-left ${
                          createMode === 'widget-centric'
                            ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20 ring-2 ring-blue-200 dark:ring-blue-800'
                            : 'border-gray-300 dark:border-zinc-600 hover:border-gray-400 dark:hover:border-zinc-500'
                        }`}
                      >
                        <Strong className="block text-sm">Standalone Widget</Strong>
                        <Text className="text-xs text-gray-500 dark:text-gray-400">
                          Add content directly to this widget
                        </Text>
                      </button>
                      <button
                        type="button"
                        data-testid="mode-channel-based"
                        onClick={() => setCreateMode('channel-based')}
                        className={`p-3 border rounded-lg text-left ${
                          createMode === 'channel-based'
                            ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20 ring-2 ring-blue-200 dark:ring-blue-800'
                            : 'border-gray-300 dark:border-zinc-600 hover:border-gray-400 dark:hover:border-zinc-500'
                        }`}
                      >
                        <Strong className="block text-sm">Channel-based</Strong>
                        <Text className="text-xs text-gray-500 dark:text-gray-400">
                          Connect to an existing channel
                        </Text>
                      </button>
                    </div>
                  ) : (
                    /* No channels yet -> standalone is genuinely the only option. Say WHY. */
                    <div className="grid grid-cols-1 gap-2">
                      <div
                        data-testid="mode-standalone-only"
                        className="p-3 border border-blue-500 bg-blue-50 dark:bg-blue-900/20 ring-2 ring-blue-200 dark:ring-blue-800 rounded-lg"
                      >
                        <Strong className="block text-sm">Standalone Widget</Strong>
                        <Text className="text-xs text-gray-500 dark:text-gray-400">
                          Add content directly to this widget
                        </Text>
                        <Text className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                          <a href="/channels" className="underline">Add a channel</a> to create a
                          channel-based widget (required to mint a programmatic API key).
                        </Text>
                      </div>
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">Name</label>
                  <Input
                    value={formName}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFormName(e.target.value)}
                    placeholder="e.g., Support Widget"
                  />
                </div>

                {/* Only show channel selection in channel-based mode */}
                {createMode === 'channel-based' && (
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">Channel</label>
                    <select
                      data-testid="create-channel-select"
                      value={formChannelId}
                      onChange={(e) => setFormChannelId(e.target.value)}
                      className="w-full rounded-lg border border-gray-300 dark:border-zinc-600 dark:bg-zinc-800 dark:text-white px-3 py-2"
                    >
                      <option value="">Select a channel...</option>
                      {channels.map(channel => (
                        <option key={channel.id} value={channel.id}>{channel.name}</option>
                      ))}
                      {collections.length > 0 && (
                        <optgroup label="Collections" data-testid="create-collections-group">
                          {collections.map(collection => (
                            <option key={collection.id} value={collection.id}>{collection.name}</option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                    {channels.length + collections.length === 0 && (
                      <Text className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                        No channels found. Create a channel first.
                      </Text>
                    )}
                  </div>
                )}

                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">Greeting Message</label>
                  <Input
                    value={formGreeting}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFormGreeting(e.target.value)}
                    placeholder="e.g., Hi! How can I help you today?"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">Input Placeholder</label>
                  <Input
                    value={formPlaceholder}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFormPlaceholder(e.target.value)}
                    placeholder="e.g., Type your question..."
                  />
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">Primary Color</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={formPrimaryColor}
                        onChange={(e) => setFormPrimaryColor(e.target.value)}
                        className="h-10 w-16 rounded border border-gray-300 dark:border-zinc-600 cursor-pointer"
                      />
                      <Input
                        value={formPrimaryColor}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFormPrimaryColor(e.target.value)}
                        className="flex-1"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">Position</label>
                    <select
                      value={formPosition}
                      onChange={(e) => setFormPosition(e.target.value as any)}
                      className="w-full rounded-lg border border-gray-300 dark:border-zinc-600 dark:bg-zinc-800 dark:text-white px-3 py-2"
                    >
                      <option value="bottom-right">Bottom Right</option>
                      <option value="bottom-left">Bottom Left</option>
                      <option value="top-right">Top Right</option>
                      <option value="top-left">Top Left</option>
                    </select>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="showPoweredBy"
                    checked={formShowPoweredBy}
                    onChange={(e) => setFormShowPoweredBy(e.target.checked)}
                    className="rounded border-gray-300 dark:border-white/15"
                  />
                  <label htmlFor="showPoweredBy" className="text-sm text-gray-700 dark:text-zinc-300">
                    Show "Powered by RAG Widget" footer
                  </label>
                </div>
              </div>

              <div className="flex justify-end gap-2 mt-6">
                <Button outline onClick={() => setShowCreateModal(false)}>Cancel</Button>
                <Button
                  onClick={handleCreateWidget}
                  disabled={submitting || !formName || (createMode === 'channel-based' && !formChannelId)}
                >
                  {submitting ? 'Creating...' : 'Create Widget'}
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Edit Widget Modal */}
        {showEditModal && selectedWidget && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
            <div className="bg-white dark:bg-zinc-900 rounded-lg p-6 max-w-lg w-full mx-4 max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between mb-4">
                <Heading level={3}>Edit Widget</Heading>
                <button onClick={() => setShowEditModal(false)} className="p-1 hover:bg-gray-100 dark:hover:bg-zinc-800 rounded">
                  <XMarkIcon className="h-5 w-5" />
                </button>
              </div>

              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">Name</label>
                  <Input
                    value={formName}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFormName(e.target.value)}
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">Greeting Message</label>
                  <Input
                    value={formGreeting}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFormGreeting(e.target.value)}
                    placeholder="e.g., Hi! How can I help you today?"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">Input Placeholder</label>
                  <Input
                    value={formPlaceholder}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFormPlaceholder(e.target.value)}
                    placeholder="e.g., Type your question..."
                  />
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">Primary Color</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={formPrimaryColor}
                        onChange={(e) => setFormPrimaryColor(e.target.value)}
                        className="h-10 w-16 rounded border border-gray-300 dark:border-zinc-600 cursor-pointer"
                      />
                      <Input
                        value={formPrimaryColor}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFormPrimaryColor(e.target.value)}
                        className="flex-1"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">Position</label>
                    <select
                      value={formPosition}
                      onChange={(e) => setFormPosition(e.target.value as any)}
                      className="w-full rounded-lg border border-gray-300 dark:border-zinc-600 dark:bg-zinc-800 dark:text-white px-3 py-2"
                    >
                      <option value="bottom-right">Bottom Right</option>
                      <option value="bottom-left">Bottom Left</option>
                      <option value="top-right">Top Right</option>
                      <option value="top-left">Top Left</option>
                    </select>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="editShowPoweredBy"
                    checked={formShowPoweredBy}
                    onChange={(e) => setFormShowPoweredBy(e.target.checked)}
                    className="rounded border-gray-300 dark:border-white/15"
                  />
                  <label htmlFor="editShowPoweredBy" className="text-sm text-gray-700 dark:text-zinc-300">
                    Show "Powered by RAG Widget" footer
                  </label>
                </div>
              </div>

              <div className="flex justify-end gap-2 mt-6">
                <Button outline onClick={() => setShowEditModal(false)}>Cancel</Button>
                <Button onClick={handleEditWidget} disabled={submitting || !formName}>
                  {submitting ? 'Saving...' : 'Save Changes'}
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Embed Code Modal */}
        {showEmbedModal && embedCode && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
            <div className="bg-white dark:bg-zinc-900 rounded-lg p-6 max-w-2xl w-full mx-4 max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between mb-4">
                <Heading level={3}>Embed {embedCode.widgetName}</Heading>
                <button onClick={() => setShowEmbedModal(false)} className="p-1 hover:bg-gray-100 dark:hover:bg-zinc-800 rounded">
                  <XMarkIcon className="h-5 w-5" />
                </button>
              </div>

              {embedCode.apiKeys.length === 0 && (
                <div className="mb-4 p-4 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg">
                  <Text className="text-yellow-700 dark:text-yellow-400">
                    <Strong>No API keys found.</Strong> Create an API key for this widget to enable public access.
                  </Text>
                </div>
              )}

              <div className="mb-4">
                <div className="flex border-b border-gray-200 dark:border-zinc-700">
                  <button
                    className={`px-4 py-2 text-sm font-medium ${activeEmbedTab === 'script' ? 'text-blue-600 border-b-2 border-blue-600' : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-zinc-300'}`}
                    onClick={() => setActiveEmbedTab('script')}
                  >
                    Script Tag
                  </button>
                  <button
                    className={`px-4 py-2 text-sm font-medium ${activeEmbedTab === 'react' ? 'text-blue-600 border-b-2 border-blue-600' : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-zinc-300'}`}
                    onClick={() => setActiveEmbedTab('react')}
                  >
                    React/npm
                  </button>
                </div>
              </div>

              {activeEmbedTab === 'script' && (
                <div className="space-y-4">
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <Text className="font-medium">Add to your website</Text>
                      <button
                        onClick={() => copyToClipboard(embedCode.embedCode.scriptTag, 'script')}
                        className="flex items-center gap-1 text-sm text-blue-600 hover:text-blue-800"
                      >
                        {copiedField === 'script' ? (
                          <>
                            <CheckIcon className="h-4 w-4" />
                            Copied!
                          </>
                        ) : (
                          <>
                            <ClipboardDocumentIcon className="h-4 w-4" />
                            Copy
                          </>
                        )}
                      </button>
                    </div>
                    <pre className="p-4 bg-gray-900 dark:bg-background dark:ring-1 dark:ring-border text-gray-100 rounded-lg overflow-x-auto text-sm">
                      {embedCode.embedCode.scriptTag}
                    </pre>
                  </div>
                </div>
              )}

              {activeEmbedTab === 'react' && (
                <div className="space-y-4">
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <Text className="font-medium">Install the package</Text>
                      <button
                        onClick={() => copyToClipboard(embedCode.embedCode.npmInstall, 'npm')}
                        className="flex items-center gap-1 text-sm text-blue-600 hover:text-blue-800"
                      >
                        {copiedField === 'npm' ? (
                          <>
                            <CheckIcon className="h-4 w-4" />
                            Copied!
                          </>
                        ) : (
                          <>
                            <ClipboardDocumentIcon className="h-4 w-4" />
                            Copy
                          </>
                        )}
                      </button>
                    </div>
                    <pre className="p-4 bg-gray-900 dark:bg-background dark:ring-1 dark:ring-border text-gray-100 rounded-lg overflow-x-auto text-sm">
                      {embedCode.embedCode.npmInstall}
                    </pre>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <Text className="font-medium">Use in your component</Text>
                      <button
                        onClick={() => copyToClipboard(embedCode.embedCode.react, 'react')}
                        className="flex items-center gap-1 text-sm text-blue-600 hover:text-blue-800"
                      >
                        {copiedField === 'react' ? (
                          <>
                            <CheckIcon className="h-4 w-4" />
                            Copied!
                          </>
                        ) : (
                          <>
                            <ClipboardDocumentIcon className="h-4 w-4" />
                            Copy
                          </>
                        )}
                      </button>
                    </div>
                    <pre className="p-4 bg-gray-900 dark:bg-background dark:ring-1 dark:ring-border text-gray-100 rounded-lg overflow-x-auto text-sm">
                      {embedCode.embedCode.react}
                    </pre>
                  </div>
                </div>
              )}

              <div className="flex justify-end mt-6">
                <Button onClick={() => setShowEmbedModal(false)}>Done</Button>
              </div>
            </div>
          </div>
        )}

        {/* KC-22: the ?channel= filter affordance. React escapes the name/id as a text node. */}
        {channelFilter && (
          <div
            data-testid="channel-filter-banner"
            className="mb-4 flex items-center justify-between p-3 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg"
          >
            <Text className="text-blue-800 dark:text-blue-300">
              Filtered by channel: <Strong>{filteredChannelName}</Strong>
            </Text>
            <button
              type="button"
              data-testid="clear-channel-filter"
              onClick={() => {
                setChannelFilter(null);
                // Keep the URL honest without a page reload.
                if (typeof window !== 'undefined' && window.history?.replaceState) {
                  window.history.replaceState({}, '', '/widgets');
                }
              }}
              className="text-sm text-blue-700 dark:text-blue-300 hover:underline"
            >
              Clear filter
            </button>
          </div>
        )}

        {/* Widgets Table */}
        <div className="bg-white dark:bg-zinc-900 rounded-lg border border-gray-200 dark:border-zinc-700">
          {widgets.length === 0 && channels.length > 0 ? (
            /* KC-21: the user owns channels but no widget. Do not tell them they have nothing.
               No longer gated on isAdmin — a non-admin who owns channels can now create a
               channel-based widget, so the channel CTA is the right thing to show them. */
            <div className="p-8 text-center" data-testid="channel-aware-empty-state">
              <ChatBubbleLeftRightIcon className="h-12 w-12 text-gray-400 mx-auto mb-4" />
              <Heading level={3}>
                You have {channels.length} {channels.length === 1 ? 'channel' : 'channels'} — create a widget to chat with {channels.length === 1 ? 'it' : 'them'}
              </Heading>
              <Text className="mt-2">
                Your {channels.length} {channels.length === 1 ? 'channel' : 'channels'}
                {/* The clause is OMITTED when the count is unknown — never printed as "0 indexed videos". */}
                {indexedVideoCount !== null ? ` (${indexedVideoCount} indexed videos)` : ''} can already answer
                questions. A widget is the chat surface that puts them on your site.
              </Text>
              <Button
                className="mt-4"
                data-testid="channel-cta"
                onClick={() => {
                  resetForm();                              // clobbers createMode + formChannelId — must run FIRST
                  setCreateMode('channel-based');
                  setFormChannelId(channels[0].id);
                  setShowCreateModal(true);
                }}
              >
                <PlusIcon className="h-4 w-4 mr-1" />
                Create a widget for {channels[0].name}
              </Button>
              <div className="mt-3">
                <button
                  type="button"
                  data-testid="standalone-cta"
                  className="text-sm text-blue-600 hover:text-blue-800 underline"
                  onClick={() => { resetForm(); setShowCreateModal(true); }}
                >
                  Or create a standalone widget with its own content
                </button>
              </div>
            </div>
          ) : widgets.length === 0 ? (
            /* Zero channels, or a non-admin (who cannot create channel-based widgets): the standalone path.
               The admin gate on channel-based creation is NOT widened here. */
            <div className="p-8 text-center" data-testid="standalone-empty-state">
              <ChatBubbleLeftRightIcon className="h-12 w-12 text-gray-400 mx-auto mb-4" />
              <Heading level={3}>No Widgets</Heading>
              {channels.length > 0 && (
                <Text className="mt-2">
                  You have {channels.length} {channels.length === 1 ? 'channel' : 'channels'}.
                </Text>
              )}
              <Text className="mt-2">Create your first widget to embed a chat interface on your website.</Text>
              <Button
                className="mt-4"
                data-testid="standalone-cta"
                onClick={() => { resetForm(); setShowCreateModal(true); }}
              >
                <PlusIcon className="h-4 w-4 mr-1" />
                Create Widget
              </Button>
            </div>
          ) : visibleWidgets.length === 0 ? (
            /* The filter matched nothing. Say so explicitly — do NOT fall back to the full list,
               and keep this copy distinct from the KC-21 empty state above. */
            <div className="p-8 text-center" data-testid="filter-empty-notice">
              <Heading level={3}>No widgets for this channel</Heading>
              <Text className="mt-2">
                None of your widgets are connected to {filteredChannelName}. Clear the filter to see all of your widgets.
              </Text>
            </div>
          ) : (
            <Table>
              <TableHead>
                <TableRow>
                  <TableHeader>Name</TableHeader>
                  <TableHeader>Source</TableHeader>
                  <TableHeader>Status</TableHeader>
                  <TableHeader>Content</TableHeader>
                  <TableHeader>Actions</TableHeader>
                </TableRow>
              </TableHead>
              <TableBody>
                {visibleWidgets.map(widget => (
                  <TableRow key={widget.id}>
                    <TableCell>
                      <Strong>{widget.name}</Strong>
                      <div className="text-xs text-gray-500 dark:text-gray-400 font-mono">
                        {widget.slug || widget.id.substring(0, 8) + '...'}
                      </div>
                    </TableCell>
                    <TableCell>
                      {widget.channel?.name ? (
                        <Badge color="purple">{widget.channel.name}</Badge>
                      ) : (
                        <Badge color="blue">Standalone</Badge>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col gap-1">
                        <Badge color={widget.status === 'active' ? 'green' : widget.status === 'inactive' ? 'red' : 'yellow'}>
                          {widget.status}
                        </Badge>
                        {widget.kernelStatus && widget.kernelStatus !== 'created' && (
                          <Badge color={widget.kernelStatus === 'failed' ? 'red' : 'yellow'}>
                            Kernel: {widget.kernelStatus}
                          </Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Text className="text-sm">
                        {widget.contentSources?.length || 0} sources
                      </Text>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1">
                        <a
                          href={`/widgets/${widget.id}`}
                          className="p-1 hover:bg-gray-100 dark:hover:bg-zinc-800 rounded"
                          title="Manage widget content"
                        >
                          <GlobeAltIcon className="h-4 w-4 text-green-500" />
                        </a>
                        <button
                          onClick={() => openEmbedModal(widget)}
                          className="p-1 hover:bg-gray-100 dark:hover:bg-zinc-800 rounded"
                          title="Get embed code"
                        >
                          <CodeBracketIcon className="h-4 w-4 text-blue-500" />
                        </button>
                        <button
                          onClick={() => openEditModal(widget)}
                          className="p-1 hover:bg-gray-100 dark:hover:bg-zinc-800 rounded"
                          title="Edit widget"
                        >
                          <PaintBrushIcon className="h-4 w-4 text-gray-500" />
                        </button>
                        <button
                          onClick={() => handleDeleteWidget(widget.id)}
                          className="p-1 hover:bg-gray-100 dark:hover:bg-zinc-800 rounded"
                          title="Delete widget"
                        >
                          <TrashIcon className="h-4 w-4 text-red-500" />
                        </button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
    </>
  );
};

export default WidgetsPage;
