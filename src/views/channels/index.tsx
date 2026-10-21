import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { createLogger } from '../../utils/logger';
import { UserProfileResponse, ChannelResponse } from '@/types/api';
import { ChannelOnboardingModal } from '@/views/channelOnboarding';
import { Heading } from '@/components/heading';
import { Text } from '@/components/text';
import { Button } from '@/components/button';
import { Badge } from '@/components/badge';
import { Table, TableHead, TableRow, TableHeader, TableBody, TableCell } from '@/components/table';
import {
  PlusIcon,
  VideoCameraIcon,
  Cog6ToothIcon,
  TrashIcon,
  ArrowPathIcon
} from '@heroicons/react/16/solid';

const logger = createLogger('CHANNELS');

interface ChannelsPageProps {
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  user?: UserProfileResponse['user'] | null;
}

interface VideoStatsProps {
  total: number;
  processed: number;
  processing: number;
  pending: number;
  failed: number;
}

const VideoStats: React.FC<VideoStatsProps> = ({ total, processed, processing, pending, failed }) => {
  return (
    <div className="flex max-w-64 flex-wrap gap-2 whitespace-normal">
      <Badge color="zinc">Total: {total}</Badge>
      {processed > 0 && <Badge color="green">Processed: {processed}</Badge>}
      {processing > 0 && <Badge color="blue">Processing: {processing}</Badge>}
      {/* Same label as video-processing-status.tsx's badge for a stored 'pending' (Issue #30/#33 R4). The count also
          includes a transient 'waiting_cache' video, which its own badge shows as "Queued". */}
      {pending > 0 && <Badge color="zinc">Not processed: {pending}</Badge>}
      {failed > 0 && <Badge color="red">Failed: {failed}</Badge>}
    </div>
  );
};

const ChannelsPage: React.FC<ChannelsPageProps> = ({ authenticatedFetch, user: initialUser }) => {
  const [user, setUser] = useState<UserProfileResponse['user'] | null>(initialUser || null);
  const [channels, setChannels] = useState<ChannelResponse[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isChannelModalOpen, setIsChannelModalOpen] = useState(false);
  const [deletingChannelId, setDeletingChannelId] = useState<string | null>(null);
  const [refreshingChannelId, setRefreshingChannelId] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // KC-22. `null` means "we could not fetch this" — the initial value AND the failure value.
  // It is NEVER initialized to `{}`: an empty map says "every channel has zero widgets", which is
  // a different (and, on a failed fetch, false) claim.
  const [widgetCounts, setWidgetCounts] = useState<Record<string, number> | null>(null);

  useEffect(() => {
    // The count fetch is isolated: if it fails, the channels list must still render.
    Promise.all([fetchChannels(), fetchWidgetCounts()]);
  }, []);

  // Per-channel widget counts come from Plan 01's GET /api/overview (contexts[i].widgets.length).
  // Phase 25 adds no endpoint and no column: this is a read of an existing surface.
  const fetchWidgetCounts = async () => {
    try {
      const response = await authenticatedFetch('/api/overview');

      if (!response.ok) {
        logger.warn(`overview fetch failed (${response.status}) — rendering widget counts as unknown`);
        setWidgetCounts(null);
        return;
      }

      const body = await response.json();
      const contexts = body?.data?.contexts;

      if (!Array.isArray(contexts)) {
        logger.warn('overview payload missing contexts — rendering widget counts as unknown');
        setWidgetCounts(null);
        return;
      }

      setWidgetCounts(
        Object.fromEntries(
          contexts.map((c: any) => [c.channel.id, Array.isArray(c.widgets) ? c.widgets.length : 0])
        )
      );
    } catch (error) {
      logger.error('Error fetching widget counts', error);
      setWidgetCounts(null);
    }
  };

  // The zero-vs-unknown rule, in one place so it is greppable and cannot drift between cells.
  const renderWidgetCount = (channelId: string) => {
    // `null` = we could not fetch. NEVER collapse that into 0 (`?? 0` / `|| 0`): a false zero is
    // indistinguishable from "this channel has no widgets" and is this milestone's signature defect.
    if (widgetCounts === null) {
      return <span className="text-zinc-400" title="Widget count unavailable">—</span>;
    }
    const n = widgetCounts[channelId];
    if (n === undefined) {
      return <span className="text-zinc-400" title="Widget count unavailable">—</span>;
    }
    if (n === 0) {
      return <span className="text-zinc-400">0</span>;
    }
    return <a href={`/widgets?channel=${channelId}`} className="text-blue-600 hover:text-blue-800 underline">{n}</a>;
  };

  const fetchChannels = async () => {
    try {
      setLoading(true);
      logger.debug('Fetching channels');
      
      const response = await authenticatedFetch('/api/channels');
      
      if (!response.ok) {
        throw new Error(`Failed to fetch channels: ${response.status} ${response.statusText}`);
      }
      
      const data = await response.json();
      logger.debug('Channels data received', data);
      
      setChannels(data.data.channels || []);
      setLoading(false);
    } catch (error) {
      logger.error('Error fetching channels', error);
      setError('Failed to load channels. Please try again.');
      setLoading(false);
    }
  };

  // Fetch user profile if not available
  const fetchUserProfile = async (): Promise<UserProfileResponse['user']> => {
    logger.debug('Fetching user profile');
    try {
      const response = await authenticatedFetch('/api/auth/profile');
      
      if (!response.ok) {
        throw new Error(`Failed to fetch user profile: ${response.status} ${response.statusText}`);
      }
      
      const data = await response.json();
      logger.debug('User profile data received');
      
      // Handle different response formats from profile endpoint
      if (data.data && data.data.user) {
        return data.data.user;
      } else if (data.data) {
        return data.data;
      } else if (data.user) {
        return data.user;
      } else {
        logger.error('Unexpected profile response structure:', data);
        throw new Error('Invalid user profile data structure');
      }
    } catch (error) {
      logger.error('Error fetching user profile:', error);
      throw error;
    }
  };

  // Fetch user profile if not available
  useEffect(() => {
    if (!user) {
      logger.debug('User not available, fetching user profile');
      fetchUserProfile()
        .then(userData => {
          setUser(userData);
          logger.debug('User profile fetched successfully');
        })
        .catch(error => {
          logger.error('Failed to fetch user profile:', error);
        });
    }
  }, [user, authenticatedFetch]);

  // Function to handle adding a new channel
  const handleAddChannel = () => {
    setIsChannelModalOpen(true);
  };

  // Function to handle refreshing a channel
  const handleRefreshChannel = async (channelId: string) => {
    setRefreshingChannelId(channelId);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      logger.debug(`Refreshing channel ${channelId}`);

      const response = await authenticatedFetch(`/api/channels/${channelId}/refresh`, {
        method: 'PUT'
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message || 'Failed to refresh channel');
      }

      // Show success message
      if (data.data.added > 0) {
        setSuccessMessage(`Added ${data.data.added} new video${data.data.added === 1 ? '' : 's'}`);
      } else {
        setSuccessMessage('Channel is up to date');
      }
      setTimeout(() => setSuccessMessage(null), 5000);

      // After refreshing, fetch channels again to get updated data
      await fetchChannels();
    } catch (error: any) {
      logger.error(`Error refreshing channel ${channelId}`, error);
      setErrorMessage(error.message || 'Failed to refresh channel. Please try again.');
      setTimeout(() => setErrorMessage(null), 5000);
    } finally {
      setRefreshingChannelId(null);
    }
  };

  // Function to delete a channel
  const handleDeleteChannel = async (channelId: string) => {
    if (!confirm('Are you sure you want to delete this channel? This will permanently delete all associated videos, widgets, and chat history. This action cannot be undone.')) {
      return;
    }
    
    // Show loading state
    setDeletingChannelId(channelId);
    setErrorMessage(null);
    setSuccessMessage(null);
    
    try {
      logger.debug(`Deleting channel ${channelId}`);
      
      const response = await authenticatedFetch(`/api/channels/${channelId}`, {
        method: 'DELETE'
      });
      
      const data = await response.json();
      
      if (!response.ok) {
        throw new Error(data.message || `Failed to delete channel: ${response.status} ${response.statusText}`);
      }
      
      // Remove the deleted channel from state
      setChannels(channels.filter(channel => channel.id !== channelId));
      
      // Show success message
      setSuccessMessage('Channel deleted successfully');
      setTimeout(() => setSuccessMessage(null), 5000);
    } catch (error: any) {
      logger.error(`Error deleting channel ${channelId}`, error);
      setErrorMessage(error.message || 'Failed to delete channel. Please try again.');
      setTimeout(() => setErrorMessage(null), 5000);
    } finally {
      setDeletingChannelId(null);
    }
  };

  if (loading) {
    return <div className="loading">Loading channels...</div>;
  }

  if (error) {
    return <div className="error">{error}</div>;
  }

  return (
    <>
      {/* Page Header */}
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <Heading level={1}>YouTube Channels</Heading>
        <Button color="blue" onClick={handleAddChannel}>
          <PlusIcon className="w-5 h-5 mr-2" />
          Add Channel
        </Button>
      </div>

      <div className="mb-6">
        <Heading level={2} className="mb-2">Your YouTube Channels</Heading>
        <Text>
          Manage your YouTube channels and videos for your RAG widgets.
        </Text>
      </div>

      {/* Success Message */}
      {successMessage && (
        <div className="mb-4 p-4 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg flex items-center justify-between">
          <Text className="text-green-800 dark:text-green-400">{successMessage}</Text>
          <button
            onClick={() => setSuccessMessage(null)}
            className="text-green-600 hover:text-green-800 dark:text-green-400 dark:hover:text-green-300"
          >
            ×
          </button>
        </div>
      )}

      {/* Error Message */}
      {errorMessage && (
        <div className="mb-4 p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg flex items-center justify-between">
          <Text className="text-red-800 dark:text-red-400">{errorMessage}</Text>
          <button
            onClick={() => setErrorMessage(null)}
            className="text-red-600 hover:text-red-800 dark:text-red-400 dark:hover:text-red-300"
          >
            ×
          </button>
        </div>
      )}

      {channels.length > 0 ? (
        <div className="bg-white rounded-lg shadow dark:surface">
          <Table>
            <TableHead>
              <TableRow>
                <TableHeader>Channel</TableHeader>
                <TableHeader>Status</TableHeader>
                <TableHeader>Videos</TableHeader>
                <TableHeader>Widgets</TableHeader>
                <TableHeader>Created</TableHeader>
                <TableHeader>Actions</TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {channels.map((channel) => (
                <TableRow key={channel.id}>
                  <TableCell>
                    <div className="flex items-center space-x-3">
                      {channel.config?.thumbnailUrl && (
                        <img 
                          src={channel.config.thumbnailUrl} 
                          alt={channel.name} 
                          className="h-10 w-10 rounded-full"
                        />
                      )}
                      <div className="min-w-0 max-w-xs whitespace-normal">
                        <Text className="font-medium">{channel.name}</Text>
                        <Text className="text-sm">{channel.description?.substring(0, 50)}...</Text>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge 
                      color={
                        channel.status === 'active' ? 'green' : 
                        channel.status === 'pending' ? 'yellow' : 'red'
                      }
                    >
                      {channel.status}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    {channel.videoStats ? (
                      <VideoStats 
                        total={channel.videoStats.total}
                        processed={channel.videoStats.processed}
                        processing={channel.videoStats.processing}
                        pending={channel.videoStats.pending}
                        failed={channel.videoStats.failed}
                      />
                    ) : (
                      <Badge color="zinc">No videos</Badge>
                    )}
                  </TableCell>
                  <TableCell data-testid={`widget-count-${channel.id}`}>
                    {renderWidgetCount(channel.id)}
                  </TableCell>
                  <TableCell>
                    <Text>{new Date(channel.createdAt).toLocaleDateString()}</Text>
                  </TableCell>
                  <TableCell>
                    <div className="flex space-x-2">
                      <Link to={`/channels/${channel.id}`}>
                        <Button>
                          <Cog6ToothIcon className="w-4 h-4 mr-1" />
                          Manage
                        </Button>
                      </Link>
                      <Button
                        color="zinc"
                        onClick={() => handleRefreshChannel(channel.id)}
                        disabled={refreshingChannelId === channel.id}
                      >
                        <ArrowPathIcon className={`w-4 h-4 mr-1 ${refreshingChannelId === channel.id ? 'animate-spin' : ''}`} />
                        {refreshingChannelId === channel.id ? 'Refreshing...' : 'Refresh'}
                      </Button>
                      <Button 
                        color="red"
                        onClick={() => handleDeleteChannel(channel.id)}
                        disabled={deletingChannelId === channel.id}
                      >
                        {deletingChannelId === channel.id ? (
                          <>
                            <ArrowPathIcon className="w-4 h-4 mr-1 animate-spin" />
                            Deleting...
                          </>
                        ) : (
                          <>
                            <TrashIcon className="w-4 h-4 mr-1" />
                            Delete
                          </>
                        )}
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center text-center p-10 bg-gray-50 rounded-lg border-2 border-dashed border-gray-300 my-8 dark:bg-zinc-900 dark:border-zinc-700">
          <VideoCameraIcon className="w-16 h-16 text-gray-400 mb-4" />
          <Heading level={3} className="mb-2 font-medium">No YouTube channels added yet</Heading>
          <Text className="mb-6 max-w-md">
            Add your first YouTube channel to start creating AI-powered Q&A widgets for your content.
          </Text>
          <Button onClick={handleAddChannel} color="blue">
            <PlusIcon className="w-5 h-5 mr-2" /> Add YouTube Channel
          </Button>
        </div>
      )}

      {/* Channel Onboarding Modal */}
      <ChannelOnboardingModal
        isOpen={isChannelModalOpen}
        onClose={() => setIsChannelModalOpen(false)}
        authenticatedFetch={authenticatedFetch}
        onChannelCreated={(newChannel) => {
          // Update channels list with the new channel
          setChannels(prevChannels => [...prevChannels, newChannel]);
          
          // Show success notification if you have a notification system
          // showNotification({ type: 'success', message: 'Channel added successfully!' });
        }}
      />
    </>
  );
};

export default ChannelsPage;