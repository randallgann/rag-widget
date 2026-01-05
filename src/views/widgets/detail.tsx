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
import { Text, Strong } from '../../components/text';
import { Badge } from '../../components/badge';
import { Button } from '../../components/button';
import { UrlManager } from './components/UrlManager';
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
  CodeBracketIcon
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
  channelId: string;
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
  channel?: {
    id: string;
    name: string;
  };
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
  const [activeTab, setActiveTab] = useState<'urls' | 'settings' | 'embed'>('urls');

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

  // Fetch widget details
  const fetchWidget = async () => {
    try {
      const response = await authenticatedFetch(`/api/widgets/${widgetId}`);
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

  useEffect(() => {
    const initialize = async () => {
      setLoading(true);
      try {
        if (!user) {
          const userData = await fetchUserProfile();
          setUser(userData);
        }
        await fetchWidget();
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
              <SidebarItem href="/channels">
                <SparklesIcon />
                <SidebarLabel>Channels</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="/widgets" current>
                <ChatBubbleLeftRightIcon />
                <SidebarLabel>Widgets</SidebarLabel>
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
            </div>
            <Text className="text-gray-500">
              Channel: {widget.channel?.name || 'Unknown'}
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
              onClick={() => setActiveTab('urls')}
              className={`py-3 px-1 border-b-2 font-medium text-sm flex items-center gap-2 ${
                activeTab === 'urls'
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
              }`}
            >
              <GlobeAltIcon className="h-4 w-4" />
              URL Content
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
          {activeTab === 'urls' && (
            <UrlManager
              widgetId={widgetId}
              authenticatedFetch={authenticatedFetch}
            />
          )}

          {activeTab === 'settings' && (
            <div className="bg-white rounded-lg border border-gray-200 p-6">
              <Heading level={3} className="mb-4">Widget Settings</Heading>
              <div className="space-y-4">
                <div>
                  <Text className="font-medium">Name</Text>
                  <Text className="text-gray-600">{widget.name}</Text>
                </div>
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
              <Text className="text-gray-600 mb-4">
                Get the embed code from the Widgets list page.
              </Text>
              <Button onClick={() => history.push('/widgets')}>
                View Embed Code
              </Button>
            </div>
          )}
        </div>
      </div>
    </SidebarLayout>
  );
};

export default WidgetDetailPage;
