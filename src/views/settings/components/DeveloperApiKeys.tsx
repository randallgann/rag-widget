import React, { useState, useEffect } from 'react';
import { createLogger } from '../../../utils/logger';
import { Heading } from '../../../components/heading';
import { Text } from '../../../components/text';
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
import { ProgrammaticKeyData, formatDate } from '../../shared/programmaticKeys';

/**
 * Developer API keys (T1): account-level programmatic /v1 keys for the Transcription
 * API. Same list / create / reveal-once / revoke flow as the per-widget
 * ProgrammaticApiKeys, with the policy inverted: these keys reach EVERY channel and
 * collection the user owns (allChannels) and carry write, so they can create
 * collections and ingest videos billed to the wallet. Channel-scoped keys stay on their
 * widget page and are only counted here.
 *
 * Self-contained loading/error state: a /api/keys failure renders inside this section
 * and never blanks the account page around it.
 */

interface DeveloperApiKeysProps {
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
}

const logger = createLogger('DEVELOPER_API_KEYS');

// Developer keys: query + read + write over all channels. The server already accepts
// this (VALID_SCOPES, allChannels with empty channelIds); only the UI mints it.
const DEVELOPER_SCOPES = ['query', 'read', 'write'];
const DEFAULT_RATE_LIMIT = 60;

const errorMessage = (err: unknown, fallback: string): string =>
  err instanceof Error && err.message ? err.message : fallback;

const DeveloperApiKeys: React.FC<DeveloperApiKeysProps> = ({ authenticatedFetch }) => {
  const [apiKeys, setApiKeys] = useState<ProgrammaticKeyData[]>([]);
  const [channelScopedCount, setChannelScopedCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newKeyRevealed, setNewKeyRevealed] = useState<string | null>(null);
  const [newKeyName, setNewKeyName] = useState('');
  const [rateLimit, setRateLimit] = useState(String(DEFAULT_RATE_LIMIT));
  const [expiresOn, setExpiresOn] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [revokedNotice, setRevokedNotice] = useState<string | null>(null);

  const parsedRateLimit = Number(rateLimit);
  const rateLimitValid = Number.isInteger(parsedRateLimit) && parsedRateLimit > 0;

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
      setApiKeys(allKeys.filter(k => k.allChannels));
      setChannelScopedCount(allKeys.filter(k => !k.allChannels).length);
    } catch (err: unknown) {
      logger.error('Error fetching developer API keys', err);
      setError(errorMessage(err, 'Failed to load API keys'));
    } finally {
      setLoading(false);
    }
  };

  const closeCreateModal = () => {
    setShowCreateModal(false);
    setNewKeyName('');
    setRateLimit(String(DEFAULT_RATE_LIMIT));
    setExpiresOn('');
    setCreateError(null);
  };

  const handleCreateKey = async () => {
    if (!newKeyName.trim() || creating || !rateLimitValid) return;

    setCreating(true);
    setCreateError(null);

    try {
      const body: Record<string, unknown> = {
        name: newKeyName.trim(),
        scopes: DEVELOPER_SCOPES,
        allChannels: true,
        channelIds: [],
        rateLimitPerMinute: parsedRateLimit
      };
      if (expiresOn) {
        // End of the chosen day, local time.
        body.expiresAt = new Date(`${expiresOn}T23:59:59`).toISOString();
      }

      const response = await authenticatedFetch('/api/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });

      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.message || 'Failed to create API key');
      }

      const data = await response.json();
      setNewKeyRevealed(data.data.key);
      closeCreateModal();
      await fetchApiKeys();
    } catch (err: unknown) {
      setCreateError(errorMessage(err, 'Failed to create API key'));
    } finally {
      setCreating(false);
    }
  };

  const handleDeleteKey = async (keyId: string) => {
    const revokedName = apiKeys.find(k => k.id === keyId)?.name;
    try {
      const response = await authenticatedFetch(`/api/keys/${keyId}`, {
        method: 'DELETE'
      });

      if (!response.ok) {
        throw new Error('Failed to revoke API key');
      }

      setConfirmDeleteId(null);
      // Revocation deactivates the key; it stays listed with a Revoked status.
      setRevokedNotice(revokedName ? `Key "${revokedName}" revoked.` : 'API key revoked.');
      await fetchApiKeys();
    } catch (err: unknown) {
      setConfirmDeleteId(null);
      setError(errorMessage(err, 'Failed to revoke API key'));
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
    fetchApiKeys();
  }, []);

  if (loading) {
    return (
      <div className="animate-pulse" data-testid="developer-keys-loading">
        <div className="h-20 bg-zinc-200 dark:bg-zinc-700 rounded mb-4"></div>
      </div>
    );
  }

  if (error && apiKeys.length === 0) {
    return (
      <div className="p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
        <Text className="text-red-700 dark:text-red-400">{error}</Text>
        <button
          onClick={fetchApiKeys}
          className="mt-2 text-sm text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-200"
        >
          Try again
        </button>
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-start justify-between gap-4 mb-4">
        <Text className="text-sm text-gray-500 dark:text-gray-400">
          Server-to-server keys (<code className="font-mono">llm_live_</code>) for the Transcription API
          over <code className="font-mono">/v1</code>. A developer key reaches every channel and collection
          you own and can ingest videos billed to your wallet.
        </Text>
        <Button onClick={() => setShowCreateModal(true)}>
          <PlusIcon className="h-4 w-4 mr-1" />
          Create Key
        </Button>
      </div>

      {error && (
        <div className="mb-4 p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
          <Text className="text-red-700 dark:text-red-400">{error}</Text>
        </div>
      )}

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

      {apiKeys.length === 0 ? (
        <div className="text-center py-8">
          <KeyIcon className="h-10 w-10 text-gray-400 mx-auto mb-3" />
          <Text className="text-gray-500 dark:text-gray-400">
            No developer keys yet. Create one to call the Transcription API from your own code.
          </Text>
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
                  <Badge color="amber" className="ml-2">all channels</Badge>
                </TableCell>
                <TableCell>
                  {key.isActive
                    ? <Badge color="green">Active</Badge>
                    : <Badge color="zinc">Revoked</Badge>}
                </TableCell>
                <TableCell>
                  <span className="font-mono text-sm text-gray-600 dark:text-gray-400">{key.keyPrefix}</span>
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
                  {key.isActive ? (
                    <button
                      onClick={() => setConfirmDeleteId(key.id)}
                      className="p-1 hover:bg-gray-100 dark:hover:bg-zinc-800 rounded"
                      title="Revoke key"
                      aria-label={`Revoke ${key.name}`}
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

      {channelScopedCount > 0 && (
        <Text className="mt-4 text-sm text-gray-500 dark:text-gray-400">
          You also have {channelScopedCount} channel-scoped key{channelScopedCount === 1 ? '' : 's'}, managed on
          each widget's page under <a href="/widgets" className="underline text-blue-600 dark:text-blue-400">Widgets</a>.
        </Text>
      )}

      {/* Create Key Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 max-w-md w-full mx-4 shadow-xl dark:surface-raised" role="dialog" aria-label="Create developer key">
            <div className="flex items-center justify-between mb-4">
              <Heading level={3}>Create Developer Key</Heading>
              <button onClick={closeCreateModal} className="p-1 hover:bg-gray-100 dark:hover:bg-zinc-800 rounded" title="Close">
                <XMarkIcon className="h-5 w-5 text-gray-500" />
              </button>
            </div>

            <div className="space-y-4">
              <div className="p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg">
                <Text className="text-sm text-amber-800 dark:text-amber-200">
                  This key can query and read every channel and collection you own, create collections,
                  and ingest videos that are billed to your wallet.
                </Text>
                <div className="mt-2 flex flex-wrap gap-1">
                  {DEVELOPER_SCOPES.map(s => <Badge key={s} color="blue">{s}</Badge>)}
                  <Badge color="amber">all channels</Badge>
                </div>
              </div>
              <div>
                <label htmlFor="developer-key-name" className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">
                  Name <span className="text-red-500">*</span>
                </label>
                <Input
                  id="developer-key-name"
                  value={newKeyName}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewKeyName(e.target.value)}
                  placeholder="e.g., transcription pipeline"
                />
              </div>
              <div>
                <label htmlFor="developer-key-rate" className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">
                  Requests per minute
                </label>
                <Input
                  id="developer-key-rate"
                  type="number"
                  min={1}
                  value={rateLimit}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setRateLimit(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="developer-key-expiry" className="block text-sm font-medium text-gray-700 dark:text-zinc-300 mb-1">
                  Expires on (optional)
                </label>
                <Input
                  id="developer-key-expiry"
                  type="date"
                  value={expiresOn}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setExpiresOn(e.target.value)}
                />
              </div>
              {createError && (
                <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
                  <Text className="text-sm text-red-700 dark:text-red-400">{createError}</Text>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 mt-6">
              <Button outline onClick={closeCreateModal}>Cancel</Button>
              <Button onClick={handleCreateKey} disabled={!newKeyName.trim() || !rateLimitValid || creating}>
                {creating ? 'Creating...' : 'Create Key'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Key Reveal Modal (show-once) */}
      {newKeyRevealed && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 max-w-lg w-full mx-4 shadow-xl dark:surface-raised">
            <div className="flex items-center gap-2 mb-4">
              <CheckIcon className="h-6 w-6 text-green-500" />
              <Heading level={3}>Developer Key Created</Heading>
            </div>
            <div className="mb-4 p-3 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg">
              <Text className="text-yellow-800 dark:text-yellow-200 text-sm font-medium">
                This key will only be shown once. Copy it now and store it securely.
              </Text>
            </div>
            <div className="flex items-center gap-2 p-3 bg-gray-100 dark:bg-zinc-800 rounded-lg mb-4">
              <code className="flex-1 font-mono text-sm text-gray-900 dark:text-gray-100 break-all" data-testid="revealed-key">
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
              <Button onClick={() => { setNewKeyRevealed(null); setCopiedKey(false); }}>Done</Button>
            </div>
          </div>
        </div>
      )}

      {/* Revoke Confirmation Dialog */}
      {confirmDeleteId && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 max-w-sm w-full mx-4 shadow-xl dark:surface-raised">
            <Heading level={3} className="mb-3">Revoke API Key</Heading>
            <Text className="text-gray-600 dark:text-gray-400 mb-6">
              Are you sure? This cannot be undone. Any integration using this key will stop working immediately.
            </Text>
            <div className="flex justify-end gap-2">
              <Button outline onClick={() => setConfirmDeleteId(null)}>Cancel</Button>
              <Button color="red" onClick={() => handleDeleteKey(confirmDeleteId)}>Revoke</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default DeveloperApiKeys;
