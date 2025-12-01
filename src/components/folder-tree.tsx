import React, { useState, useCallback } from 'react';
import { Button } from './button';
import { Text } from './text';
import { Input } from './input';
import { Dialog, DialogActions, DialogBody, DialogDescription, DialogTitle } from './dialog';
import { Field, Label } from './fieldset';
import {
  FolderIcon,
  FolderOpenIcon,
  ChevronRightIcon,
  ChevronDownIcon,
  PlusIcon,
  PencilIcon,
  TrashIcon,
  VideoCameraIcon,
  CloudArrowUpIcon,
  DocumentIcon
} from '@heroicons/react/24/outline';
import { Folder } from '../contexts/UploadContext';
import clsx from 'clsx';

interface FolderTreeProps {
  folders: Folder[];
  selectedFolderId?: string;
  onSelectFolder: (folderId: string | undefined) => void;
  onCreateFolder: (name: string, parentId?: string) => Promise<Folder>;
  onDeleteFolder?: (folderId: string) => Promise<void>;
  onRenameFolder?: (folderId: string, newName: string) => Promise<void>;
  showActions?: boolean;
  className?: string;
}

interface FolderNodeProps {
  folder: Folder;
  level: number;
  isSelected: boolean;
  isExpanded: boolean;
  onToggle: () => void;
  onSelect: () => void;
  onCreateSubfolder?: () => void;
  onRename?: () => void;
  onDelete?: () => void;
  showActions?: boolean;
}

const FolderNode: React.FC<FolderNodeProps> = ({
  folder,
  level,
  isSelected,
  isExpanded,
  onToggle,
  onSelect,
  onCreateSubfolder,
  onRename,
  onDelete,
  showActions
}) => {
  const getContentTypeIcon = () => {
    switch (folder.contentType) {
      case 'youtube':
        return <VideoCameraIcon className="w-3 h-3 text-red-500" />;
      case 'upload':
        return <CloudArrowUpIcon className="w-3 h-3 text-blue-500" />;
      case 'mixed':
        return <DocumentIcon className="w-3 h-3 text-purple-500" />;
      default:
        return null;
    }
  };

  return (
    <div
      className={clsx(
        'group flex items-center justify-between px-2 py-1.5 rounded-md cursor-pointer transition-colors',
        {
          'bg-blue-50 dark:bg-blue-900/20': isSelected,
          'hover:bg-gray-50 dark:hover:bg-zinc-800': !isSelected
        }
      )}
      style={{ paddingLeft: `${level * 1.5 + 0.5}rem` }}
      onClick={onSelect}
    >
      <div className="flex items-center space-x-2 flex-1">
        <button
          onClick={(e) => {
            e.stopPropagation();
            onToggle();
          }}
          className="p-0.5 hover:bg-gray-200 dark:hover:bg-zinc-700 rounded transition-colors"
        >
          {folder.children && folder.children.length > 0 ? (
            isExpanded ? (
              <ChevronDownIcon className="w-4 h-4 text-gray-500" />
            ) : (
              <ChevronRightIcon className="w-4 h-4 text-gray-500" />
            )
          ) : (
            <div className="w-4 h-4" />
          )}
        </button>
        
        {isExpanded ? (
          <FolderOpenIcon className={clsx(
            'w-5 h-5',
            isSelected ? 'text-blue-600 dark:text-blue-400' : 'text-gray-600 dark:text-gray-400'
          )} />
        ) : (
          <FolderIcon className={clsx(
            'w-5 h-5',
            isSelected ? 'text-blue-600 dark:text-blue-400' : 'text-gray-600 dark:text-gray-400'
          )} />
        )}
        
        <Text className={clsx(
          'font-medium',
          isSelected && 'text-blue-700 dark:text-blue-300'
        )}>
          {folder.name}
        </Text>
        
        {getContentTypeIcon()}
      </div>
      
      {showActions && (
        <div className="flex items-center space-x-1 opacity-0 group-hover:opacity-100 transition-opacity">
          {onCreateSubfolder && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onCreateSubfolder();
              }}
              className="p-1 hover:bg-gray-200 dark:hover:bg-zinc-700 rounded transition-colors"
              title="Create subfolder"
            >
              <PlusIcon className="w-3 h-3 text-gray-500" />
            </button>
          )}
          {onRename && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onRename();
              }}
              className="p-1 hover:bg-gray-200 dark:hover:bg-zinc-700 rounded transition-colors"
              title="Rename folder"
            >
              <PencilIcon className="w-3 h-3 text-gray-500" />
            </button>
          )}
          {onDelete && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onDelete();
              }}
              className="p-1 hover:bg-red-100 dark:hover:bg-red-900/20 rounded transition-colors"
              title="Delete folder"
            >
              <TrashIcon className="w-3 h-3 text-red-500" />
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export const FolderTree: React.FC<FolderTreeProps> = ({
  folders,
  selectedFolderId,
  onSelectFolder,
  onCreateFolder,
  onDeleteFolder,
  onRenameFolder,
  showActions = true,
  className
}) => {
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());
  const [createDialogParent, setCreateDialogParent] = useState<string | null | undefined>(undefined);
  const [renameDialog, setRenameDialog] = useState<{ id: string; name: string } | null>(null);
  const [deleteDialogId, setDeleteDialogId] = useState<string | null>(null);
  const [newFolderName, setNewFolderName] = useState('');

  // Build folder tree structure
  const buildFolderTree = useCallback((folders: Folder[], parentId?: string | null): Folder[] => {
    // Handle both null and undefined for root folders
    const filtered = folders.filter(f =>
      (parentId === undefined || parentId === null)
        ? (f.parentId === null || f.parentId === undefined)
        : f.parentId === parentId
    );
    return filtered
      .map(folder => ({
        ...folder,
        children: buildFolderTree(folders, folder.id)
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, []);

  const folderTree = buildFolderTree(folders, null); // Use null instead of undefined

  // Toggle folder expansion
  const toggleFolder = useCallback((folderId: string) => {
    setExpandedFolders(prev => {
      const newSet = new Set(prev);
      if (newSet.has(folderId)) {
        newSet.delete(folderId);
      } else {
        newSet.add(folderId);
      }
      return newSet;
    });
  }, []);

  // Handle create folder
  const handleCreateFolder = useCallback(async () => {
    if (!newFolderName.trim()) return;
    
    try {
      await onCreateFolder(newFolderName, createDialogParent || undefined);
      setNewFolderName('');
      setCreateDialogParent(undefined);
      
      // Expand parent folder if exists
      if (createDialogParent) {
        setExpandedFolders(prev => new Set([...prev, createDialogParent]));
      }
    } catch (error) {
      console.error('Failed to create folder:', error);
    }
  }, [newFolderName, createDialogParent, onCreateFolder]);

  // Handle rename folder
  const handleRenameFolder = useCallback(async () => {
    if (!renameDialog || !renameDialog.name.trim()) return;
    
    try {
      if (onRenameFolder) {
        await onRenameFolder(renameDialog.id, renameDialog.name);
      }
      setRenameDialog(null);
    } catch (error) {
      console.error('Failed to rename folder:', error);
    }
  }, [renameDialog, onRenameFolder]);

  // Handle delete folder
  const handleDeleteFolder = useCallback(async () => {
    if (!deleteDialogId || !onDeleteFolder) return;
    
    try {
      await onDeleteFolder(deleteDialogId);
      setDeleteDialogId(null);
      
      // Clear selection if deleted folder was selected
      if (selectedFolderId === deleteDialogId) {
        onSelectFolder(undefined);
      }
    } catch (error) {
      console.error('Failed to delete folder:', error);
    }
  }, [deleteDialogId, selectedFolderId, onDeleteFolder, onSelectFolder]);

  // Render folder tree recursively
  const renderFolderTree = (folders: Folder[], level: number = 0) => {
    return folders.map(folder => (
      <div key={folder.id}>
        <FolderNode
          folder={folder}
          level={level}
          isSelected={selectedFolderId === folder.id}
          isExpanded={expandedFolders.has(folder.id)}
          onToggle={() => toggleFolder(folder.id)}
          onSelect={() => onSelectFolder(folder.id)}
          onCreateSubfolder={showActions ? () => setCreateDialogParent(folder.id) : undefined}
          onRename={showActions && onRenameFolder ? () => setRenameDialog({ id: folder.id, name: folder.name }) : undefined}
          onDelete={showActions && onDeleteFolder ? () => setDeleteDialogId(folder.id) : undefined}
          showActions={showActions}
        />
        {folder.children && expandedFolders.has(folder.id) && (
          <div>
            {renderFolderTree(folder.children, level + 1)}
          </div>
        )}
      </div>
    ));
  };

  return (
    <div className={clsx('space-y-1', className)}>
      {/* Root level actions */}
      <div className="flex items-center justify-between px-2 py-2 border-b border-gray-200 dark:border-zinc-700">
        <Text className="font-medium text-sm text-gray-700 dark:text-gray-300">Folders</Text>
        {showActions && (
          <Button
            plain
            onClick={() => setCreateDialogParent(null)}
            className="p-1"
          >
            <PlusIcon className="w-4 h-4" />
          </Button>
        )}
      </div>
      
      {/* All Files option */}
      <div
        className={clsx(
          'flex items-center space-x-2 px-2 py-1.5 rounded-md cursor-pointer transition-colors',
          {
            'bg-blue-50 dark:bg-blue-900/20': !selectedFolderId,
            'hover:bg-gray-50 dark:hover:bg-zinc-800': selectedFolderId
          }
        )}
        onClick={() => onSelectFolder(undefined)}
      >
        <div className="w-4 h-4" />
        <DocumentIcon className={clsx(
          'w-5 h-5',
          !selectedFolderId ? 'text-blue-600 dark:text-blue-400' : 'text-gray-600 dark:text-gray-400'
        )} />
        <Text className={clsx(
          'font-medium',
          !selectedFolderId && 'text-blue-700 dark:text-blue-300'
        )}>
          All Files
        </Text>
      </div>
      
      {/* Folder tree */}
      {folderTree.length > 0 ? (
        renderFolderTree(folderTree)
      ) : (
        <div className="px-2 py-4">
          <Text className="text-sm text-gray-500 dark:text-gray-400 italic">
            No folders yet
          </Text>
        </div>
      )}
      
      {/* Create Folder Dialog */}
      {createDialogParent !== undefined && (
        <Dialog open={true} onClose={() => setCreateDialogParent(undefined)}>
          <DialogTitle>Create New Folder</DialogTitle>
          <DialogDescription>
            {createDialogParent
              ? `Create a subfolder in "${folders.find(f => f.id === createDialogParent)?.name}"`
              : 'Create a new root folder'}
          </DialogDescription>
          <DialogBody>
            <Field>
              <Label>Folder Name</Label>
              <Input
                value={newFolderName}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewFolderName(e.target.value)}
                placeholder="Enter folder name"
                autoFocus
                onKeyPress={(e: React.KeyboardEvent) => {
                  if (e.key === 'Enter') {
                    handleCreateFolder();
                  }
                }}
              />
            </Field>
          </DialogBody>
          <DialogActions>
            <Button plain onClick={() => {
              setCreateDialogParent(undefined);
              setNewFolderName('');
            }}>
              Cancel
            </Button>
            <Button color="blue" onClick={handleCreateFolder}>
              Create Folder
            </Button>
          </DialogActions>
        </Dialog>
      )}
      
      {/* Rename Folder Dialog */}
      {renameDialog && (
        <Dialog open={true} onClose={() => setRenameDialog(null)}>
          <DialogTitle>Rename Folder</DialogTitle>
          <DialogDescription>
            Enter a new name for the folder
          </DialogDescription>
          <DialogBody>
            <Field>
              <Label>Folder Name</Label>
              <Input
                value={renameDialog.name}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => 
                  setRenameDialog({ ...renameDialog, name: e.target.value })}
                placeholder="Enter folder name"
                autoFocus
                onKeyPress={(e: React.KeyboardEvent) => {
                  if (e.key === 'Enter') {
                    handleRenameFolder();
                  }
                }}
              />
            </Field>
          </DialogBody>
          <DialogActions>
            <Button plain onClick={() => setRenameDialog(null)}>
              Cancel
            </Button>
            <Button color="blue" onClick={handleRenameFolder}>
              Rename
            </Button>
          </DialogActions>
        </Dialog>
      )}
      
      {/* Delete Folder Dialog */}
      {deleteDialogId && (
        <Dialog open={true} onClose={() => setDeleteDialogId(null)}>
          <DialogTitle>Delete Folder</DialogTitle>
          <DialogDescription>
            Are you sure you want to delete "{folders.find(f => f.id === deleteDialogId)?.name}"? 
            This will also delete all subfolders and their contents.
          </DialogDescription>
          <DialogActions>
            <Button plain onClick={() => setDeleteDialogId(null)}>
              Cancel
            </Button>
            <Button color="red" onClick={handleDeleteFolder}>
              Delete Folder
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </div>
  );
};

export default FolderTree;