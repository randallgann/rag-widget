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
import {
  ArrowRightStartOnRectangleIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  Cog8ToothIcon,
  LightBulbIcon,
  ShieldCheckIcon,
  UserCircleIcon,
  KeyIcon,
  TrashIcon,
  PlusIcon,
  XMarkIcon,
  CheckIcon,
  ExclamationTriangleIcon,
  EyeIcon,
  EyeSlashIcon
} from '@heroicons/react/16/solid';
import {
  Cog6ToothIcon,
  HomeIcon,
  QuestionMarkCircleIcon,
  SparklesIcon,
} from '@heroicons/react/20/solid';

// Provider configurations
const AI_PROVIDERS = [
  {
    id: 'openai',
    name: 'OpenAI',
    description: 'GPT-4, GPT-4o, and GPT-3.5 models',
    color: 'bg-green-500',
    keyPrefix: 'sk-',
    placeholder: 'sk-proj-...',
    docsUrl: 'https://platform.openai.com/api-keys'
  },
  {
    id: 'google',
    name: 'Google AI',
    description: 'Gemini 1.5 Pro and Flash models',
    color: 'bg-blue-500',
    keyPrefix: 'AIza',
    placeholder: 'AIzaSy...',
    docsUrl: 'https://aistudio.google.com/apikey'
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    description: 'Claude 3.5 Sonnet, Opus, and Haiku models',
    color: 'bg-orange-500',
    keyPrefix: 'sk-ant-',
    placeholder: 'sk-ant-api03-...',
    docsUrl: 'https://console.anthropic.com/settings/keys'
  },
  {
    id: 'xai',
    name: 'xAI',
    description: 'Grok and Grok 2 models',
    color: 'bg-purple-500',
    keyPrefix: 'xai-',
    placeholder: 'xai-...',
    docsUrl: 'https://x.ai/api'
  }
];

interface ProviderStatus {
  hasKey: boolean;
  validationStatus: 'valid' | 'invalid' | 'pending' | 'expired';
  maskedKey?: string;
  keyId?: string;
  lastValidatedAt?: string;
}

interface UserApiKeysPageProps {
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

const UserApiKeysPage: React.FC<UserApiKeysPageProps> = ({ authenticatedFetch, user: initialUser }) => {
  const [user, setUser] = useState<UserProfileResponse['user'] | null>(initialUser || null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [providerStatuses, setProviderStatuses] = useState<Record<string, ProviderStatus>>({});

  // Modal state
  const [showAddModal, setShowAddModal] = useState(false);
  const [selectedProvider, setSelectedProvider] = useState<typeof AI_PROVIDERS[0] | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [isUpdating, setIsUpdating] = useState(false);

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

  // Fetch provider statuses
  const fetchProviderStatuses = async () => {
    try {
      const response = await authenticatedFetch('/api/user-keys/providers/status');
      if (!response.ok) {
        throw new Error('Failed to fetch provider statuses');
      }
      const data = await response.json();
      setProviderStatuses(data.data || {});
    } catch (err: any) {
      console.error('Error fetching provider statuses:', err);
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
        await fetchProviderStatuses();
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

  const handleAddKey = (provider: typeof AI_PROVIDERS[0]) => {
    const status = providerStatuses[provider.id];
    setSelectedProvider(provider);
    setApiKeyInput('');
    setShowApiKey(false);
    setModalError(null);
    setIsUpdating(status?.hasKey || false);
    setShowAddModal(true);
  };

  const handleSaveKey = async () => {
    if (!selectedProvider || !apiKeyInput.trim()) {
      setModalError('Please enter a valid API key');
      return;
    }

    setSaving(true);
    setModalError(null);

    try {
      // If updating, delete the old key first
      if (isUpdating) {
        const status = providerStatuses[selectedProvider.id];
        if (status?.keyId) {
          const deleteResponse = await authenticatedFetch(`/api/user-keys/${status.keyId}`, {
            method: 'DELETE'
          });

          if (!deleteResponse.ok) {
            const deleteData = await deleteResponse.json();
            throw new Error(deleteData.error || 'Failed to delete existing API key');
          }
        }
      }

      // Create the new key
      const response = await authenticatedFetch('/api/user-keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: selectedProvider.id,
          apiKey: apiKeyInput.trim()
        })
      });

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error || 'Failed to save API key');
      }

      setSuccess(`${selectedProvider.name} API key ${isUpdating ? 'updated' : 'saved'} successfully!`);
      setShowAddModal(false);
      setSelectedProvider(null);
      setApiKeyInput('');
      setIsUpdating(false);

      // Refresh statuses
      await fetchProviderStatuses();

      // Clear success message after 3 seconds
      setTimeout(() => setSuccess(null), 3000);
    } catch (err: any) {
      setModalError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteKey = async (providerId: string) => {
    const status = providerStatuses[providerId];
    if (!status?.keyId) {
      setError('No key found to delete');
      return;
    }

    if (!confirm('Are you sure you want to delete this API key? Models from this provider will no longer be available.')) {
      return;
    }

    try {
      const response = await authenticatedFetch(`/api/user-keys/${status.keyId}`, {
        method: 'DELETE'
      });

      if (!response.ok) {
        throw new Error('Failed to delete API key');
      }

      setSuccess('API key deleted successfully');
      await fetchProviderStatuses();

      // Clear success message after 3 seconds
      setTimeout(() => setSuccess(null), 3000);
    } catch (err: any) {
      setError(err.message);
    }
  };

  const getStatusBadge = (status: ProviderStatus | undefined) => {
    if (!status?.hasKey) {
      return <Badge color="zinc">Not configured</Badge>;
    }

    switch (status.validationStatus) {
      case 'valid':
        return <Badge color="green">Active</Badge>;
      case 'invalid':
        return <Badge color="red">Invalid</Badge>;
      case 'pending':
        return <Badge color="yellow">Pending</Badge>;
      case 'expired':
        return <Badge color="orange">Expired</Badge>;
      default:
        return <Badge color="zinc">Unknown</Badge>;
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
              <SidebarItem href="/api-keys">
                <KeyIcon />
                <SidebarLabel>Widget API Keys</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="/user-api-keys" current>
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
      <div className="max-w-4xl">
        <div className="mb-6">
          <Heading>AI Provider API Keys</Heading>
          <Text className="mt-1">
            Add your own API keys to use different AI models. Your keys are encrypted and stored securely.
          </Text>
        </div>

        {error && (
          <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded-lg flex items-center">
            <ExclamationTriangleIcon className="h-5 w-5 text-red-500 mr-2" />
            <Text className="text-red-700">{error}</Text>
            <button onClick={() => setError(null)} className="ml-auto p-1 hover:bg-red-100 rounded">
              <XMarkIcon className="h-4 w-4 text-red-500" />
            </button>
          </div>
        )}

        {success && (
          <div className="mb-4 p-4 bg-green-50 border border-green-200 rounded-lg flex items-center">
            <CheckIcon className="h-5 w-5 text-green-500 mr-2" />
            <Text className="text-green-700">{success}</Text>
            <button onClick={() => setSuccess(null)} className="ml-auto p-1 hover:bg-green-100 rounded">
              <XMarkIcon className="h-4 w-4 text-green-500" />
            </button>
          </div>
        )}

        {/* Provider Cards */}
        <div className="grid gap-4 md:grid-cols-2">
          {AI_PROVIDERS.map(provider => {
            const status = providerStatuses[provider.id];

            return (
              <div
                key={provider.id}
                className="bg-white rounded-lg border border-gray-200 p-6 hover:shadow-md transition-shadow"
              >
                <div className="flex items-start justify-between mb-4">
                  <div className="flex items-center">
                    <div className={`w-10 h-10 rounded-lg ${provider.color} flex items-center justify-center mr-3`}>
                      <KeyIcon className="h-5 w-5 text-white" />
                    </div>
                    <div>
                      <Heading level={3} className="text-lg">{provider.name}</Heading>
                      <Text className="text-sm text-gray-500">{provider.description}</Text>
                    </div>
                  </div>
                  {getStatusBadge(status)}
                </div>

                {status?.hasKey && status?.maskedKey && (
                  <div className="mb-4 p-3 bg-gray-50 rounded-lg">
                    <div className="flex items-center justify-between">
                      <Text className="font-mono text-sm">{status.maskedKey}</Text>
                      <button
                        onClick={() => handleDeleteKey(provider.id)}
                        className="p-1 hover:bg-gray-200 rounded text-red-500"
                        title="Delete key"
                      >
                        <TrashIcon className="h-4 w-4" />
                      </button>
                    </div>
                    {status.lastValidatedAt && (
                      <Text className="text-xs text-gray-400 mt-1">
                        Last validated: {new Date(status.lastValidatedAt).toLocaleString()}
                      </Text>
                    )}
                  </div>
                )}

                <div className="flex items-center justify-between">
                  <a
                    href={provider.docsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-sm text-blue-600 hover:underline"
                  >
                    Get API key
                  </a>

                  {status?.hasKey ? (
                    <Button outline onClick={() => handleAddKey(provider)}>
                      Update Key
                    </Button>
                  ) : (
                    <Button onClick={() => handleAddKey(provider)}>
                      <PlusIcon className="h-4 w-4 mr-1" />
                      Add Key
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Info Box */}
        <div className="mt-6 p-4 bg-blue-50 border border-blue-200 rounded-lg">
          <div className="flex items-start">
            <ShieldCheckIcon className="h-5 w-5 text-blue-500 mr-2 mt-0.5" />
            <div>
              <Strong className="text-blue-900">Security Note</Strong>
              <Text className="text-sm text-blue-800 mt-1">
                Your API keys are encrypted using AES-256-GCM before being stored.
                Keys are only decrypted when needed to make API calls and are never exposed in logs or responses.
              </Text>
            </div>
          </div>
        </div>
      </div>

      {/* Add/Update Key Modal */}
      {showAddModal && selectedProvider && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 max-w-md w-full mx-4">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center">
                <div className={`w-8 h-8 rounded-lg ${selectedProvider.color} flex items-center justify-center mr-3`}>
                  <KeyIcon className="h-4 w-4 text-white" />
                </div>
                <Heading level={3}>
                  {providerStatuses[selectedProvider.id]?.hasKey ? 'Update' : 'Add'} {selectedProvider.name} Key
                </Heading>
              </div>
              <button onClick={() => setShowAddModal(false)} className="p-1 hover:bg-gray-100 rounded">
                <XMarkIcon className="h-5 w-5" />
              </button>
            </div>

            {modalError && (
              <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg flex items-start">
                <ExclamationTriangleIcon className="h-5 w-5 text-red-500 mr-2 flex-shrink-0 mt-0.5" />
                <div className="flex-1">
                  <Text className="text-red-700 text-sm">{modalError}</Text>
                </div>
                <button onClick={() => setModalError(null)} className="p-1 hover:bg-red-100 rounded ml-2">
                  <XMarkIcon className="h-4 w-4 text-red-500" />
                </button>
              </div>
            )}

            <div className="mb-4">
              <label className="block text-sm font-medium text-gray-700 mb-1">API Key</label>
              <div className="relative">
                <Input
                  type={showApiKey ? 'text' : 'password'}
                  value={apiKeyInput}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setApiKeyInput(e.target.value)}
                  placeholder={selectedProvider.placeholder}
                  className="pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowApiKey(!showApiKey)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 hover:bg-gray-100 rounded"
                >
                  {showApiKey ? (
                    <EyeSlashIcon className="h-4 w-4 text-gray-500" />
                  ) : (
                    <EyeIcon className="h-4 w-4 text-gray-500" />
                  )}
                </button>
              </div>
              <Text className="text-sm text-gray-500 mt-1">
                Get your API key from{' '}
                <a
                  href={selectedProvider.docsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-600 hover:underline"
                >
                  {selectedProvider.name}'s dashboard
                </a>
              </Text>
            </div>

            <div className="flex justify-end gap-2">
              <Button outline onClick={() => { setShowAddModal(false); setModalError(null); setIsUpdating(false); }}>Cancel</Button>
              <Button onClick={handleSaveKey} disabled={saving || !apiKeyInput.trim()}>
                {saving ? (isUpdating ? 'Updating...' : 'Saving...') : (isUpdating ? 'Update Key' : 'Save Key')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </SidebarLayout>
  );
};

export default UserApiKeysPage;
