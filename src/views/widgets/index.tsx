import React, { useState, useEffect } from 'react';
import { UserProfileResponse } from '../../types/api';
import { SidebarLayout } from '../../components/sidebar-layout';
import { handleLogout as handleLogoutUtil } from '../../utils/urlUtils';
import {
  Sidebar,
  SidebarHeader,
  SidebarBody,
  SidebarFooter,
  SidebarItem,
  SidebarLabel,
  SidebarSection,
  SidebarSpacer
} from '../../components/sidebar';
import { Navbar, NavbarItem, NavbarSection, NavbarSpacer } from '../../components/navbar';
import { Dropdown, DropdownButton, DropdownMenu, DropdownItem, DropdownLabel, DropdownDivider } from '../../components/dropdown';
import { Avatar } from '../../components/avatar';
import { Heading } from '../../components/heading';
import { Text, Strong } from '../../components/text';
import { Badge } from '../../components/badge';
import { Button } from '../../components/button';
import { Input } from '../../components/input';
import { Table, TableHead, TableRow, TableHeader, TableBody, TableCell } from '../../components/table';
import {
  ArrowRightStartOnRectangleIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  Cog8ToothIcon,
  LightBulbIcon,
  ShieldCheckIcon,
  UserCircleIcon,
  KeyIcon,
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
import {
  Cog6ToothIcon,
  HomeIcon,
  QuestionMarkCircleIcon,
  SparklesIcon,
} from '@heroicons/react/20/solid';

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

function AccountDropdownMenu({
  anchor,
  userName: _userName,
  onLogout
}: {
  anchor: 'top start' | 'bottom end';
  userName?: string;
  onLogout?: () => void;
}) {
  return (
    <DropdownMenu className="min-w-64" anchor={anchor}>
      <DropdownItem href="/settings/account">
        <UserCircleIcon />
        <DropdownLabel>My Account</DropdownLabel>
      </DropdownItem>
      <DropdownDivider />
      <DropdownItem href="/settings/preferences">
        <Cog8ToothIcon />
        <DropdownLabel>Preferences</DropdownLabel>
      </DropdownItem>
      <DropdownDivider />
      <DropdownItem href="#">
        <ShieldCheckIcon />
        <DropdownLabel>Privacy policy</DropdownLabel>
      </DropdownItem>
      <DropdownItem href="#">
        <LightBulbIcon />
        <DropdownLabel>Share feedback</DropdownLabel>
      </DropdownItem>
      <DropdownDivider />
      <DropdownItem onClick={onLogout}>
        <ArrowRightStartOnRectangleIcon />
        <DropdownLabel>Sign out</DropdownLabel>
      </DropdownItem>
    </DropdownMenu>
  );
}

const WidgetsPage: React.FC<WidgetsPageProps> = ({ authenticatedFetch, user: initialUser }) => {
  const [user, setUser] = useState<UserProfileResponse['user'] | null>(initialUser || null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [widgets, setWidgets] = useState<WidgetData[]>([]);
  const [channels, setChannels] = useState<ChannelData[]>([]);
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
      console.error('Error fetching widgets:', err);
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
      console.error('Error fetching channels:', err);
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
        await Promise.all([fetchWidgets(), fetchChannels()]);
      } catch (err: any) {
        setError(err.message);
      } finally {
        setLoading(false);
      }
    };
    initialize();
  }, []);

  const handleLogout = async () => {
    await handleLogoutUtil(authenticatedFetch);
  };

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
      console.error('Failed to copy:', err);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto"></div>
          <p className="mt-2 text-gray-600">Loading...</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex items-center justify-center h-screen">
        <div className="text-center text-red-600">
          <ExclamationTriangleIcon className="h-8 w-8 mx-auto mb-2" />
          <p>Failed to load user data. Please refresh the page.</p>
        </div>
      </div>
    );
  }

  return (
    <SidebarLayout
      navbar={
        <Navbar>
          <NavbarSpacer />
          <NavbarSection>
            <Dropdown>
              <DropdownButton as={NavbarItem}>
                <Avatar src={user?.picture} />
              </DropdownButton>
              <AccountDropdownMenu anchor="bottom end" userName={user?.name} onLogout={handleLogout} />
            </Dropdown>
          </NavbarSection>
        </Navbar>
      }
      sidebar={
        <Sidebar>
          <SidebarHeader>
            <Dropdown>
              <DropdownButton as={SidebarItem}>
                <Avatar src="/images/logo.png" />
                <SidebarLabel>RAG Widget</SidebarLabel>
                <ChevronDownIcon />
              </DropdownButton>
            </Dropdown>
          </SidebarHeader>

          <SidebarBody>
            <SidebarSection>
              <SidebarItem href="/dashboard">
                <HomeIcon />
                <SidebarLabel>Home</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="/widgets" current>
                <ChatBubbleLeftRightIcon />
                <SidebarLabel>Widgets</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="/channels">
                <SparklesIcon />
                <SidebarLabel>Channels</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="/api-keys">
                <KeyIcon />
                <SidebarLabel>API Keys</SidebarLabel>
              </SidebarItem>
            </SidebarSection>

            <SidebarSpacer />

            <SidebarSection>
              <SidebarItem href="#">
                <QuestionMarkCircleIcon />
                <SidebarLabel>Support</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="/settings/account">
                <Cog6ToothIcon />
                <SidebarLabel>Settings</SidebarLabel>
              </SidebarItem>
            </SidebarSection>
          </SidebarBody>

          <SidebarFooter>
            <Dropdown>
              <DropdownButton as={SidebarItem}>
                <Avatar slot="icon" src={user?.picture} />
                <SidebarLabel>{user?.name || 'User'}</SidebarLabel>
                <ChevronUpIcon />
              </DropdownButton>
              <AccountDropdownMenu anchor="top start" userName={user?.name} onLogout={handleLogout} />
            </Dropdown>
          </SidebarFooter>
        </Sidebar>
      }
    >
      <div className="max-w-6xl">
        <div className="flex items-center justify-between mb-6">
          <div>
            <Heading>Widgets</Heading>
            <Text className="mt-1">Create and manage embeddable chat widgets for your knowledge bases.</Text>
          </div>
          <Button onClick={() => { resetForm(); setShowCreateModal(true); }}>
            <PlusIcon className="h-4 w-4 mr-1" />
            Create Widget
          </Button>
        </div>

        {error && (
          <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded-lg">
            <Text className="text-red-700">{error}</Text>
          </div>
        )}

        {/* Create Widget Modal */}
        {showCreateModal && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
            <div className="bg-white rounded-lg p-6 max-w-lg w-full mx-4 max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between mb-4">
                <Heading level={3}>Create Widget</Heading>
                <button onClick={() => setShowCreateModal(false)} className="p-1 hover:bg-gray-100 rounded">
                  <XMarkIcon className="h-5 w-5" />
                </button>
              </div>

              <div className="space-y-4">
                {/* Creation Mode Toggle */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Widget Type</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setCreateMode('widget-centric')}
                      className={`p-3 border rounded-lg text-left ${
                        createMode === 'widget-centric'
                          ? 'border-blue-500 bg-blue-50 ring-2 ring-blue-200'
                          : 'border-gray-300 hover:border-gray-400'
                      }`}
                    >
                      <Strong className="block text-sm">Standalone Widget</Strong>
                      <Text className="text-xs text-gray-500">
                        Add content directly to this widget
                      </Text>
                    </button>
                    <button
                      type="button"
                      onClick={() => setCreateMode('channel-based')}
                      className={`p-3 border rounded-lg text-left ${
                        createMode === 'channel-based'
                          ? 'border-blue-500 bg-blue-50 ring-2 ring-blue-200'
                          : 'border-gray-300 hover:border-gray-400'
                      }`}
                    >
                      <Strong className="block text-sm">Channel-based</Strong>
                      <Text className="text-xs text-gray-500">
                        Connect to an existing channel
                      </Text>
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Name</label>
                  <Input
                    value={formName}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFormName(e.target.value)}
                    placeholder="e.g., Support Widget"
                  />
                </div>

                {/* Only show channel selection in channel-based mode */}
                {createMode === 'channel-based' && (
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Channel</label>
                    <select
                      value={formChannelId}
                      onChange={(e) => setFormChannelId(e.target.value)}
                      className="w-full rounded-lg border border-gray-300 px-3 py-2"
                    >
                      <option value="">Select a channel...</option>
                      {channels.map(channel => (
                        <option key={channel.id} value={channel.id}>{channel.name}</option>
                      ))}
                    </select>
                    {channels.length === 0 && (
                      <Text className="text-sm text-gray-500 mt-1">
                        No channels found. Create a channel first.
                      </Text>
                    )}
                  </div>
                )}

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Greeting Message</label>
                  <Input
                    value={formGreeting}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFormGreeting(e.target.value)}
                    placeholder="e.g., Hi! How can I help you today?"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Input Placeholder</label>
                  <Input
                    value={formPlaceholder}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFormPlaceholder(e.target.value)}
                    placeholder="e.g., Type your question..."
                  />
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Primary Color</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={formPrimaryColor}
                        onChange={(e) => setFormPrimaryColor(e.target.value)}
                        className="h-10 w-16 rounded border border-gray-300 cursor-pointer"
                      />
                      <Input
                        value={formPrimaryColor}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFormPrimaryColor(e.target.value)}
                        className="flex-1"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Position</label>
                    <select
                      value={formPosition}
                      onChange={(e) => setFormPosition(e.target.value as any)}
                      className="w-full rounded-lg border border-gray-300 px-3 py-2"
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
                    className="rounded border-gray-300"
                  />
                  <label htmlFor="showPoweredBy" className="text-sm text-gray-700">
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
            <div className="bg-white rounded-lg p-6 max-w-lg w-full mx-4 max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between mb-4">
                <Heading level={3}>Edit Widget</Heading>
                <button onClick={() => setShowEditModal(false)} className="p-1 hover:bg-gray-100 rounded">
                  <XMarkIcon className="h-5 w-5" />
                </button>
              </div>

              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Name</label>
                  <Input
                    value={formName}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFormName(e.target.value)}
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Greeting Message</label>
                  <Input
                    value={formGreeting}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFormGreeting(e.target.value)}
                    placeholder="e.g., Hi! How can I help you today?"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Input Placeholder</label>
                  <Input
                    value={formPlaceholder}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFormPlaceholder(e.target.value)}
                    placeholder="e.g., Type your question..."
                  />
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Primary Color</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={formPrimaryColor}
                        onChange={(e) => setFormPrimaryColor(e.target.value)}
                        className="h-10 w-16 rounded border border-gray-300 cursor-pointer"
                      />
                      <Input
                        value={formPrimaryColor}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFormPrimaryColor(e.target.value)}
                        className="flex-1"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Position</label>
                    <select
                      value={formPosition}
                      onChange={(e) => setFormPosition(e.target.value as any)}
                      className="w-full rounded-lg border border-gray-300 px-3 py-2"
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
                    className="rounded border-gray-300"
                  />
                  <label htmlFor="editShowPoweredBy" className="text-sm text-gray-700">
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
            <div className="bg-white rounded-lg p-6 max-w-2xl w-full mx-4 max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between mb-4">
                <Heading level={3}>Embed {embedCode.widgetName}</Heading>
                <button onClick={() => setShowEmbedModal(false)} className="p-1 hover:bg-gray-100 rounded">
                  <XMarkIcon className="h-5 w-5" />
                </button>
              </div>

              {embedCode.apiKeys.length === 0 && (
                <div className="mb-4 p-4 bg-yellow-50 border border-yellow-200 rounded-lg">
                  <Text className="text-yellow-700">
                    <Strong>No API keys found.</Strong> Create an API key for this widget to enable public access.
                  </Text>
                </div>
              )}

              <div className="mb-4">
                <div className="flex border-b border-gray-200">
                  <button
                    className={`px-4 py-2 text-sm font-medium ${activeEmbedTab === 'script' ? 'text-blue-600 border-b-2 border-blue-600' : 'text-gray-500 hover:text-gray-700'}`}
                    onClick={() => setActiveEmbedTab('script')}
                  >
                    Script Tag
                  </button>
                  <button
                    className={`px-4 py-2 text-sm font-medium ${activeEmbedTab === 'react' ? 'text-blue-600 border-b-2 border-blue-600' : 'text-gray-500 hover:text-gray-700'}`}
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
                    <pre className="p-4 bg-gray-900 text-gray-100 rounded-lg overflow-x-auto text-sm">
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
                    <pre className="p-4 bg-gray-900 text-gray-100 rounded-lg overflow-x-auto text-sm">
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
                    <pre className="p-4 bg-gray-900 text-gray-100 rounded-lg overflow-x-auto text-sm">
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

        {/* Widgets Table */}
        <div className="bg-white rounded-lg border border-gray-200">
          {widgets.length === 0 ? (
            <div className="p-8 text-center">
              <ChatBubbleLeftRightIcon className="h-12 w-12 text-gray-400 mx-auto mb-4" />
              <Heading level={3}>No Widgets</Heading>
              <Text className="mt-2">Create your first widget to embed a chat interface on your website.</Text>
              <Button className="mt-4" onClick={() => { resetForm(); setShowCreateModal(true); }}>
                <PlusIcon className="h-4 w-4 mr-1" />
                Create Widget
              </Button>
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
                {widgets.map(widget => (
                  <TableRow key={widget.id}>
                    <TableCell>
                      <Strong>{widget.name}</Strong>
                      <div className="text-xs text-gray-500 font-mono">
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
                          className="p-1 hover:bg-gray-100 rounded"
                          title="Manage widget content"
                        >
                          <GlobeAltIcon className="h-4 w-4 text-green-500" />
                        </a>
                        <button
                          onClick={() => openEmbedModal(widget)}
                          className="p-1 hover:bg-gray-100 rounded"
                          title="Get embed code"
                        >
                          <CodeBracketIcon className="h-4 w-4 text-blue-500" />
                        </button>
                        <button
                          onClick={() => openEditModal(widget)}
                          className="p-1 hover:bg-gray-100 rounded"
                          title="Edit widget"
                        >
                          <PaintBrushIcon className="h-4 w-4 text-gray-500" />
                        </button>
                        <button
                          onClick={() => handleDeleteWidget(widget.id)}
                          className="p-1 hover:bg-gray-100 rounded"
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
      </div>
    </SidebarLayout>
  );
};

export default WidgetsPage;
