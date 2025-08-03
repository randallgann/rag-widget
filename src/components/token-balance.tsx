import React, { useState, useEffect } from 'react';
import clsx from 'clsx';
import { Badge } from './badge';
import { Button } from './button';

interface TokenBalanceData {
  tokenBalance: number;
  trialTokensRemaining: number;
  subscriptionStatus: string;
}

interface TokenBalanceProps {
  className?: string;
  onLowBalance?: (balance: number) => void;
  onAddTokensClick?: () => void;
  showAddButton?: boolean;
  autoRefresh?: boolean;
  refreshInterval?: number;
}

export function TokenBalance({ 
  className,
  onLowBalance,
  onAddTokensClick,
  showAddButton = true,
  autoRefresh = true,
  refreshInterval = 30000 // 30 seconds
}: TokenBalanceProps) {
  const [balance, setBalance] = useState<TokenBalanceData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchBalance = async () => {
    try {
      const response = await fetch('/api/billing/balance', {
        credentials: 'include'
      });
      
      if (!response.ok) {
        if (response.status === 401) {
          setError('Authentication required');
          return;
        }
        throw new Error(`Failed to fetch balance: ${response.status}`);
      }
      
      const data = await response.json();
      setBalance(data.data);
      setError(null);
      
      // Check for low balance
      const totalBalance = data.data.tokenBalance + data.data.trialTokensRemaining;
      if (totalBalance < 1000 && onLowBalance) {
        onLowBalance(totalBalance);
      }
    } catch (err: any) {
      console.error('Error fetching token balance:', err);
      setError(err.message || 'Failed to load balance');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchBalance();
    
    let interval: NodeJS.Timeout;
    if (autoRefresh) {
      interval = setInterval(fetchBalance, refreshInterval);
    }
    
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [autoRefresh, refreshInterval]);

  if (loading) {
    return (
      <div className={clsx('animate-pulse', className)}>
        <div className="flex items-center space-x-2">
          <div className="h-6 bg-gray-200 rounded w-20"></div>
          <div className="h-4 bg-gray-200 rounded w-16"></div>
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

  if (!balance) {
    return null;
  }

  const totalTokens = balance.tokenBalance + balance.trialTokensRemaining;
  const isLowBalance = totalTokens < 1000;
  const isCriticalBalance = totalTokens < 100;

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
        <div className="flex items-center space-x-2">
          <Badge color={getBalanceColor()} className="flex items-center space-x-1">
            {getBalanceIcon()}
            <span className="font-medium">
              {totalTokens.toLocaleString()} tokens
            </span>
          </Badge>
          
          {balance.trialTokensRemaining > 0 && (
            <Badge color="blue" className="text-xs">
              {balance.trialTokensRemaining.toLocaleString()} trial
            </Badge>
          )}
        </div>
        
        {balance.subscriptionStatus === 'trial' && (
          <Badge color="cyan" className="text-xs">
            Free Trial
          </Badge>
        )}
      </div>

      {showAddButton && onAddTokensClick && (
        <Button 
          color="indigo" 
          onClick={onAddTokensClick}
          className={clsx(
            'text-sm',
            isCriticalBalance && 'animate-pulse bg-red-600 border-red-600 text-white hover:bg-red-700'
          )}
        >
          {isCriticalBalance ? 'Add Tokens Now' : 'Add Tokens'}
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
  const [balance, setBalance] = useState<TokenBalanceData | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchBalance = async () => {
      try {
        const response = await fetch('/api/billing/balance', {
          credentials: 'include'
        });
        
        if (response.ok) {
          const data = await response.json();
          setBalance(data.data);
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
        <div className="h-5 bg-gray-200 rounded w-16"></div>
      </div>
    );
  }

  if (!balance) {
    return null;
  }

  const totalTokens = balance.tokenBalance + balance.trialTokensRemaining;
  const isLowBalance = totalTokens < 1000;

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
          {totalTokens.toLocaleString()}
        </span>
      </div>
      
      {showAddButton && onAddTokensClick && (
        <Button 
          color="indigo" 
          onClick={onAddTokensClick}
          className="text-xs px-2 py-1"
        >
          +
        </Button>
      )}
    </div>
  );
}