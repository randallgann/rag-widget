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
  ArrowPathIcon,
  PlusIcon,
  XMarkIcon,
  CheckIcon,
  ExclamationTriangleIcon
} from '@heroicons/react/16/solid';
import {
  Cog6ToothIcon,
  HomeIcon,
  QuestionMarkCircleIcon,
  SparklesIcon,
} from '@heroicons/react/20/solid';

interface ApiKeyData {
  id: string;
  keyPrefix: string;
  name: string;
  allowedDomains: string[];
  rateLimitPerMinute: number;
  tokenLimitDaily: number;
  isActive: boolean;
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  widget?: {
    id: string;
    name: string;
    channelId: string;
  };
}

interface WidgetData {
  id: string;
  name: string;
  channelId: string;
  status: string;
}

interface ApiKeysPageProps {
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
  )
}

const formatDate = (dateString: string | null): string => {
  if (!dateString) return 'Never';
  try {
    return new Date(dateString).toLocaleString();
  } catch {
    return 'Invalid date';
  }
};

const ApiKeysPage: React.FC<ApiKeysPageProps> = ({ authenticatedFetch, user: initialUser }) => {
  const [user, setUser] = useState<UserProfileResponse['user'] | null>(initialUser || null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [apiKeys, setApiKeys] = useState<ApiKeyData[]>([]);
  const [widgets, setWidgets] = useState<WidgetData[]>([]);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newKeyRevealed, setNewKeyRevealed] = useState<string | null>(null);
  const [copiedKeyId, setCopiedKeyId] = useState<string | null>(null);

  // Form state for creating new key
  const [newKeyName, setNewKeyName] = useState('');
  const [selectedWidgetId, setSelectedWidgetId] = useState('');
  const [allowedDomains, setAllowedDomains] = useState('');
  const [rateLimitPerMinute, setRateLimitPerMinute] = useState(100);
  const [tokenLimitDaily, setTokenLimitDaily] = useState(10000);
  const [creating, setCreating] = useState(false);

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

  // Fetch API keys
  const fetchApiKeys = async () => {
    try {
      const response = await authenticatedFetch('/api/api-keys');
      if (!response.ok) {
        throw new Error('Failed to fetch API keys');
      }
      const data = await response.json();
      setApiKeys(data.data?.apiKeys || []);
    } catch (err: any) {
      console.error('Error fetching API keys:', err);
      setError(err.message);
    }
  };

  // Fetch widgets for the dropdown
  const fetchWidgets = async () => {
    try {
      const response = await authenticatedFetch('/api/widgets');
      if (!response.ok) {
        throw new Error('Failed to fetch widgets');
      }
      const data = await response.json();
      setWidgets(data.data?.widgets || []);
    } catch (err: any) {
      console.error('Error fetching widgets:', err);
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
        await Promise.all([fetchApiKeys(), fetchWidgets()]);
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

  const handleCreateKey = async () => {
    if (!newKeyName.trim() || !selectedWidgetId) {
      setError('Please provide a name and select a widget');
      return;
    }

    setCreating(true);
    setError(null);

    try {
      const response = await authenticatedFetch(`/api/widgets/${selectedWidgetId}/api-keys`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newKeyName.trim(),
          allowedDomains: allowedDomains.split(',').map(d => d.trim()).filter(Boolean),
          rateLimitPerMinute,
          tokenLimitDaily
        })
      });

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.message || 'Failed to create API key');
      }

      const data = await response.json();

      // Show the new key to the user
      setNewKeyRevealed(data.data.key);

      // Reset form
      setNewKeyName('');
      setSelectedWidgetId('');
      setAllowedDomains('');
      setRateLimitPerMinute(100);
      setTokenLimitDaily(10000);

      // Refresh the list
      await fetchApiKeys();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setCreating(false);
    }
  };

  const handleRevokeKey = async (keyId: string) => {
    if (!confirm('Are you sure you want to revoke this API key? This cannot be undone.')) {
      return;
    }

    try {
      const response = await authenticatedFetch(`/api/api-keys/${keyId}/revoke`, {
        method: 'POST'
      });

      if (!response.ok) {
        throw new Error('Failed to revoke API key');
      }

      await fetchApiKeys();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleRegenerateKey = async (keyId: string) => {
    if (!confirm('Are you sure you want to regenerate this API key? The old key will stop working immediately.')) {
      return;
    }

    try {
      const response = await authenticatedFetch(`/api/api-keys/${keyId}/regenerate`, {
        method: 'POST'
      });

      if (!response.ok) {
        throw new Error('Failed to regenerate API key');
      }

      const data = await response.json();
      setNewKeyRevealed(data.data.key);
      await fetchApiKeys();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleDeleteKey = async (keyId: string) => {
    if (!confirm('Are you sure you want to permanently delete this API key?')) {
      return;
    }

    try {
      const response = await authenticatedFetch(`/api/api-keys/${keyId}`, {
        method: 'DELETE'
      });

      if (!response.ok) {
        throw new Error('Failed to delete API key');
      }

      await fetchApiKeys();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const copyToClipboard = async (text: string, keyId?: string) => {
    try {
      await navigator.clipboard.writeText(text);
      if (keyId) {
        setCopiedKeyId(keyId);
        setTimeout(() => setCopiedKeyId(null), 2000);
      }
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
              <SidebarItem href="/channels">
                <SparklesIcon />
                <SidebarLabel>Channels</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="/api-keys" current>
                <KeyIcon />
                <SidebarLabel>Widget API Keys</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="/user-api-keys">
                <KeyIcon />
                <SidebarLabel>AI Provider Keys</SidebarLabel>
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
            <Heading>API Keys</Heading>
            <Text className="mt-1">Manage API keys for your widgets to enable public access.</Text>
          </div>
          <Button onClick={() => setShowCreateModal(true)}>
            <PlusIcon className="h-4 w-4 mr-1" />
            Create API Key
          </Button>
        </div>

        {error && (
          <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded-lg">
            <Text className="text-red-700">{error}</Text>
          </div>
        )}

        {/* New Key Revealed Modal */}
        {newKeyRevealed && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
            <div className="bg-white rounded-lg p-6 max-w-lg w-full mx-4">
              <div className="flex items-center mb-4">
                <CheckIcon className="h-6 w-6 text-green-500 mr-2" />
                <Heading level={3}>API Key Created</Heading>
              </div>
              <div className="mb-4">
                <Text className="mb-2">
                  <Strong>Copy this key now</Strong> - it will not be shown again:
                </Text>
                <div className="flex items-center gap-2 p-3 bg-gray-100 rounded-lg font-mono text-sm break-all">
                  {newKeyRevealed}
                  <button
                    onClick={() => copyToClipboard(newKeyRevealed)}
                    className="ml-auto p-1 hover:bg-gray-200 rounded"
                    title="Copy to clipboard"
                  >
                    <ClipboardDocumentIcon className="h-5 w-5 text-gray-600" />
                  </button>
                </div>
              </div>
              <div className="flex justify-end">
                <Button onClick={() => setNewKeyRevealed(null)}>Done</Button>
              </div>
            </div>
          </div>
        )}

        {/* Create Key Modal */}
        {showCreateModal && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
            <div className="bg-white rounded-lg p-6 max-w-lg w-full mx-4">
              <div className="flex items-center justify-between mb-4">
                <Heading level={3}>Create API Key</Heading>
                <button onClick={() => setShowCreateModal(false)} className="p-1 hover:bg-gray-100 rounded">
                  <XMarkIcon className="h-5 w-5" />
                </button>
              </div>

              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Name</label>
                  <Input
                    value={newKeyName}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewKeyName(e.target.value)}
                    placeholder="e.g., Production Key"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Widget</label>
                  <select
                    value={selectedWidgetId}
                    onChange={(e) => setSelectedWidgetId(e.target.value)}
                    className="w-full rounded-lg border border-gray-300 px-3 py-2"
                  >
                    <option value="">Select a widget...</option>
                    {widgets.map(widget => (
                      <option key={widget.id} value={widget.id}>{widget.name}</option>
                    ))}
                  </select>
                  {widgets.length === 0 && (
                    <Text className="text-sm text-gray-500 mt-1">
                      No widgets found. Create a widget first.
                    </Text>
                  )}
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Allowed Domains (comma-separated)
                  </label>
                  <Input
                    value={allowedDomains}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setAllowedDomains(e.target.value)}
                    placeholder="e.g., example.com, *.mysite.org"
                  />
                  <Text className="text-sm text-gray-500 mt-1">
                    Leave empty to allow all domains. Use *.domain.com for wildcards.
                  </Text>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Rate Limit (per minute)
                    </label>
                    <Input
                      type="number"
                      value={rateLimitPerMinute}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) => setRateLimitPerMinute(parseInt(e.target.value) || 100)}
                      min={1}
                      max={1000}
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Daily Token Limit
                    </label>
                    <Input
                      type="number"
                      value={tokenLimitDaily}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) => setTokenLimitDaily(parseInt(e.target.value) || 10000)}
                      min={100}
                    />
                  </div>
                </div>
              </div>

              <div className="flex justify-end gap-2 mt-6">
                <Button outline onClick={() => setShowCreateModal(false)}>Cancel</Button>
                <Button onClick={handleCreateKey} disabled={creating || !newKeyName || !selectedWidgetId}>
                  {creating ? 'Creating...' : 'Create Key'}
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* API Keys Table */}
        <div className="bg-white rounded-lg border border-gray-200">
          {apiKeys.length === 0 ? (
            <div className="p-8 text-center">
              <KeyIcon className="h-12 w-12 text-gray-400 mx-auto mb-4" />
              <Heading level={3}>No API Keys</Heading>
              <Text className="mt-2">Create your first API key to enable widget access.</Text>
              <Button className="mt-4" onClick={() => setShowCreateModal(true)}>
                <PlusIcon className="h-4 w-4 mr-1" />
                Create API Key
              </Button>
            </div>
          ) : (
            <Table>
              <TableHead>
                <TableRow>
                  <TableHeader>Name</TableHeader>
                  <TableHeader>Key</TableHeader>
                  <TableHeader>Widget</TableHeader>
                  <TableHeader>Status</TableHeader>
                  <TableHeader>Last Used</TableHeader>
                  <TableHeader>Actions</TableHeader>
                </TableRow>
              </TableHead>
              <TableBody>
                {apiKeys.map(key => (
                  <TableRow key={key.id}>
                    <TableCell>
                      <Strong>{key.name}</Strong>
                      <div className="text-xs text-gray-500">
                        {key.allowedDomains.length > 0
                          ? key.allowedDomains.join(', ')
                          : 'All domains'}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1 font-mono text-sm">
                        {key.keyPrefix}
                        <button
                          onClick={() => copyToClipboard(key.keyPrefix, key.id)}
                          className="p-1 hover:bg-gray-100 rounded"
                          title="Copy key prefix"
                        >
                          {copiedKeyId === key.id ? (
                            <CheckIcon className="h-4 w-4 text-green-500" />
                          ) : (
                            <ClipboardDocumentIcon className="h-4 w-4 text-gray-400" />
                          )}
                        </button>
                      </div>
                    </TableCell>
                    <TableCell>
                      {key.widget?.name || 'Unknown'}
                    </TableCell>
                    <TableCell>
                      <Badge color={key.isActive ? 'green' : 'red'}>
                        {key.isActive ? 'Active' : 'Revoked'}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <Text className="text-sm">{formatDate(key.lastUsedAt)}</Text>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => handleRegenerateKey(key.id)}
                          className="p-1 hover:bg-gray-100 rounded"
                          title="Regenerate key"
                        >
                          <ArrowPathIcon className="h-4 w-4 text-gray-500" />
                        </button>
                        {key.isActive && (
                          <button
                            onClick={() => handleRevokeKey(key.id)}
                            className="p-1 hover:bg-gray-100 rounded"
                            title="Revoke key"
                          >
                            <XMarkIcon className="h-4 w-4 text-orange-500" />
                          </button>
                        )}
                        <button
                          onClick={() => handleDeleteKey(key.id)}
                          className="p-1 hover:bg-gray-100 rounded"
                          title="Delete key"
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

export default ApiKeysPage;
