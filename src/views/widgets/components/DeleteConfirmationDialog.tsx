import React from 'react';
import { Dialog, DialogTitle, DialogDescription, DialogBody, DialogActions } from '../../../components/dialog';
import { Button } from '../../../components/button';

interface DeleteConfirmationDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  description: string;
  itemNames?: string[];
  isDeleting: boolean;
}

export const DeleteConfirmationDialog: React.FC<DeleteConfirmationDialogProps> = ({
  isOpen,
  onClose,
  onConfirm,
  title,
  description,
  itemNames,
  isDeleting,
}) => (
  <Dialog open={isOpen} onClose={onClose} size="md">
    <DialogTitle>{title}</DialogTitle>
    <DialogDescription>{description}</DialogDescription>
    {itemNames && itemNames.length > 0 && (
      <DialogBody>
        <ul className="list-disc pl-5 text-sm text-zinc-600 dark:text-zinc-400">
          {itemNames.map((name, i) => (
            <li key={i}>{name}</li>
          ))}
        </ul>
      </DialogBody>
    )}
    <DialogActions>
      <Button plain onClick={onClose} disabled={isDeleting}>
        Cancel
      </Button>
      <Button color="red" onClick={onConfirm} disabled={isDeleting}>
        {isDeleting ? 'Deleting...' : 'Delete'}
      </Button>
    </DialogActions>
  </Dialog>
);
