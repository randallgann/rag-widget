import React, { useState, useEffect } from 'react';
import clsx from 'clsx';
import { Badge } from './badge';
import { Button } from './button';

/**
 * The wallet badge (Issue #34 D1): one prepaid dollar balance, shown as "Balance $X.XX". The
 * balance is floored to the cent so the dashboard never shows more than the user has.
 */

/** Below $1 the badge warns; below one chat answer ($0.02) it is critical. */
const LOW_BALANCE_USD_MICROS = 1_000_000;
const CRITICAL_BALANCE_USD_MICROS = 20_000;

/** 1_234_567 -> "1.23" (floored to the cent). */
export function formatBalanceUsd(balanceUsdMicros: number): string {
  const cents = Math.floor(Math.max(0, balanceUsdMicros) / 10_000);
  return `${Math.floor(cents / 100).toLocaleString()}.${String(cents % 100).padStart(2, '0')}`;
}

interface WalletData {
  balanceUsdMicros: number;
  subscriptionStatus: string;
}

interface TokenBalanceProps {
  className?: string;
  /** The wallet in USD micros (1 USD = 1,000,000). */
  balanceUsdMicros?: number;
  subscriptionStatus?: string;
  onLowBalance?: (balanceUsdMicros: number) => void;
  onAddTokensClick?: () => void;
  showAddButton?: boolean;
  loading?: boolean;
  error?: string | null;
}

export function TokenBalance({
  className,
  balanceUsdMicros = 0,
  subscriptionStatus = 'active',
  onLowBalance,
  onAddTokensClick,
  showAddButton = false,
  loading = false,
  error = null
}: TokenBalanceProps) {
  // Component receives data as props - no internal fetching

  // Check for low balance on prop change
  useEffect(() => {
    if (balanceUsdMicros < LOW_BALANCE_USD_MICROS && onLowBalance) {
      onLowBalance(balanceUsdMicros);
    }
  }, [balanceUsdMicros, onLowBalance]);

  if (loading) {
    return (
      <div className={clsx('animate-pulse', className)}>
        <div className="flex items-center space-x-2">
          <div className="h-6 bg-gray-200 dark:bg-muted rounded w-20"></div>
          <div className="h-4 bg-gray-200 dark:bg-muted rounded w-16"></div>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className={clsx('text-red-600 text-sm', className)}>
        {error}
      </div>
    );
  }

  const isLowBalance = balanceUsdMicros < LOW_BALANCE_USD_MICROS;
  const isCriticalBalance = balanceUsdMicros < CRITICAL_BALANCE_USD_MICROS || subscriptionStatus === 'payment_required';

  const getBalanceColor = () => {
    if (isCriticalBalance) return 'red';
    if (isLowBalance) return 'amber';
    return 'green';
  };

  const getBalanceIcon = () => {
    if (isCriticalBalance) {
      return (
        <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
          <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
        </svg>
      );
    }
    if (isLowBalance) {
      return (
        <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
          <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
        </svg>
      );
    }
    return null;
  };

  return (
    <div className={clsx('flex items-center justify-between', className)}>
      <div className="flex items-center space-x-3">
        <Badge color={getBalanceColor()} className="flex items-center space-x-1" data-testid="wallet-balance">
          {getBalanceIcon()}
          <span className="font-medium">
            Balance ${formatBalanceUsd(balanceUsdMicros)}
          </span>
        </Badge>
      </div>

      {showAddButton && onAddTokensClick && (
        <Button
          outline
          onClick={onAddTokensClick}
          className={clsx(
            'text-sm',
            isCriticalBalance && 'animate-pulse bg-red-600 border-red-600 text-white hover:bg-red-700'
          )}
        >
          {isCriticalBalance ? 'Add funds now' : 'Add funds'}
        </Button>
      )}
    </div>
  );
}

// Compact version for use in headers/navbars
export function TokenBalanceCompact({
  className,
  onAddTokensClick,
  showAddButton = false
}: Pick<TokenBalanceProps, 'className' | 'onAddTokensClick' | 'showAddButton'>) {
  const [wallet, setWallet] = useState<WalletData | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchBalance = async () => {
      try {
        const response = await fetch('/api/billing/balance', {
          credentials: 'include'
        });

        if (response.ok) {
          const data = await response.json();
          setWallet(data.data);
        }
      } catch (err) {
        console.error('Error fetching balance:', err);
      } finally {
        setLoading(false);
      }
    };

    fetchBalance();
  }, []);

  if (loading) {
    return (
      <div className={clsx('animate-pulse', className)}>
        <div className="h-5 bg-gray-200 dark:bg-muted rounded w-16"></div>
      </div>
    );
  }

  if (!wallet) {
    return null;
  }

  const isLowBalance = wallet.balanceUsdMicros < LOW_BALANCE_USD_MICROS;

  return (
    <div className={clsx('flex items-center space-x-2', className)}>
      <div className="flex items-center space-x-1 text-sm text-gray-600 dark:text-gray-300">
        <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
          <path d="M4 4a2 2 0 00-2 2v4a2 2 0 002 2V6h10a2 2 0 00-2-2H4zm2 6a2 2 0 012-2h8a2 2 0 012 2v4a2 2 0 01-2 2H8a2 2 0 01-2-2v-4zm6 4a2 2 0 100-4 2 2 0 000 4z" />
        </svg>
        <span className={clsx(
          'font-medium',
          isLowBalance && 'text-amber-600 dark:text-amber-400'
        )}>
          ${formatBalanceUsd(wallet.balanceUsdMicros)}
        </span>
      </div>

      {showAddButton && onAddTokensClick && (
        <Button
          outline
          onClick={onAddTokensClick}
          className="text-xs px-2 py-1"
        >
          +
        </Button>
      )}
    </div>
  );
}
