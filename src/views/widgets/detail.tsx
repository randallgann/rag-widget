import React, { useState, useEffect } from 'react';
import { useParams, useHistory } from 'react-router-dom';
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
import { Text } from '../../components/text';
import { Badge } from '../../components/badge';
import { Button } from '../../components/button';
import { Input } from '../../components/input';
import { UrlManager } from './components/UrlManager';
import { ContentManager } from './components/ContentManager';
import {
  ArrowRightStartOnRectangleIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  Cog8ToothIcon,
  LightBulbIcon,
  ShieldCheckIcon,
  UserCircleIcon,
  KeyIcon,
  ArrowLeftIcon,
  ChatBubbleLeftRightIcon,
  GlobeAltIcon,
  Cog6ToothIcon as CogIcon,
  CodeBracketIcon,
  DocumentDuplicateIcon,
  ClipboardDocumentIcon,
  CheckIcon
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
  qdrantCollectionName?: string;
  channel?: {
    id: string;
    name: string;
  };
  contentSources?: any[];
  createdAt: string;
}

interface WidgetDetailPageProps {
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

const WidgetDetailPage: React.FC<WidgetDetailPageProps> = ({ authenticatedFetch, user: initialUser }) => {
  const { widgetId } = useParams<{ widgetId: string }>();
  const history = useHistory();
  const [user, setUser] = useState<UserProfileResponse['user'] | null>(initialUser || null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [widget, setWidget] = useState<WidgetData | null>(null);
  const [activeTab, setActiveTab] = useState<'content' | 'urls' | 'settings' | 'embed'>('content');
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [embedCode, setEmbedCode] = useState<any>(null);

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

  // Fetch widget details - try widget-centric API first, then fall back
  const fetchWidget = async () => {
    try {
      // Try widget-centric API first (for new widgets with content sources)
      let response = await authenticatedFetch(`/api/widgets/centric/${widgetId}`);

      if (response.ok) {
        const data = await response.json();
        setWidget(data.data?.widget || null);
        return;
      }

      // Fall back to regular API (for legacy channel-based widgets)
      response = await authenticatedFetch(`/api/widgets/${widgetId}`);
      if (!response.ok) {
        throw new Error('Failed to fetch widget');
      }
      const data = await response.json();
      setWidget(data.data?.widget || null);
    } catch (err: any) {
      console.error('Error fetching widget:', err);
      setError(err.message);
    }
  };

  // Fetch embed code
  const fetchEmbedCode = async () => {
    try {
      const response = await authenticatedFetch(`/api/widgets/${widgetId}/embed-code`);
      if (!response.ok) {
        throw new Error('Failed to get embed code');
      }
      const data = await response.json();
      setEmbedCode(data.data);
    } catch (err: any) {
      console.error('Error fetching embed code:', err);
    }
  };

  // Copy to clipboard helper
  const copyToClipboard = async (text: string, field: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 2000);
    } catch (err) {
      console.error('Failed to copy:', err);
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
        await Promise.all([fetchWidget(), fetchEmbedCode()]);
      } catch (err: any) {
        setError(err.message);
      } finally {
        setLoading(false);
      }
    };
    initialize();
  }, [widgetId]);

  const handleLogout = async () => {
    await handleLogoutUtil(authenticatedFetch);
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
          <p>Failed to load user data. Please refresh the page.</p>
        </div>
      </div>
    );
  }

  if (!widget) {
    return (
      <div className="flex items-center justify-center h-screen">
        <div className="text-center">
          <p className="text-gray-600">Widget not found</p>
          <Button className="mt-4" onClick={() => history.push('/widgets')}>
            Back to Widgets
          </Button>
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
        {/* Back button and header */}
        <div className="flex items-center gap-4 mb-6">
          <button
            onClick={() => history.push('/widgets')}
            className="p-2 hover:bg-gray-100 rounded-lg"
          >
            <ArrowLeftIcon className="h-5 w-5 text-gray-500" />
          </button>
          <div className="flex-1">
            <div className="flex items-center gap-3">
              <Heading>{widget.name}</Heading>
              <Badge color={widget.status === 'active' ? 'green' : widget.status === 'inactive' ? 'red' : 'yellow'}>
                {widget.status}
              </Badge>
              {widget.kernelStatus && (
                <Badge color={widget.kernelStatus === 'created' ? 'green' : widget.kernelStatus === 'failed' ? 'red' : 'yellow'}>
                  Kernel: {widget.kernelStatus}
                </Badge>
              )}
            </div>
            <Text className="text-gray-500">
              {widget.channel?.name ? `Channel: ${widget.channel.name}` : 'Widget-centric mode'}
              {widget.slug && <span className="ml-2 text-xs font-mono">({widget.slug})</span>}
            </Text>
          </div>
        </div>

        {/* Error display */}
        {error && (
          <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded-lg">
            <Text className="text-red-700">{error}</Text>
          </div>
        )}

        {/* Tabs */}
        <div className="border-b border-gray-200 mb-6">
          <nav className="flex gap-6">
            <button
              onClick={() => setActiveTab('content')}
              className={`py-3 px-1 border-b-2 font-medium text-sm flex items-center gap-2 ${
                activeTab === 'content'
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
              }`}
            >
              <DocumentDuplicateIcon className="h-4 w-4" />
              Content
            </button>
            <button
              onClick={() => setActiveTab('urls')}
              className={`py-3 px-1 border-b-2 font-medium text-sm flex items-center gap-2 ${
                activeTab === 'urls'
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
              }`}
            >
              <GlobeAltIcon className="h-4 w-4" />
              URLs (Legacy)
            </button>
            <button
              onClick={() => setActiveTab('settings')}
              className={`py-3 px-1 border-b-2 font-medium text-sm flex items-center gap-2 ${
                activeTab === 'settings'
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
              }`}
            >
              <CogIcon className="h-4 w-4" />
              Settings
            </button>
            <button
              onClick={() => setActiveTab('embed')}
              className={`py-3 px-1 border-b-2 font-medium text-sm flex items-center gap-2 ${
                activeTab === 'embed'
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
              }`}
            >
              <CodeBracketIcon className="h-4 w-4" />
              Embed Code
            </button>
          </nav>
        </div>

        {/* Tab content */}
        <div className="pb-8">
          {activeTab === 'content' && (
            <ContentManager
              widgetId={widgetId}
              authenticatedFetch={authenticatedFetch}
            />
          )}

          {activeTab === 'urls' && (
            <div>
              <div className="mb-4 p-3 bg-yellow-50 border border-yellow-200 rounded-lg">
                <Text className="text-yellow-700 text-sm">
                  This is the legacy URL management tab. Use the "Content" tab for the new unified content management experience.
                </Text>
              </div>
              <UrlManager
                widgetId={widgetId}
                authenticatedFetch={authenticatedFetch}
              />
            </div>
          )}

          {activeTab === 'settings' && (
            <div className="bg-white rounded-lg border border-gray-200 p-6">
              <Heading level={3} className="mb-4">Widget Settings</Heading>
              <div className="space-y-4">
                <div>
                  <Text className="font-medium">Name</Text>
                  <Text className="text-gray-600">{widget.name}</Text>
                </div>
                {widget.slug && (
                  <div>
                    <Text className="font-medium">Slug</Text>
                    <Text className="text-gray-600 font-mono">{widget.slug}</Text>
                  </div>
                )}
                <div>
                  <Text className="font-medium">Greeting</Text>
                  <Text className="text-gray-600">{widget.config?.greeting || 'Default greeting'}</Text>
                </div>
                <div>
                  <Text className="font-medium">Placeholder</Text>
                  <Text className="text-gray-600">{widget.config?.placeholder || 'Default placeholder'}</Text>
                </div>
                <div className="flex items-center gap-4">
                  <div>
                    <Text className="font-medium">Primary Color</Text>
                    <div className="flex items-center gap-2 mt-1">
                      <div
                        className="w-6 h-6 rounded border border-gray-300"
                        style={{ backgroundColor: widget.branding?.primaryColor || '#3B82F6' }}
                      />
                      <Text className="text-gray-600">{widget.branding?.primaryColor || '#3B82F6'}</Text>
                    </div>
                  </div>
                  <div>
                    <Text className="font-medium">Position</Text>
                    <Text className="text-gray-600 mt-1">{widget.branding?.position || 'bottom-right'}</Text>
                  </div>
                </div>
                <div>
                  <Text className="font-medium">Show Powered By</Text>
                  <Text className="text-gray-600">{widget.showPoweredBy ? 'Yes' : 'No'}</Text>
                </div>
                {widget.qdrantCollectionName && (
                  <div>
                    <Text className="font-medium">Qdrant Collection</Text>
                    <Text className="text-gray-600 font-mono text-sm">{widget.qdrantCollectionName}</Text>
                  </div>
                )}
              </div>
              <div className="mt-6">
                <Button onClick={() => history.push('/widgets')}>
                  Edit in Widget List
                </Button>
              </div>
            </div>
          )}

          {activeTab === 'embed' && (
            <div className="bg-white rounded-lg border border-gray-200 p-6">
              <Heading level={3} className="mb-4">Embed Code</Heading>

              {embedCode?.apiKeys?.length === 0 && (
                <div className="mb-4 p-4 bg-yellow-50 border border-yellow-200 rounded-lg">
                  <Text className="text-yellow-700">
                    No API keys found. Create an API key for this widget to enable public access.
                  </Text>
                </div>
              )}

              {embedCode?.embedCode?.scriptTag ? (
                <div className="space-y-6">
                  {/* Script Tag */}
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <Text className="font-medium">Script Tag (add to your website)</Text>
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

                  {/* React / npm */}
                  {embedCode.embedCode.npmInstall && (
                    <div>
                      <Text className="font-medium mb-2">React / npm</Text>
                      <div className="mb-2">
                        <div className="flex items-center justify-between mb-1">
                          <Text className="text-sm text-gray-500">Install package:</Text>
                          <button
                            onClick={() => copyToClipboard(embedCode.embedCode.npmInstall, 'npm')}
                            className="flex items-center gap-1 text-xs text-blue-600 hover:text-blue-800"
                          >
                            {copiedField === 'npm' ? 'Copied!' : 'Copy'}
                          </button>
                        </div>
                        <pre className="p-3 bg-gray-900 text-gray-100 rounded-lg overflow-x-auto text-sm">
                          {embedCode.embedCode.npmInstall}
                        </pre>
                      </div>
                      {embedCode.embedCode.react && (
                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <Text className="text-sm text-gray-500">Component usage:</Text>
                            <button
                              onClick={() => copyToClipboard(embedCode.embedCode.react, 'react')}
                              className="flex items-center gap-1 text-xs text-blue-600 hover:text-blue-800"
                            >
                              {copiedField === 'react' ? 'Copied!' : 'Copy'}
                            </button>
                          </div>
                          <pre className="p-3 bg-gray-900 text-gray-100 rounded-lg overflow-x-auto text-sm">
                            {embedCode.embedCode.react}
                          </pre>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-center py-8">
                  <Text className="text-gray-500">
                    Unable to load embed code. Please try refreshing the page.
                  </Text>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </SidebarLayout>
  );
};

export default WidgetDetailPage;
