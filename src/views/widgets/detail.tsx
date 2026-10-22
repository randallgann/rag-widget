import React, { useState, useEffect } from 'react';
import { useParams, useHistory } from 'react-router-dom';
import { createLogger } from '../../utils/logger';
import { UserProfileResponse } from '../../types/api';
import { Heading } from '../../components/heading';
import { Text } from '../../components/text';
import { Badge } from '../../components/badge';
import { WidgetPausedBadge, WidgetSpending, useWidgetBilling } from './components/WidgetSpending';
import { Button } from '../../components/button';
import { ModelSelector } from '../../components/model-selector';
import { SystemDescriptionSettings } from '../../components/system-description-settings';
import { USPSettings } from '../../components/usp-settings';
import { HomeViewSettings } from '../../components/home-view-settings';
import { ContentManager } from './components/ContentManager';
import { WidgetChatHistory } from './components/WidgetChatHistory';
import { WidgetChatInterface } from './components/WidgetChatInterface';
import { GuardrailSettings } from './components/GuardrailSettings';
import { GuardrailAnalytics } from './components/GuardrailAnalytics';
import { EvalTab } from './components/EvalTab';
import WidgetApiKeys from './components/WidgetApiKeys';
import ProgrammaticApiKeys from './components/ProgrammaticApiKeys';
import ChannelPersonaSettings from './components/ChannelPersonaSettings';
import {
  ArrowLeftIcon,
  BeakerIcon,
  Cog6ToothIcon as CogIcon,
  CodeBracketIcon,
  CommandLineIcon,
  DocumentDuplicateIcon,
  ClipboardDocumentIcon,
  CheckIcon,
  ChatBubbleLeftRightIcon,
  ClockIcon,
  ShieldCheckIcon,
  KeyIcon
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

const logger = createLogger('WIDGET_DETAIL');

const WidgetDetailPage: React.FC<WidgetDetailPageProps> = ({ authenticatedFetch, user: initialUser }) => {
  const { widgetId } = useParams<{ widgetId: string }>();
  const history = useHistory();
  const [user, setUser] = useState<UserProfileResponse['user'] | null>(initialUser || null);
  // Issue #34 D6: what this widget spends of the owner's balance, and whether it is paused.
  const { billing, setBilling } = useWidgetBilling(widgetId, authenticatedFetch);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [widget, setWidget] = useState<WidgetData | null>(null);
  const [activeTab, setActiveTab] = useState<'content' | 'chat' | 'history' | 'guardrails' | 'eval' | 'apiKeys' | 'programmatic' | 'settings' | 'embed'>('content');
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
      logger.error('Error fetching widget', err);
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
      logger.error('Error fetching embed code', err);
    }
  };

  // Copy to clipboard helper
  const copyToClipboard = async (text: string, field: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 2000);
    } catch (err) {
      logger.error('Failed to copy', err);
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
          <p>Failed to load user data. Please refresh the page.</p>
        </div>
      </div>
    );
  }

  if (!widget) {
    return (
      <div className="flex items-center justify-center h-screen">
        <div className="text-center">
          <p className="text-gray-600 dark:text-gray-400">Widget not found</p>
          <Button className="mt-4" onClick={() => history.push('/widgets')}>
            Back to Widgets
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-6xl">
        {/* Back button and header */}
        <div className="flex items-center gap-4 mb-6">
          <button
            onClick={() => history.push('/widgets')}
            className="p-2 hover:bg-gray-100 dark:hover:bg-zinc-800 rounded-lg"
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
              <WidgetPausedBadge billing={billing} />
            </div>
            <Text className="text-gray-500">
              {widget.channel?.name ? `Channel: ${widget.channel.name}` : 'Widget-centric mode'}
              {widget.slug && <span className="ml-2 text-xs font-mono">({widget.slug})</span>}
            </Text>
          </div>
        </div>

        {/* Error display */}
        {error && (
          <div className="mb-4 p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
            <Text className="text-red-700 dark:text-red-400">{error}</Text>
          </div>
        )}

        {/* Tabs */}
        <div className="border-b border-gray-200 dark:border-zinc-700 mb-6">
          <nav className="flex gap-6">
            <button
              onClick={() => setActiveTab('content')}
              className={`py-3 px-1 border-b-2 font-medium text-sm flex items-center gap-2 ${
                activeTab === 'content'
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-zinc-300 hover:border-gray-300'
              }`}
            >
              <DocumentDuplicateIcon className="h-4 w-4" />
              Content
            </button>
            <button
              onClick={() => setActiveTab('chat')}
              className={`py-3 px-1 border-b-2 font-medium text-sm flex items-center gap-2 ${
                activeTab === 'chat'
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-zinc-300 hover:border-gray-300'
              }`}
            >
              <ChatBubbleLeftRightIcon className="h-4 w-4" />
              Test Chat
            </button>
            <button
              onClick={() => setActiveTab('history')}
              className={`py-3 px-1 border-b-2 font-medium text-sm flex items-center gap-2 ${
                activeTab === 'history'
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-zinc-300 hover:border-gray-300'
              }`}
            >
              <ClockIcon className="h-4 w-4" />
              Chat History
            </button>
            <button
              onClick={() => setActiveTab('guardrails')}
              className={`py-3 px-1 border-b-2 font-medium text-sm flex items-center gap-2 ${
                activeTab === 'guardrails'
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-zinc-300 hover:border-gray-300'
              }`}
            >
              <ShieldCheckIcon className="h-4 w-4" />
              Guardrails
            </button>
            <button
              onClick={() => setActiveTab('eval')}
              className={`py-3 px-1 border-b-2 font-medium text-sm flex items-center gap-2 ${
                activeTab === 'eval'
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-zinc-300 hover:border-gray-300'
              }`}
            >
              <BeakerIcon className="h-4 w-4" />
              Eval
            </button>
            <button
              onClick={() => setActiveTab('apiKeys')}
              className={`py-3 px-1 border-b-2 font-medium text-sm flex items-center gap-2 ${
                activeTab === 'apiKeys'
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-zinc-300 hover:border-gray-300'
              }`}
            >
              <KeyIcon className="h-4 w-4" />
              API Keys
            </button>
            <button
              onClick={() => setActiveTab('programmatic')}
              className={`py-3 px-1 border-b-2 font-medium text-sm flex items-center gap-2 ${
                activeTab === 'programmatic'
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-zinc-300 hover:border-gray-300'
              }`}
            >
              <CommandLineIcon className="h-4 w-4" />
              Programmatic API
            </button>
            <button
              onClick={() => setActiveTab('settings')}
              className={`py-3 px-1 border-b-2 font-medium text-sm flex items-center gap-2 ${
                activeTab === 'settings'
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-zinc-300 hover:border-gray-300'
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
                  : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-zinc-300 hover:border-gray-300'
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

          {activeTab === 'chat' && widget && user && (
            <WidgetChatInterface
              widget={widget}
              user={user}
              authenticatedFetch={authenticatedFetch}
            />
          )}

          {activeTab === 'history' && (
            <WidgetChatHistory
              widgetId={widgetId}
              authenticatedFetch={authenticatedFetch}
            />
          )}

          {activeTab === 'guardrails' && (
            <div className="space-y-6">
              <GuardrailSettings
                widgetId={widgetId!}
                authenticatedFetch={authenticatedFetch}
              />
              <GuardrailAnalytics
                widgetId={widgetId!}
                authenticatedFetch={authenticatedFetch}
              />
            </div>
          )}

          {activeTab === 'eval' && widget && (
            <EvalTab
              widgetId={widgetId!}
              widget={widget}
              authenticatedFetch={authenticatedFetch}
            />
          )}

          {activeTab === 'apiKeys' && (
            <WidgetApiKeys
              widgetId={widgetId!}
              authenticatedFetch={authenticatedFetch}
            />
          )}

          {activeTab === 'programmatic' && widget && (
            <div className="space-y-6">
              <ProgrammaticApiKeys
                channelId={widget.channel?.id || widget.channelId}
                channelName={widget.channel?.name}
                authenticatedFetch={authenticatedFetch}
              />

              {/* Persona for /v1 answers. Unlike the Settings tab (which keys on
                  the widget slug), this targets the channel's REAL /v1 key
                  (channel.userId, resolved contextId) so edits actually govern
                  /v1/chat answers. */}
              {(widget.channel?.id || widget.channelId) && (
                <div className="bg-white dark:bg-zinc-900 rounded-lg border border-gray-200 dark:border-zinc-700 p-6">
                  <Heading level={3} className="mb-2">Assistant Persona</Heading>
                  <Text className="text-gray-500 dark:text-gray-400 text-sm mb-4">
                    Defines how the assistant answers over the /v1 API for this channel.
                  </Text>
                  <ChannelPersonaSettings
                    channelId={(widget.channel?.id || widget.channelId)!}
                    authenticatedFetch={authenticatedFetch}
                    userName={user?.email}
                  />
                </div>
              )}
            </div>
          )}

          {activeTab === 'settings' && (
            <div className="bg-white dark:bg-zinc-900 rounded-lg border border-gray-200 dark:border-zinc-700 p-6">
              <Heading level={3} className="mb-4">Widget Settings</Heading>
              <div className="space-y-4">
                <div>
                  <Text className="font-medium">Name</Text>
                  <Text className="text-gray-600 dark:text-zinc-400">{widget.name}</Text>
                </div>
                {widget.slug && (
                  <div>
                    <Text className="font-medium">Slug</Text>
                    <Text className="text-gray-600 dark:text-muted-foreground font-mono">{widget.slug}</Text>
                  </div>
                )}
                <div>
                  <Text className="font-medium">Greeting</Text>
                  <Text className="text-gray-600 dark:text-zinc-400">{widget.config?.greeting || 'Default greeting'}</Text>
                </div>
                <div>
                  <Text className="font-medium">Placeholder</Text>
                  <Text className="text-gray-600 dark:text-zinc-400">{widget.config?.placeholder || 'Default placeholder'}</Text>
                </div>
                <div className="flex items-center gap-4">
                  <div>
                    <Text className="font-medium">Primary Color</Text>
                    <div className="flex items-center gap-2 mt-1">
                      <div
                        className="w-6 h-6 rounded border border-gray-300 dark:border-zinc-600"
                        style={{ backgroundColor: widget.branding?.primaryColor || '#3B82F6' }}
                      />
                      <Text className="text-gray-600 dark:text-zinc-400">{widget.branding?.primaryColor || '#3B82F6'}</Text>
                    </div>
                  </div>
                  <div>
                    <Text className="font-medium">Position</Text>
                    <Text className="text-gray-600 dark:text-muted-foreground mt-1">{widget.branding?.position || 'bottom-right'}</Text>
                  </div>
                </div>
                <div>
                  <Text className="font-medium">Show Powered By</Text>
                  <Text className="text-gray-600 dark:text-zinc-400">{widget.showPoweredBy ? 'Yes' : 'No'}</Text>
                </div>
                {widget.qdrantCollectionName && (
                  <div>
                    <Text className="font-medium">Qdrant Collection</Text>
                    <Text className="text-gray-600 dark:text-muted-foreground font-mono text-sm">{widget.qdrantCollectionName}</Text>
                  </div>
                )}
              </div>

              {/* Spending: the daily cap and the paused state (Issue #34 D6) */}
              <div className="mt-6 pt-6 border-t border-gray-200 dark:border-zinc-700">
                <WidgetSpending
                  widgetId={widgetId!}
                  billing={billing}
                  onChange={setBilling}
                  authenticatedFetch={authenticatedFetch}
                />
              </div>

              {/* AI Model Selection (every account; Issue #34 R2) */}
              <div className="mt-6 pt-6 border-t border-gray-200 dark:border-zinc-700">
                <Heading level={3} className="mb-2">AI Model Configuration</Heading>
                <Text className="text-gray-500 dark:text-gray-400 text-sm mb-4">
                  Choose which AI model powers this widget's chat responses.
                </Text>
                <ModelSelector
                  contextId={widget.slug || widgetId!}
                  authenticatedFetch={authenticatedFetch}
                  userId={user?.id}
                  userName={user?.email}
                />
              </div>

              {/* System Description Settings */}
              <div className="mt-6 pt-6 border-t border-gray-200 dark:border-zinc-700">
                <Heading level={3} className="mb-2">System Description</Heading>
                <Text className="text-gray-500 dark:text-gray-400 text-sm mb-4">
                  Configure how the AI assistant behaves and responds in this widget's chat.
                </Text>
                <SystemDescriptionSettings
                  contextId={widget.slug || widgetId!}
                  authenticatedFetch={authenticatedFetch}
                  userId={user?.id}
                  userName={user?.email}
                />
              </div>

              {/* USP Settings */}
              <div className="mt-6 pt-6 border-t border-gray-200 dark:border-zinc-700">
                <Heading level={3} className="mb-2">AI-Generated USP</Heading>
                <Text className="text-gray-500 dark:text-gray-400 text-sm mb-4">
                  Generate a unique selling point that appears in the chat greeting.
                </Text>
                <USPSettings
                  widgetId={widgetId!}
                  authenticatedFetch={authenticatedFetch}
                />
              </div>

              {/* Home View Settings */}
              <div className="mt-6 pt-6 border-t border-gray-200 dark:border-zinc-700">
                <Heading level={3} className="mb-2">Home View (Help Center)</Heading>
                <Text className="text-gray-500 dark:text-gray-400 text-sm mb-4">
                  Configure a help center landing page that shows before the chat interface.
                </Text>
                <HomeViewSettings
                  widgetId={widgetId!}
                  authenticatedFetch={authenticatedFetch}
                  onUpdate={fetchWidget}
                />
              </div>

              <div className="mt-6">
                <Button onClick={() => history.push('/widgets')}>
                  Edit in Widget List
                </Button>
              </div>
            </div>
          )}

          {activeTab === 'embed' && (
            <div className="bg-white dark:bg-zinc-900 rounded-lg border border-gray-200 dark:border-zinc-700 p-6">
              <Heading level={3} className="mb-4">Embed Code</Heading>

              {embedCode?.apiKeys?.length === 0 && (
                <div className="mb-4 p-4 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg">
                  <Text className="text-yellow-700 dark:text-yellow-400">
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
                    <pre className="p-4 bg-gray-900 dark:bg-background dark:ring-1 dark:ring-border text-gray-100 rounded-lg overflow-x-auto text-sm">
                      {embedCode.embedCode.scriptTag}
                    </pre>
                  </div>

                  {/* React / npm */}
                  {embedCode.embedCode.npmInstall && (
                    <div>
                      <Text className="font-medium mb-2">React / npm</Text>
                      <div className="mb-2">
                        <div className="flex items-center justify-between mb-1">
                          <Text className="text-sm text-gray-500 dark:text-gray-400">Install package:</Text>
                          <button
                            onClick={() => copyToClipboard(embedCode.embedCode.npmInstall, 'npm')}
                            className="flex items-center gap-1 text-xs text-blue-600 hover:text-blue-800"
                          >
                            {copiedField === 'npm' ? 'Copied!' : 'Copy'}
                          </button>
                        </div>
                        <pre className="p-3 bg-gray-900 dark:bg-background dark:ring-1 dark:ring-border text-gray-100 rounded-lg overflow-x-auto text-sm">
                          {embedCode.embedCode.npmInstall}
                        </pre>
                      </div>
                      {embedCode.embedCode.react && (
                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <Text className="text-sm text-gray-500 dark:text-gray-400">Component usage:</Text>
                            <button
                              onClick={() => copyToClipboard(embedCode.embedCode.react, 'react')}
                              className="flex items-center gap-1 text-xs text-blue-600 hover:text-blue-800"
                            >
                              {copiedField === 'react' ? 'Copied!' : 'Copy'}
                            </button>
                          </div>
                          <pre className="p-3 bg-gray-900 dark:bg-background dark:ring-1 dark:ring-border text-gray-100 rounded-lg overflow-x-auto text-sm">
                            {embedCode.embedCode.react}
                          </pre>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-center py-8">
                  <Text className="text-gray-500 dark:text-gray-400">
                    Unable to load embed code. Please try refreshing the page.
                  </Text>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
  );
};

export default WidgetDetailPage;
