import React, { useState, useEffect } from 'react';
import { createLogger } from '../../../utils/logger';
import { Heading } from '../../../components/heading';
import { Text } from '../../../components/text';
import { Button } from '../../../components/button';
import { Input } from '../../../components/input';
import { Table, TableHead, TableRow, TableHeader, TableBody, TableCell } from '../../../components/table';
import {
  KeyIcon,
  TrashIcon,
  PlusIcon,
  ClipboardDocumentIcon,
  CheckIcon,
  XMarkIcon
} from '@heroicons/react/16/solid';

interface ApiKeyData {
  id: string;
  name: string;
  keyPrefix: string;
  createdAt: string;
}

interface WidgetApiKeysProps {
  widgetId: string;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
}

const logger = createLogger('WIDGET_API_KEYS');

const KEY_LIMIT = 10;

const formatDate = (dateString: string): string => {
  try {
    return new Date(dateString).toLocaleDateString();
  } catch {
    return 'Unknown';
  }
};

const WidgetApiKeys: React.FC<WidgetApiKeysProps> = ({ widgetId, authenticatedFetch }) => {
  const [apiKeys, setApiKeys] = useState<ApiKeyData[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newKeyRevealed, setNewKeyRevealed] = useState<string | null>(null);
  const [newKeyName, setNewKeyName] = useState('');
  const [creating, setCreating] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const fetchApiKeys = async () => {
    try {
      setLoading(true);
      setError(null);
      const response = await authenticatedFetch(`/api/widgets/${widgetId}/api-keys`);
      if (!response.ok) {
        throw new Error('Failed to fetch API keys');
      }
      const data = await response.json();
      setApiKeys(data.data?.apiKeys || []);
    } catch (err: any) {
      logger.error('Error fetching API keys', err);
      setError(err.message || 'Failed to load API keys');
    } finally {
      setLoading(false);
    }
  };

  const handleCreateKey = async () => {
    if (!newKeyName.trim() || creating) return;

    setCreating(true);
    setError(null);

    try {
      const response = await authenticatedFetch(`/api/widgets/${widgetId}/api-keys`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newKeyName.trim() })
      });

      if (!response.ok) {
        const data = await response.json();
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
    try {
      const response = await authenticatedFetch(`/api/widgets/${widgetId}/api-keys/${keyId}`, {
        method: 'DELETE'
      });

      if (!response.ok) {
        throw new Error('Failed to delete API key');
      }

      setConfirmDeleteId(null);
      await fetchApiKeys();
    } catch (err: any) {
      setError(err.message || 'Failed to delete API key');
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
  }, [widgetId]);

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
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <KeyIcon className="h-5 w-5 text-blue-600" />
          <Heading level={3}>API Keys</Heading>
        </div>
        {apiKeys.length >= KEY_LIMIT ? (
          <Text className="text-sm text-gray-500 dark:text-gray-400">
            You've reached the maximum of 10 keys for this widget.
          </Text>
        ) : (
          <Button onClick={() => setShowCreateModal(true)}>
            <PlusIcon className="h-4 w-4 mr-1" />
            Create API Key
          </Button>
        )}
      </div>

      {/* Error message */}
      {error && (
        <div className="mb-4 p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
          <Text className="text-red-700 dark:text-red-400">{error}</Text>
        </div>
      )}

      {/* API Keys Table or Empty State */}
      {apiKeys.length === 0 ? (
        <div className="text-center py-12">
          <KeyIcon className="h-12 w-12 text-gray-400 mx-auto mb-4" />
          <Heading level={3} className="mb-2">No API keys yet</Heading>
          <Text className="text-gray-500 dark:text-gray-400 mb-4">
            Create an API key to enable access to this widget.
          </Text>
          <Button onClick={() => setShowCreateModal(true)}>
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
              <TableHeader>Created</TableHeader>
              <TableHeader>Actions</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {apiKeys.map(key => (
              <TableRow key={key.id}>
                <TableCell className="font-medium">{key.name}</TableCell>
                <TableCell>
                  <span className="font-mono text-sm text-gray-600 dark:text-gray-400">
                    {key.keyPrefix}
                  </span>
                </TableCell>
                <TableCell>
                  <Text className="text-sm">{formatDate(key.createdAt)}</Text>
                </TableCell>
                <TableCell>
                  <button
                    onClick={() => setConfirmDeleteId(key.id)}
                    className="p-1 hover:bg-gray-100 dark:hover:bg-zinc-800 rounded"
                    title="Delete key"
                  >
                    <TrashIcon className="h-4 w-4 text-red-500" />
                  </button>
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
              <Heading level={3}>Create API Key</Heading>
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
                  placeholder="e.g., Production Key"
                  onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
                    if (e.key === 'Enter' && newKeyName.trim() && !creating) {
                      handleCreateKey();
                    }
                  }}
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 mt-6">
              <Button outline onClick={() => { setShowCreateModal(false); setNewKeyName(''); setError(null); }}>
                Cancel
              </Button>
              <Button
                onClick={handleCreateKey}
                disabled={!newKeyName.trim() || creating}
              >
                {creating ? 'Creating...' : 'Create Key'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Key Reveal Modal */}
      {newKeyRevealed && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-zinc-900 rounded-lg p-6 max-w-lg w-full mx-4 shadow-xl">
            <div className="flex items-center gap-2 mb-4">
              <CheckIcon className="h-6 w-6 text-green-500" />
              <Heading level={3}>API Key Created</Heading>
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

      {/* Delete Confirmation Dialog */}
      {confirmDeleteId && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-zinc-900 rounded-lg p-6 max-w-sm w-full mx-4 shadow-xl">
            <Heading level={3} className="mb-3">Delete API Key</Heading>
            <Text className="text-gray-600 dark:text-gray-400 mb-6">
              Are you sure? This cannot be undone. Any integrations using this key will stop working.
            </Text>
            <div className="flex justify-end gap-2">
              <Button outline onClick={() => setConfirmDeleteId(null)}>
                Cancel
              </Button>
              <Button
                color="red"
                onClick={() => handleDeleteKey(confirmDeleteId)}
              >
                Delete
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default WidgetApiKeys;
