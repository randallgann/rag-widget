import React from 'react';
import { Dialog, DialogTitle, DialogDescription, DialogBody, DialogActions } from './dialog';
import { Button } from './button';

/**
 * The confirm-the-price dialog for paid work started from the dashboard (Issue #34 P3): channel
 * video processing, media uploads and widget content. It shows the binding quote ("Process N
 * videos (M min) for $X.XX. Balance $Y.YY.") and only offers Confirm when the balance covers it;
 * otherwise a "Top up" link to Billing. Nothing is charged until Confirm.
 */
export interface PriceConfirmQuote {
  /** e.g. "Process 3 videos (42 min) for $0.42." */
  summary: string;
  /** Exact balance, e.g. "4.98" (shown floored to the cent by the caller). */
  balanceUsd: string;
  sufficientFunds: boolean;
  /** Lines that won't be charged or processed, e.g. "Intro: already processed". */
  notes?: string[];
}

interface PriceConfirmDialogProps {
  open: boolean;
  title: string;
  quote: PriceConfirmQuote | null;
  /** A message above the quote, e.g. "The price changed. Review the new price." */
  notice?: string | null;
  confirmLabel?: string;
  confirming: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export function PriceConfirmDialog({
  open,
  title,
  quote,
  notice,
  confirmLabel = 'Confirm',
  confirming,
  onConfirm,
  onClose,
}: PriceConfirmDialogProps) {
  return (
    <Dialog open={open} onClose={onClose} size="md">
      <DialogTitle>{title}</DialogTitle>
      {notice && (
        <p className="mt-2 text-sm text-amber-700 dark:text-amber-400" role="status" data-testid="price-confirm-notice">
          {notice}
        </p>
      )}
      {quote && (
        <DialogDescription data-testid="price-confirm-summary">
          {quote.summary} Balance ${quote.balanceUsd}.
        </DialogDescription>
      )}
      {quote?.notes && quote.notes.length > 0 && (
        <DialogBody>
          <ul className="list-disc pl-5 text-sm text-zinc-600 dark:text-zinc-400">
            {quote.notes.map((note, i) => (
              <li key={i}>{note}</li>
            ))}
          </ul>
        </DialogBody>
      )}
      {quote && !quote.sufficientFunds && (
        <p className="mt-4 text-sm text-red-700 dark:text-red-400" data-testid="price-confirm-short">
          Your balance doesn&apos;t cover this. Top up to continue.
        </p>
      )}
      <DialogActions>
        <Button plain onClick={onClose} disabled={confirming}>
          Cancel
        </Button>
        {quote && !quote.sufficientFunds ? (
          <Button color="indigo" href="/settings/billing#add-funds">
            Top up
          </Button>
        ) : (
          <Button color="indigo" onClick={onConfirm} disabled={confirming || !quote}>
            {confirming ? 'Starting…' : confirmLabel}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
