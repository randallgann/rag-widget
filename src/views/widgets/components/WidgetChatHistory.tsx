import React, { useState, useEffect } from 'react';
import { createLogger } from '../../../utils/logger';
import { Text, Strong } from '../../../components/text';
import { Heading } from '../../../components/heading';
import { Badge } from '../../../components/badge';
import { Button } from '../../../components/button';
import {
  ChatBubbleLeftRightIcon,
  TrashIcon,
  EyeIcon,
  GlobeAltIcon,
  ComputerDesktopIcon,
  UserIcon,
  ClockIcon,
  ChevronDownIcon,
  ChevronRightIcon
} from '@heroicons/react/16/solid';

interface ChatMessage {
  id: string;
  authorRole: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: string;
}

interface ChatSession {
  id: string;
  title: string;
  sessionOrigin: 'dashboard' | 'embed' | 'api' | 'preview';
  embedUrl?: string;
  externalSessionId?: string;
  isActive: boolean;
  lastMessageAt?: string;
  createdAt: string;
  user?: {
    id: string;
    name: string;
    email: string;
  };
  messages?: ChatMessage[];
}

interface WidgetChatHistoryProps {
  widgetId: string;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
}

const getOriginIcon = (origin: string) => {
  switch (origin) {
    case 'embed':
      return <GlobeAltIcon className="h-4 w-4 text-blue-500" />;
    case 'dashboard':
      return <ComputerDesktopIcon className="h-4 w-4 text-green-500" />;
    case 'api':
      return <ChatBubbleLeftRightIcon className="h-4 w-4 text-purple-500" />;
    case 'preview':
      return <EyeIcon className="h-4 w-4 text-orange-500" />;
    default:
      return <ChatBubbleLeftRightIcon className="h-4 w-4 text-gray-500" />;
  }
};

const getOriginLabel = (origin: string) => {
  switch (origin) {
    case 'embed':
      return 'Embedded Widget';
    case 'dashboard':
      return 'Dashboard';
    case 'api':
      return 'API';
    case 'preview':
      return 'Preview';
    default:
      return origin;
  }
};

const formatDate = (dateString: string) => {
  const date = new Date(dateString);
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
};

const truncateContent = (content: string, maxLength: number = 100) => {
  if (content.length <= maxLength) return content;
  return content.substring(0, maxLength) + '...';
};

const logger = createLogger('WIDGET_CHAT_HISTORY');

export const WidgetChatHistory: React.FC<WidgetChatHistoryProps> = ({
  widgetId,
  authenticatedFetch
}) => {
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedSession, setExpandedSession] = useState<string | null>(null);
  const [sessionMessages, setSessionMessages] = useState<Record<string, ChatMessage[]>>({});
  const [loadingMessages, setLoadingMessages] = useState<string | null>(null);
  const [originFilter, setOriginFilter] = useState<string>('all');

  // Fetch chat sessions for this widget
  const fetchSessions = async () => {
    try {
      setLoading(true);
      setError(null);

      const url = originFilter === 'all'
        ? `/api/widget-chat/sessions/widget/${widgetId}?includeInactive=true`
        : `/api/widget-chat/sessions/widget/${widgetId}?includeInactive=true&sessionOrigin=${originFilter}`;

      const response = await authenticatedFetch(url);

      if (!response.ok) {
        throw new Error('Failed to fetch chat sessions');
      }

      const data = await response.json();
      setSessions(data.data?.chatSessions || []);
    } catch (err: any) {
      logger.error('Error fetching chat sessions', err);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  // Fetch messages for a specific session
  const fetchMessages = async (sessionId: string) => {
    if (sessionMessages[sessionId]) {
      // Already loaded
      return;
    }

    try {
      setLoadingMessages(sessionId);

      const response = await authenticatedFetch(`/api/widget-chat/sessions/${sessionId}/messages?limit=100`);

      if (!response.ok) {
        throw new Error('Failed to fetch messages');
      }

      const data = await response.json();
      setSessionMessages(prev => ({
        ...prev,
        [sessionId]: data.data?.messages || []
      }));
    } catch (err: any) {
      logger.error('Error fetching messages', err);
    } finally {
      setLoadingMessages(null);
    }
  };

  // Toggle session expansion
  const toggleSession = (sessionId: string) => {
    if (expandedSession === sessionId) {
      setExpandedSession(null);
    } else {
      setExpandedSession(sessionId);
      fetchMessages(sessionId);
    }
  };

  // Delete a session
  const deleteSession = async (sessionId: string) => {
    if (!confirm('Are you sure you want to delete this chat session? This action cannot be undone.')) {
      return;
    }

    try {
      const response = await authenticatedFetch(`/api/widget-chat/sessions/${sessionId}`, {
        method: 'DELETE'
      });

      if (!response.ok) {
        throw new Error('Failed to delete session');
      }

      // Remove from local state
      setSessions(prev => prev.filter(s => s.id !== sessionId));
    } catch (err: any) {
      logger.error('Error deleting session', err);
      alert('Failed to delete session: ' + err.message);
    }
  };

  useEffect(() => {
    fetchSessions();
  }, [widgetId, originFilter]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
        <span className="ml-2 text-gray-600 dark:text-gray-400">Loading chat history...</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
        <Text className="text-red-700 dark:text-red-400">{error}</Text>
        <Button className="mt-2" onClick={fetchSessions}>
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header with filter */}
      <div className="flex items-center justify-between">
        <Heading level={3}>Chat History</Heading>
        <div className="flex items-center gap-2">
          <Text className="text-sm text-gray-500 dark:text-gray-400">Filter by:</Text>
          <select
            value={originFilter}
            onChange={(e) => setOriginFilter(e.target.value)}
            className="text-sm border border-gray-300 dark:border-zinc-600 dark:bg-zinc-800 dark:text-white rounded-md px-3 py-1.5 focus:ring-blue-500 focus:border-blue-500"
          >
            <option value="all">All Sources</option>
            <option value="embed">Embedded Widget</option>
            <option value="dashboard">Dashboard</option>
            <option value="api">API</option>
            <option value="preview">Preview</option>
          </select>
        </div>
      </div>

      {/* Sessions list */}
      {sessions.length === 0 ? (
        <div className="text-center py-12 bg-gray-50 dark:bg-zinc-800 rounded-lg border border-gray-200 dark:border-zinc-700">
          <ChatBubbleLeftRightIcon className="h-12 w-12 text-gray-400 mx-auto mb-3" />
          <Text className="text-gray-600 dark:text-zinc-400">No chat sessions found</Text>
          <Text className="text-gray-500 dark:text-gray-400 text-sm mt-1">
            Chat sessions will appear here when users interact with your widget
          </Text>
        </div>
      ) : (
        <div className="space-y-3">
          {sessions.map(session => (
            <div
              key={session.id}
              className="bg-white dark:bg-zinc-900 border border-gray-200 dark:border-zinc-700 rounded-lg overflow-hidden"
            >
              {/* Session header */}
              <div
                className="flex items-center justify-between p-4 cursor-pointer hover:bg-gray-50 dark:hover:bg-zinc-800"
                onClick={() => toggleSession(session.id)}
              >
                <div className="flex items-center gap-3 flex-1 min-w-0">
                  {expandedSession === session.id ? (
                    <ChevronDownIcon className="h-5 w-5 text-gray-400 flex-shrink-0" />
                  ) : (
                    <ChevronRightIcon className="h-5 w-5 text-gray-400 flex-shrink-0" />
                  )}

                  <div className="flex items-center gap-2 flex-shrink-0">
                    {getOriginIcon(session.sessionOrigin)}
                    <Badge color={session.isActive ? 'green' : 'zinc'}>
                      {session.isActive ? 'Active' : 'Ended'}
                    </Badge>
                  </div>

                  <div className="min-w-0 flex-1">
                    <Strong className="block truncate">{session.title}</Strong>
                    <div className="flex items-center gap-3 text-sm text-gray-500 dark:text-gray-400">
                      <span className="flex items-center gap-1">
                        <ClockIcon className="h-3 w-3" />
                        {formatDate(session.createdAt)}
                      </span>
                      <span className="flex items-center gap-1">
                        {getOriginIcon(session.sessionOrigin)}
                        {getOriginLabel(session.sessionOrigin)}
                      </span>
                      {session.embedUrl && (
                        <span className="truncate max-w-xs" title={session.embedUrl}>
                          from: {new URL(session.embedUrl).hostname}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-shrink-0 ml-4">
                  <Button
                    plain
                    onClick={(e: React.MouseEvent) => {
                      e.stopPropagation();
                      deleteSession(session.id);
                    }}
                    className="text-red-600 hover:text-red-800"
                  >
                    <TrashIcon className="h-4 w-4" />
                  </Button>
                </div>
              </div>

              {/* Expanded messages */}
              {expandedSession === session.id && (
                <div className="border-t border-gray-200 dark:border-zinc-700 bg-gray-50 dark:bg-zinc-800 p-4">
                  {loadingMessages === session.id ? (
                    <div className="flex items-center justify-center py-4">
                      <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-blue-600"></div>
                      <span className="ml-2 text-sm text-gray-600 dark:text-gray-400">Loading messages...</span>
                    </div>
                  ) : sessionMessages[session.id]?.length > 0 ? (
                    <div className="space-y-3 max-h-96 overflow-y-auto">
                      {sessionMessages[session.id].map(message => (
                        <div
                          key={message.id}
                          className={`p-3 rounded-lg ${
                            message.authorRole === 'user'
                              ? 'bg-blue-100 dark:bg-blue-900/30 ml-8'
                              : message.authorRole === 'assistant'
                              ? 'bg-white dark:bg-zinc-900 border border-gray-200 dark:border-zinc-700 mr-8'
                              : 'bg-gray-200 dark:bg-zinc-700 text-center text-sm'
                          }`}
                        >
                          <div className="flex items-center gap-2 mb-1">
                            <Badge color={message.authorRole === 'user' ? 'blue' : 'green'}>
                              {message.authorRole === 'user' ? 'User' : 'Assistant'}
                            </Badge>
                            <span className="text-xs text-gray-500 dark:text-gray-400">
                              {formatDate(message.timestamp)}
                            </span>
                          </div>
                          <Text className="whitespace-pre-wrap">
                            {message.content}
                          </Text>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-center py-4">
                      <Text className="text-gray-500 dark:text-gray-400 text-sm">No messages in this session</Text>
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Summary stats */}
      {sessions.length > 0 && (
        <div className="flex items-center gap-4 text-sm text-gray-500 dark:text-gray-400 pt-4 border-t border-gray-200 dark:border-zinc-700">
          <span>Total: {sessions.length} sessions</span>
          <span>|</span>
          <span>Active: {sessions.filter(s => s.isActive).length}</span>
          <span>|</span>
          <span>From embed: {sessions.filter(s => s.sessionOrigin === 'embed').length}</span>
        </div>
      )}
    </div>
  );
};

export default WidgetChatHistory;
