import React, { useState } from 'react';
import { Dialog, DialogTitle, DialogDescription, DialogBody, DialogActions } from './dialog';
import { Button } from './button';
import { Text } from './text';
import { FolderPlusIcon } from '@heroicons/react/20/solid';
import type { Collection } from './collection-selector';

interface CreateCollectionModalProps {
  /** Whether the modal is open */
  isOpen: boolean;
  /** Callback to close the modal */
  onClose: () => void;
  /** Authenticated fetch function for API calls */
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  /** Callback when a collection is created */
  onCollectionCreated: (collection: Collection) => void;
  /** Optional pre-filled name for the collection */
  suggestedName?: string;
}

/**
 * CreateCollectionModal - A dialog for creating new collections
 */
export const CreateCollectionModal: React.FC<CreateCollectionModalProps> = ({
  isOpen,
  onClose,
  authenticatedFetch,
  onCollectionCreated,
  suggestedName = '',
}) => {
  const [name, setName] = useState(suggestedName);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Reset form when modal opens/closes
  React.useEffect(() => {
    if (isOpen) {
      setName(suggestedName);
      setError(null);
      setIsSubmitting(false);
    }
  }, [isOpen, suggestedName]);

  const validateName = (value: string): string | null => {
    if (!value || value.trim().length === 0) {
      return 'Collection name is required';
    }
    if (value.length < 2) {
      return 'Collection name must be at least 2 characters';
    }
    if (value.length > 100) {
      return 'Collection name cannot exceed 100 characters';
    }
    if (!/^[a-zA-Z0-9\s_-]+$/.test(value)) {
      return 'Collection name can only contain letters, numbers, spaces, hyphens, and underscores';
    }
    const reserved = ['default', 'system', 'admin', 'memory', 'test'];
    if (reserved.includes(value.toLowerCase())) {
      return `"${value}" is a reserved name`;
    }
    return null;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // Validate name
    const validationError = validateName(name);
    if (validationError) {
      setError(validationError);
      return;
    }

    setError(null);
    setIsSubmitting(true);

    try {
      const response = await authenticatedFetch('/api/folders/collections', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ name: name.trim() }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message || 'Failed to create collection');
      }

      if (data.success && data.data) {
        onCollectionCreated(data.data);
        onClose();
      } else {
        throw new Error(data.message || 'Failed to create collection');
      }
    } catch (err) {
      console.error('Error creating collection:', err);
      setError(err instanceof Error ? err.message : 'Failed to create collection');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    setName(value);
    // Clear error when user starts typing
    if (error) {
      setError(null);
    }
  };

  return (
    <Dialog open={isOpen} onClose={onClose} size="md">
      <DialogBody>
        <div className="flex items-center mb-4">
          <div className="mr-3 rounded-full bg-blue-100 p-2 dark:bg-blue-900/30">
            <FolderPlusIcon className="h-6 w-6 text-blue-600 dark:text-blue-400" />
          </div>
          <DialogTitle className="!mt-0">Create New Collection</DialogTitle>
        </div>

        <DialogDescription>
          Collections help you organize your content into knowledge bases. Give your collection a descriptive name.
        </DialogDescription>

        <form onSubmit={handleSubmit} className="mt-6">
          <div className="mb-4">
            <label htmlFor="collection-name" className="mb-2 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
              Collection Name
            </label>
            <input
              id="collection-name"
              type="text"
              value={name}
              onChange={handleNameChange}
              placeholder="e.g., Tech Tutorials, Product Documentation"
              className={`w-full rounded-md border px-3 py-2 shadow-sm focus:outline-none focus:ring-2 ${
                error
                  ? 'border-red-300 focus:border-red-500 focus:ring-red-500/50'
                  : 'border-zinc-300 focus:border-blue-500 focus:ring-blue-500/50 dark:border-zinc-600'
              } bg-white dark:bg-zinc-800`}
              disabled={isSubmitting}
              autoFocus
              maxLength={100}
            />
            {error && (
              <p className="mt-2 text-sm text-red-600 dark:text-red-400">{error}</p>
            )}
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Use letters, numbers, spaces, hyphens, or underscores. Max 100 characters.
            </p>
          </div>

          <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-700 dark:bg-zinc-800">
            <Text className="text-sm text-zinc-600 dark:text-zinc-400">
              <strong>Tip:</strong> Create collections for different topics or projects to keep your content organized.
              For example: "Customer Support", "Product Demos", or "Training Materials".
            </Text>
          </div>

          <DialogActions>
            <Button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              color="blue"
              disabled={isSubmitting || !name.trim()}
            >
              {isSubmitting ? (
                <>
                  <svg className="mr-2 h-4 w-4 animate-spin" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                  </svg>
                  Creating...
                </>
              ) : (
                'Create Collection'
              )}
            </Button>
          </DialogActions>
        </form>
      </DialogBody>
    </Dialog>
  );
};

export default CreateCollectionModal;
