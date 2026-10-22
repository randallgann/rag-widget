import React, { useState, useEffect } from 'react';
import clsx from 'clsx';
import { Button } from './button';
import { formatBalanceUsd } from './token-balance';

/**
 * The balance notice (Issue #34), in place of the old token-trial banner: new accounts start
 * with $5, so there is no trial. Shown only when the balance needs attention: low (under $1),
 * empty, or carrying the payment_required debt flag. Data comes from GET /api/billing/trial-status.
 */

export type BalanceStatus = 'funded' | 'low' | 'empty' | 'payment_required';

interface BalanceStatusData {
  status: BalanceStatus;
  balanceUsdMicros: number;
  subscriptionStatus: string;
}

interface TrialStatusProps {
  data?: BalanceStatusData | null;
  className?: string;
  onUpgradeClick?: () => void;
  showUpgradeButton?: boolean;
  loading?: boolean;
  error?: string | null;
}

function noticeFor(data: BalanceStatusData) {
  const balance = `$${formatBalanceUsd(data.balanceUsdMicros)}`;
  switch (data.status) {
    case 'payment_required':
      return { color: 'red' as const, title: 'Top-up needed', message: `Your account needs a top-up before it can be charged. Your balance is ${balance}.`, critical: true };
    case 'empty':
      return { color: 'red' as const, title: 'Balance empty', message: 'Your balance is $0.00. Add funds to keep chatting and transcribing.', critical: true };
    case 'low':
      return { color: 'amber' as const, title: 'Low balance', message: `Your balance is ${balance}. Chat answers cost $0.02 each.`, critical: false };
    default:
      return null;
  }
}

function alertClasses(color: 'red' | 'amber') {
  return color === 'red'
    ? 'bg-red-50 dark:bg-red-500/10 border-red-200 dark:border-red-500/30 text-red-700 dark:text-red-400'
    : 'bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/30 text-amber-700 dark:text-amber-400';
}

export function TrialStatus({
  data = null,
  className,
  onUpgradeClick,
  showUpgradeButton = true,
  loading = false,
  error = null
}: TrialStatusProps) {
  if (loading) {
    return (
      <div className={clsx('animate-pulse', className)}>
        <div className="p-4 border border-gray-200 dark:border-border rounded-lg">
          <div className="h-6 bg-gray-200 dark:bg-muted rounded w-32 mb-2"></div>
          <div className="h-4 bg-gray-200 dark:bg-muted rounded w-48"></div>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className={clsx('p-4 bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/30 rounded-lg text-red-700 dark:text-red-400', className)}>
        <p>{error}</p>
      </div>
    );
  }

  const notice = data ? noticeFor(data) : null;
  if (!notice) {
    return null;
  }

  return (
    <div className={clsx('p-4 border rounded-lg', alertClasses(notice.color), className)} data-testid="balance-notice">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-medium">{notice.title}</h3>
          <p className="mt-1 text-sm">{notice.message}</p>
        </div>
        {showUpgradeButton && onUpgradeClick && (
          <div className="ml-4">
            <Button color={notice.critical ? 'red' : 'amber'} onClick={onUpgradeClick} className="text-sm">
              Add funds
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

// Compact notification version for headers/navbars
export function TrialNotification({
  className,
  onUpgradeClick
}: Pick<TrialStatusProps, 'className' | 'onUpgradeClick'>) {
  const [data, setData] = useState<BalanceStatusData | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    const fetchStatus = async () => {
      try {
        const response = await fetch('/api/billing/trial-status', {
          credentials: 'include'
        });
        if (response.ok) {
          const json = await response.json();
          setData(json.data);
        }
      } catch (err) {
        console.error('Error fetching balance status:', err);
      }
    };

    fetchStatus();
  }, []);

  const notice = data ? noticeFor(data) : null;
  if (dismissed || !notice) {
    return null;
  }

  return (
    <div className={clsx('flex items-center justify-between p-3 text-sm border rounded-lg', alertClasses(notice.color), className)}>
      <span>{notice.message}</span>
      <div className="flex items-center space-x-2">
        {onUpgradeClick && (
          <Button color="amber" onClick={onUpgradeClick} className="text-xs px-2 py-1">
            Add funds
          </Button>
        )}
        <button
          onClick={() => setDismissed(true)}
          className="opacity-70 hover:opacity-100"
          aria-label="Dismiss"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
    </div>
  );
}
