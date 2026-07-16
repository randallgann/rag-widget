import React, { useState, useEffect } from 'react';
import { createLogger } from '../../../utils/logger';
import { Heading } from '../../../components/heading';
import { Text, Strong } from '../../../components/text';
import { Button } from '../../../components/button';
import { Input } from '../../../components/input';
import { Badge } from '../../../components/badge';
import { Table, TableHead, TableRow, TableHeader, TableBody, TableCell } from '../../../components/table';
import {
  KeyIcon,
  TrashIcon,
  PlusIcon,
  ClipboardDocumentIcon,
  CheckIcon,
  XMarkIcon
} from '@heroicons/react/16/solid';

/**
 * Manages programmatic /v1 gateway keys (llm_live_...) for THIS widget's
 * channel. Distinct from WidgetApiKeys (rw_live_, browser widget surface):
 * these keys authenticate server-to-server against the /v1 API (e.g. the
 * gannsystems admin assistant hitting POST /v1/chat). The backend
 * (/api/keys) is per-user; this view scopes both creation and the listing to
 * the current channel so the per-widget page stays coherent.
 */

interface ProgrammaticKeyData {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  allChannels: boolean;
  channels: Array<{ id: string; name: string }>;
  isActive: boolean;
  lastUsedAt: string | null;
  createdAt: string;
}

interface ProgrammaticApiKeysProps {
  channelId?: string;
  channelName?: string;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
}

const logger = createLogger('PROGRAMMATIC_API_KEYS');

// Scopes minted for a channel key: query (POST /v1/chat + /v1/query) and read
// (list channels/sources). Deliberately excludes write.
const DEFAULT_SCOPES = ['query', 'read'];

const formatDate = (dateString: string | null): string => {
  if (!dateString) return 'Never';
  try {
    return new Date(dateString).toLocaleDateString();
  } catch {
    return 'Unknown';
  }
};

const ProgrammaticApiKeys: React.FC<ProgrammaticApiKeysProps> = ({ channelId, channelName, authenticatedFetch }) => {
  const [apiKeys, setApiKeys] = useState<ProgrammaticKeyData[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newKeyRevealed, setNewKeyRevealed] = useState<string | null>(null);
  const [newKeyName, setNewKeyName] = useState('');
  const [creating, setCreating] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [revokedNotice, setRevokedNotice] = useState<string | null>(null);

  const fetchApiKeys = async () => {
    try {
      setLoading(true);
      setError(null);
      const response = await authenticatedFetch('/api/keys');
      if (!response.ok) {
        throw new Error('Failed to fetch API keys');
      }
      const data = await response.json();
      const allKeys: ProgrammaticKeyData[] = data.data?.keys || [];
      // The /api/keys endpoint is per-user; show only keys that can reach this
      // channel (channel-scoped or all-channels).
      const forChannel = allKeys.filter(
        k => k.allChannels || k.channels.some(c => c.id === channelId)
      );
      setApiKeys(forChannel);
    } catch (err: any) {
      logger.error('Error fetching programmatic API keys', err);
      setError(err.message || 'Failed to load API keys');
    } finally {
      setLoading(false);
    }
  };

  const handleCreateKey = async () => {
    if (!newKeyName.trim() || creating || !channelId) return;

    setCreating(true);
    setError(null);

    try {
      const response = await authenticatedFetch('/api/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newKeyName.trim(),
          scopes: DEFAULT_SCOPES,
          channelIds: [channelId],
          rateLimitPerMinute: 60
        })
      });

      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.message || 'Failed to create API key');
      }

      const data = await response.json();
      setNewKeyRevealed(data.data.key);
      setNewKeyName('');
      setShowCreateModal(false);
      await fetchApiKeys();
    } catch (err: any) {
      setError(err.message || 'Failed to create API key');
    } finally {
      setCreating(false);
    }
  };

  const handleDeleteKey = async (keyId: string) => {
    // Capture the name before the re-fetch so the confirmation can name the key.
    const revokedName = apiKeys.find(k => k.id === keyId)?.name;
    try {
      const response = await authenticatedFetch(`/api/keys/${keyId}`, {
        method: 'DELETE'
      });

      if (!response.ok) {
        throw new Error('Failed to revoke API key');
      }

      setConfirmDeleteId(null);
      // Revocation DEACTIVATES the key (isActive=false); it is not removed from the list.
      // Without an explicit signal the row simply re-renders in place, which reads as "nothing
      // happened" — so surface a confirmation and let the Status column show the new state.
      setRevokedNotice(revokedName ? `Key "${revokedName}" revoked.` : 'API key revoked.');
      await fetchApiKeys();
    } catch (err: any) {
      setError(err.message || 'Failed to revoke API key');
    }
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text).then(() => {
      setCopiedKey(true);
      setTimeout(() => setCopiedKey(false), 2000);
    }).catch(err => {
      logger.error('Failed to copy', err);
    });
  };

  useEffect(() => {
    if (channelId) {
      fetchApiKeys();
    } else {
      setLoading(false);
    }
  }, [channelId]);

  // Widget-centric mode: no channel to scope a /v1 key to.
  if (!channelId) {
    return (
      <div className="bg-white dark:bg-zinc-900 rounded-lg border border-gray-200 dark:border-zinc-700 p-6">
        <div className="flex items-center gap-3 mb-3">
          <KeyIcon className="h-5 w-5 text-blue-600" />
          <Heading level={3}>Programmatic API Keys</Heading>
        </div>
        {/*
          This message used to say "link this widget to a channel" — which is advice the app
          cannot take: there is no UI (and no endpoint) to bind an EXISTING widget to a channel.
          A user following it literally would hunt for a control that does not exist. Point at the
          path that actually works instead: create a channel-based widget.
        */}
        <Text className="text-gray-500 dark:text-gray-400">
          This is a <Strong>standalone</Strong> widget, and programmatic <code>/v1</code> keys are
          channel-scoped — so it can't mint one.
        </Text>
        <Text className="mt-2 text-gray-500 dark:text-gray-400">
          A widget's channel is fixed at creation and can't be changed afterwards. To get a key,
          create a <Strong>channel-based</Strong> widget from the{' '}
          <a href="/widgets?create=true" className="underline text-blue-600 dark:text-blue-400">
            Widgets page
          </a>
          {' '}(you'll need at least one <a href="/channels" className="underline text-blue-600 dark:text-blue-400">channel</a> first).
        </Text>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="bg-white dark:bg-zinc-900 rounded-lg border border-gray-200 dark:border-zinc-700 p-6">
        <div className="animate-pulse">
          <div className="h-6 bg-zinc-200 dark:bg-zinc-700 rounded w-1/3 mb-4"></div>
          <div className="h-20 bg-zinc-200 dark:bg-zinc-700 rounded mb-4"></div>
        </div>
      </div>
    );
  }

  if (error && apiKeys.length === 0) {
    return (
      <div className="bg-white dark:bg-zinc-900 rounded-lg border border-gray-200 dark:border-zinc-700 p-6">
        <div className="p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
          <Text className="text-red-700 dark:text-red-400">{error}</Text>
          <button
            onClick={fetchApiKeys}
            className="mt-2 text-sm text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-200"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-white dark:bg-zinc-900 rounded-lg border border-gray-200 dark:border-zinc-700 p-6">
      {/* Header */}
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-3">
          <KeyIcon className="h-5 w-5 text-blue-600" />
          <Heading level={3}>Programmatic API Keys</Heading>
        </div>
        <Button onClick={() => setShowCreateModal(true)}>
          <PlusIcon className="h-4 w-4 mr-1" />
          Create Key
        </Button>
      </div>
      <Text className="text-sm text-gray-500 dark:text-gray-400 mb-6">
        Server-to-server keys (<code className="font-mono">llm_live_</code>) for the /v1 gateway
        {channelName ? <> — scoped to channel <span className="font-medium">{channelName}</span></> : null}.
        Distinct from the browser widget keys on the API Keys tab.
      </Text>

      {/* Error message */}
      {error && (
        <div className="mb-4 p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
          <Text className="text-red-700 dark:text-red-400">{error}</Text>
        </div>
      )}

      {/* Revoke confirmation */}
      {revokedNotice && (
        <div className="mb-4 p-4 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <CheckIcon className="h-5 w-5 text-green-600 dark:text-green-400 flex-shrink-0" />
            <Text className="text-green-700 dark:text-green-400">{revokedNotice}</Text>
          </div>
          <button
            onClick={() => setRevokedNotice(null)}
            className="p-1 hover:bg-green-100 dark:hover:bg-green-900/40 rounded"
            title="Dismiss"
          >
            <XMarkIcon className="h-4 w-4 text-green-600 dark:text-green-400" />
          </button>
        </div>
      )}

      {/* Keys Table or Empty State */}
      {apiKeys.length === 0 ? (
        <div className="text-center py-12">
          <KeyIcon className="h-12 w-12 text-gray-400 mx-auto mb-4" />
          <Heading level={3} className="mb-2">No programmatic keys yet</Heading>
          <Text className="text-gray-500 dark:text-gray-400 mb-4">
            Create a key to let a server integration reach this channel over /v1.
          </Text>
          <Button onClick={() => setShowCreateModal(true)}>
            <PlusIcon className="h-4 w-4 mr-1" />
            Create Key
          </Button>
        </div>
      ) : (
        <Table>
          <TableHead>
            <TableRow>
              <TableHeader>Name</TableHeader>
              <TableHeader>Status</TableHeader>
              <TableHeader>Key</TableHeader>
              <TableHeader>Scopes</TableHeader>
              <TableHeader>Last used</TableHeader>
              <TableHeader>Created</TableHeader>
              <TableHeader>Actions</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {apiKeys.map(key => (
              <TableRow key={key.id} className={key.isActive ? undefined : 'opacity-60'}>
                <TableCell className="font-medium">
                  {key.name}
                  {key.allChannels && <Badge color="amber" className="ml-2">all channels</Badge>}
                </TableCell>
                <TableCell>
                  {key.isActive
                    ? <Badge color="green">Active</Badge>
                    : <Badge color="zinc">Revoked</Badge>}
                </TableCell>
                <TableCell>
                  <span className="font-mono text-sm text-gray-600 dark:text-gray-400">
                    {key.keyPrefix}
                  </span>
                </TableCell>
                <TableCell>
                  <div className="flex flex-wrap gap-1">
                    {key.scopes.map(s => <Badge key={s} color="blue">{s}</Badge>)}
                  </div>
                </TableCell>
                <TableCell>
                  <Text className="text-sm">{formatDate(key.lastUsedAt)}</Text>
                </TableCell>
                <TableCell>
                  <Text className="text-sm">{formatDate(key.createdAt)}</Text>
                </TableCell>
                <TableCell>
                  {/* Only active keys can be revoked. Showing the button on a revoked key let the
                      same key be "revoked" repeatedly with no visible effect (the original bug). */}
                  {key.isActive ? (
                    <button
                      onClick={() => setConfirmDeleteId(key.id)}
                      className="p-1 hover:bg-gray-100 dark:hover:bg-zinc-800 rounded"
                      title="Revoke key"
                    >
                      <TrashIcon className="h-4 w-4 text-red-500" />
                    </button>
                  ) : (
                    <span className="text-sm text-gray-400 dark:text-gray-500">—</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {/* Create Key Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-zinc-900 rounded-lg p-6 max-w-md w-full mx-4 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <Heading level={3}>Create Programmatic Key</Heading>
              <button
                onClick={() => { setShowCreateModal(false); setNewKeyName(''); setError(null); }}
                className="p-1 hover:bg-gray-100 dark:hover:bg-zinc-800 rounded"
              >
                <XMarkIcon className="h-5 w-5 text-gray-500" />
              </button>
            </div>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">
                  Name <span className="text-red-500">*</span>
                </label>
                <Input
                  value={newKeyName}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewKeyName(e.target.value)}
                  placeholder="e.g., gannsystems admin chat"
                  onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
                    if (e.key === 'Enter' && newKeyName.trim() && !creating) {
                      handleCreateKey();
                    }
                  }}
                />
              </div>
              <div className="text-sm text-gray-500 dark:text-gray-400">
                Grants <Badge color="blue">query</Badge> <Badge color="blue">read</Badge> access to
                channel <span className="font-medium">{channelName || channelId}</span> at 60 requests/min.
              </div>
            </div>

            <div className="flex justify-end gap-2 mt-6">
              <Button outline onClick={() => { setShowCreateModal(false); setNewKeyName(''); setError(null); }}>
                Cancel
              </Button>
              <Button onClick={handleCreateKey} disabled={!newKeyName.trim() || creating}>
                {creating ? 'Creating...' : 'Create Key'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Key Reveal Modal (show-once) */}
      {newKeyRevealed && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-zinc-900 rounded-lg p-6 max-w-lg w-full mx-4 shadow-xl">
            <div className="flex items-center gap-2 mb-4">
              <CheckIcon className="h-6 w-6 text-green-500" />
              <Heading level={3}>Programmatic Key Created</Heading>
            </div>

            <div className="mb-4 p-3 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg">
              <Text className="text-yellow-800 dark:text-yellow-200 text-sm font-medium">
                This key will only be shown once. Copy it now and store it securely.
              </Text>
            </div>

            <div className="flex items-center gap-2 p-3 bg-gray-100 dark:bg-zinc-800 rounded-lg mb-4">
              <code className="flex-1 font-mono text-sm text-gray-900 dark:text-gray-100 break-all">
                {newKeyRevealed}
              </code>
              <button
                onClick={() => copyToClipboard(newKeyRevealed)}
                className="flex-shrink-0 p-1 hover:bg-gray-200 dark:hover:bg-zinc-700 rounded"
                title="Copy to clipboard"
              >
                {copiedKey ? (
                  <CheckIcon className="h-5 w-5 text-green-500" />
                ) : (
                  <ClipboardDocumentIcon className="h-5 w-5 text-gray-600 dark:text-gray-400" />
                )}
              </button>
            </div>

            <div className="flex justify-end">
              <Button onClick={() => { setNewKeyRevealed(null); setCopiedKey(false); }}>
                Done
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Revoke Confirmation Dialog */}
      {confirmDeleteId && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-zinc-900 rounded-lg p-6 max-w-sm w-full mx-4 shadow-xl">
            <Heading level={3} className="mb-3">Revoke API Key</Heading>
            <Text className="text-gray-600 dark:text-gray-400 mb-6">
              Are you sure? This cannot be undone. Any integration using this key will stop working immediately.
            </Text>
            <div className="flex justify-end gap-2">
              <Button outline onClick={() => setConfirmDeleteId(null)}>
                Cancel
              </Button>
              <Button color="red" onClick={() => handleDeleteKey(confirmDeleteId)}>
                Revoke
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ProgrammaticApiKeys;
