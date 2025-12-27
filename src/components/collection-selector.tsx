import React, { useState, useEffect } from 'react';
import { Button } from './button';
import { Text } from './text';
import { Heading } from './heading';
import {
  FolderIcon,
  PlusIcon,
  CheckIcon,
} from '@heroicons/react/20/solid';

/**
 * Collection data structure returned from the API
 */
export interface Collection {
  id: string;
  name: string;
  slug: string;
  contentType: 'youtube' | 'upload' | 'mixed';
  channelCount: number;
  uploadCount: number;
  itemCount: number;
  createdAt: string;
  updatedAt: string;
}

interface CollectionSelectorProps {
  /** Authenticated fetch function for API calls */
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  /** Currently selected collection ID */
  selectedCollectionId: string | null;
  /** Callback when a collection is selected */
  onSelect: (collectionId: string | null) => void;
  /** Callback to open the create collection modal */
  onCreateNew: () => void;
  /** Whether to show the "auto-create" option */
  showAutoCreate?: boolean;
  /** The name that would be used for auto-created collection */
  autoCreateName?: string;
  /** Callback when auto-create is selected */
  onAutoCreateSelect?: () => void;
}

/**
 * CollectionSelector component for choosing a collection/folder to add content to.
 * Displays existing collections and allows creating new ones.
 */
export const CollectionSelector: React.FC<CollectionSelectorProps> = ({
  authenticatedFetch,
  selectedCollectionId,
  onSelect,
  onCreateNew,
  showAutoCreate = true,
  autoCreateName,
  onAutoCreateSelect,
}) => {
  const [collections, setCollections] = useState<Collection[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [useAutoCreate, setUseAutoCreate] = useState(showAutoCreate && !selectedCollectionId);

  // Sync internal useAutoCreate state with parent's selectedCollectionId prop
  // When a collection is selected externally (e.g., after creating via modal), update internal state
  useEffect(() => {
    if (selectedCollectionId) {
      setUseAutoCreate(false);
    } else if (showAutoCreate) {
      setUseAutoCreate(true);
    }
  }, [selectedCollectionId, showAutoCreate]);

  // Fetch collections function
  const fetchCollections = async () => {
    try {
      setLoading(true);
      setError(null);

      const response = await authenticatedFetch('/api/folders/collections');

      if (!response.ok) {
        throw new Error('Failed to fetch collections');
      }

      const data = await response.json();

      if (data.success && data.data?.collections) {
        setCollections(data.data.collections);
      } else {
        throw new Error(data.message || 'Failed to fetch collections');
      }
    } catch (err) {
      console.error('Error fetching collections:', err);
      setError(err instanceof Error ? err.message : 'Failed to load collections');
    } finally {
      setLoading(false);
    }
  };

  // Fetch collections on mount
  useEffect(() => {
    fetchCollections();
  }, [authenticatedFetch]);

  // Refetch collections when selectedCollectionId changes to a value not in current list
  // This handles the case when a new collection is created via the modal
  useEffect(() => {
    if (selectedCollectionId && !collections.find(c => c.id === selectedCollectionId)) {
      fetchCollections();
    }
  }, [selectedCollectionId]);

  const handleAutoCreateToggle = () => {
    if (!useAutoCreate) {
      // Switching to auto-create
      setUseAutoCreate(true);
      onSelect(null); // Clear any selected collection
      onAutoCreateSelect?.();
    }
  };

  const handleCollectionSelect = (collectionId: string) => {
    setUseAutoCreate(false);
    onSelect(collectionId);
  };

  if (loading) {
    return (
      <div className="py-6">
        <div className="flex items-center justify-center">
          <svg className="h-6 w-6 animate-spin text-blue-600" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
          </svg>
          <span className="ml-2 text-sm text-zinc-600 dark:text-zinc-400">Loading collections...</span>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="py-6">
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 dark:border-red-900 dark:bg-red-900/20">
          <Text className="text-sm text-red-700 dark:text-red-300">{error}</Text>
          <Button
            className="mt-2"
            onClick={() => window.location.reload()}
          >
            Retry
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="py-4">
      <Heading level={4} className="mb-4">Select a Collection</Heading>
      <Text className="mb-4 text-sm text-zinc-600 dark:text-zinc-400">
        Collections organize your content into knowledge bases. Each collection can contain YouTube channels and uploaded documents.
      </Text>

      <div className="space-y-2">
        {/* Auto-create option */}
        {showAutoCreate && autoCreateName && (
          <button
            onClick={handleAutoCreateToggle}
            className={`w-full rounded-lg border-2 p-4 text-left transition-all ${
              useAutoCreate
                ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20'
                : 'border-zinc-200 bg-white hover:border-blue-300 dark:border-zinc-700 dark:bg-zinc-800'
            }`}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center">
                <div className={`mr-3 rounded-full p-2 ${
                  useAutoCreate
                    ? 'bg-blue-100 text-blue-600 dark:bg-blue-900/50 dark:text-blue-400'
                    : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-700 dark:text-zinc-400'
                }`}>
                  <FolderIcon className="h-5 w-5" />
                </div>
                <div>
                  <div className="font-medium text-zinc-900 dark:text-white">
                    Create "{autoCreateName}"
                  </div>
                  <div className="text-sm text-zinc-500 dark:text-zinc-400">
                    New collection (recommended)
                  </div>
                </div>
              </div>
              {useAutoCreate && (
                <CheckIcon className="h-5 w-5 text-blue-600 dark:text-blue-400" />
              )}
            </div>
          </button>
        )}

        {/* Existing collections */}
        {collections.length > 0 && (
          <>
            <div className="relative my-4">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-zinc-200 dark:border-zinc-700"></div>
              </div>
              <div className="relative flex justify-center">
                <span className="bg-white px-2 text-sm text-zinc-500 dark:bg-zinc-900 dark:text-zinc-400">
                  Or add to existing collection
                </span>
              </div>
            </div>

            <div className="max-h-48 space-y-2 overflow-y-auto">
              {collections.map((collection) => (
                <button
                  key={collection.id}
                  onClick={() => handleCollectionSelect(collection.id)}
                  className={`w-full rounded-lg border-2 p-4 text-left transition-all ${
                    selectedCollectionId === collection.id && !useAutoCreate
                      ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20'
                      : 'border-zinc-200 bg-white hover:border-blue-300 dark:border-zinc-700 dark:bg-zinc-800'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center">
                      <div className={`mr-3 rounded-full p-2 ${
                        selectedCollectionId === collection.id && !useAutoCreate
                          ? 'bg-blue-100 text-blue-600 dark:bg-blue-900/50 dark:text-blue-400'
                          : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-700 dark:text-zinc-400'
                      }`}>
                        <FolderIcon className="h-5 w-5" />
                      </div>
                      <div>
                        <div className="font-medium text-zinc-900 dark:text-white">
                          {collection.name}
                        </div>
                        <div className="text-sm text-zinc-500 dark:text-zinc-400">
                          {collection.itemCount} item{collection.itemCount !== 1 ? 's' : ''}
                          {collection.channelCount > 0 && ` • ${collection.channelCount} channel${collection.channelCount !== 1 ? 's' : ''}`}
                          {collection.uploadCount > 0 && ` • ${collection.uploadCount} upload${collection.uploadCount !== 1 ? 's' : ''}`}
                        </div>
                      </div>
                    </div>
                    {selectedCollectionId === collection.id && !useAutoCreate && (
                      <CheckIcon className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                    )}
                  </div>
                </button>
              ))}
            </div>
          </>
        )}

        {/* Create new collection button */}
        <button
          onClick={onCreateNew}
          className="mt-4 flex w-full items-center justify-center rounded-lg border-2 border-dashed border-zinc-300 p-4 text-zinc-600 transition-all hover:border-blue-400 hover:text-blue-600 dark:border-zinc-600 dark:text-zinc-400 dark:hover:border-blue-500 dark:hover:text-blue-400"
        >
          <PlusIcon className="mr-2 h-5 w-5" />
          Create New Collection
        </button>
      </div>

      {collections.length === 0 && !showAutoCreate && (
        <div className="mt-4 rounded-lg border border-zinc-200 bg-zinc-50 p-4 text-center dark:border-zinc-700 dark:bg-zinc-800">
          <Text className="text-sm text-zinc-600 dark:text-zinc-400">
            You don't have any collections yet. Create your first one to get started!
          </Text>
        </div>
      )}
    </div>
  );
};

export default CollectionSelector;
