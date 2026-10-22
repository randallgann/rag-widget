import React, { useState } from 'react';
import clsx from 'clsx';
import { Badge } from './badge';
import { Button } from './button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './table';

interface Transaction {
  id: string;
  transactionType: string;
  /** Signed exact dollars from the API (Issue #34): "0.02" credit, "-0.02" debit. */
  amountUsd: string;
  amountUsdMicros: number;
  description: string | null;
  createdAt: string;
}

/** What each ledger row is, in the customer's words. */
const TRANSACTION_LABELS: Record<string, string> = {
  signup_credit: 'Starting credit',
  topup: 'Top-up',
  purchase: 'Purchase',
  subscription_grant: 'Subscription credit',
  subscription_renewal: 'Subscription renewal',
  x402_credit: 'USDC payment',
  chat_fee: 'Chat answer',
  widget_fee: 'Widget chat',
  consumption: 'API query',
  ingest: 'Transcription',
  refund: 'Refund',
  adjustment: 'Adjustment',
  adjustment_shortfall: 'Adjustment',
  trial_grant: 'Trial (legacy)',
  balance_conversion: 'Converted to dollars'
};

interface TransactionHistoryData {
  transactions: Transaction[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    pages: number;
  };
}

interface TransactionHistoryProps {
  data?: TransactionHistoryData | null;
  className?: string;
  pageSize?: number;
  showFilters?: boolean;
  compact?: boolean;
  loading?: boolean;
  error?: string | null;
  onPageChange?: (page: number) => void;
  onTypeFilter?: (type: string) => void;
}

export function TransactionHistory({
  data = null,
  className,
  pageSize: _pageSize = 10,
  showFilters = true,
  compact = false,
  loading = false,
  error = null,
  onPageChange,
  onTypeFilter
}: TransactionHistoryProps) {
  const [selectedType, setSelectedType] = useState<string>('all');

  const handlePageChange = (page: number) => {
    if (onPageChange) {
      onPageChange(page);
    }
  };

  const handleTypeFilter = (type: string) => {
    setSelectedType(type);
    if (onTypeFilter) {
      onTypeFilter(type);
    }
  };

  const getTransactionIcon = (type: string) => {
    switch (type) {
      case 'purchase':
        return (
          <svg className="w-4 h-4 text-green-500" fill="currentColor" viewBox="0 0 20 20">
            <path fillRule="evenodd" d="M4 4a2 2 0 00-2 2v4a2 2 0 002 2V6h10a2 2 0 00-2-2H4zm2 6a2 2 0 012-2h8a2 2 0 012 2v4a2 2 0 01-2 2H8a2 2 0 01-2-2v-4zm6 4a2 2 0 100-4 2 2 0 000 4z" clipRule="evenodd" />
          </svg>
        );
      case 'consumption':
        return (
          <svg className="w-4 h-4 text-blue-500" fill="currentColor" viewBox="0 0 20 20">
            <path fillRule="evenodd" d="M18 3a1 1 0 00-1.196-.98l-10 2A1 1 0 006 5v9.114A4.369 4.369 0 005 14c-1.657 0-3 .895-3 2s1.343 2 3 2 3-.895 3-2V7.82l8-1.6v5.894A4.37 4.37 0 0015 12c-1.657 0-3 .895-3 2s1.343 2 3 2 3-.895 3-2V3z" clipRule="evenodd" />
          </svg>
        );
      case 'refund':
        return (
          <svg className="w-4 h-4 text-amber-500" fill="currentColor" viewBox="0 0 20 20">
            <path fillRule="evenodd" d="M4 2a1 1 0 011 1v2.101a7.002 7.002 0 0111.601 2.566 1 1 0 11-1.885.666A5.002 5.002 0 005.999 7H9a1 1 0 010 2H4a1 1 0 01-1-1V3a1 1 0 011-1zm.008 9.057a1 1 0 011.276.61A5.002 5.002 0 0014.001 13H11a1 1 0 110-2h5a1 1 0 011 1v5a1 1 0 11-2 0v-2.101a7.002 7.002 0 01-11.601-2.566 1 1 0 01.61-1.276z" clipRule="evenodd" />
          </svg>
        );
      case 'trial_grant':
        return (
          <svg className="w-4 h-4 text-purple-500" fill="currentColor" viewBox="0 0 20 20">
            <path fillRule="evenodd" d="M3 4a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zm0 4a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zm0 4a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zm0 4a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1z" clipRule="evenodd" />
          </svg>
        );
      case 'adjustment':
        return (
          <svg className="w-4 h-4 text-cyan-500" fill="currentColor" viewBox="0 0 20 20">
            <path fillRule="evenodd" d="M4 2a1 1 0 011 1v2.101a7.002 7.002 0 0111.601 2.566 1 1 0 11-1.885.666A5.002 5.002 0 005.999 7H9a1 1 0 010 2H4a1 1 0 01-1-1V3a1 1 0 011-1zm.008 9.057a1 1 0 011.276.61A5.002 5.002 0 0014.001 13H11a1 1 0 110-2h5a1 1 0 011 1v5a1 1 0 11-2 0v-2.101a7.002 7.002 0 01-11.601-2.566 1 1 0 01.61-1.276z" clipRule="evenodd" />
          </svg>
        );
      default:
        return null;
    }
  };

  const getTransactionBadgeColor = (type: string) => {
    switch (type) {
      case 'signup_credit':
      case 'topup':
      case 'purchase':
      case 'subscription_grant':
      case 'subscription_renewal':
      case 'x402_credit': return 'green';
      case 'chat_fee':
      case 'widget_fee':
      case 'consumption':
      case 'ingest': return 'blue';
      case 'refund': return 'amber';
      case 'adjustment':
      case 'adjustment_shortfall': return 'cyan';
      default: return 'zinc';
    }
  };

  const formatTransactionType = (type: string) => TRANSACTION_LABELS[type] ?? type;

  /** "-0.02" -> -$0.02 in red; "5" -> +$5.00 in green. */
  const formatAmount = (amountUsd: string, amountUsdMicros: number) => {
    const negative = amountUsdMicros < 0;
    const [whole, fraction = ''] = amountUsd.replace('-', '').split('.');
    const shown = `${whole}.${fraction.padEnd(2, '0')}`;
    if (amountUsdMicros === 0) {
      return <span className="text-gray-500">$0.00</span>;
    }
    return (
      <span className={negative ? 'text-red-600' : 'text-green-600'}>
        {negative ? '-' : '+'}${shown}
      </span>
    );
  };

  const formatDate = (dateString: string) => {
    const date = new Date(dateString);
    if (compact) {
      return date.toLocaleDateString();
    }
    return date.toLocaleString();
  };

  if (loading && !data) {
    return (
      <div className={clsx('space-y-4', className)}>
        <div className="animate-pulse">
          <div className="h-6 bg-gray-200 dark:bg-muted rounded w-48 mb-4"></div>
          <div className="space-y-3">
            {[1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="flex space-x-4">
                <div className="h-4 bg-gray-200 dark:bg-muted rounded w-20"></div>
                <div className="h-4 bg-gray-200 dark:bg-muted rounded w-32"></div>
                <div className="h-4 bg-gray-200 dark:bg-muted rounded w-24"></div>
                <div className="h-4 bg-gray-200 dark:bg-muted rounded flex-1"></div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className={clsx('text-center py-8', className)}>
        <div className="text-red-600 mb-4">{error}</div>
        <Button color="zinc" onClick={() => window.location.reload()}>
          Retry
        </Button>
      </div>
    );
  }

  if (!data || data.transactions.length === 0) {
    return (
      <div className={clsx('text-center py-8 text-gray-500', className)}>
        <svg className="w-12 h-12 mx-auto mb-4 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
        </svg>
        <p>No transactions found</p>
        {selectedType !== 'all' && (
          <Button 
            color="zinc" 
            onClick={() => handleTypeFilter('all')}
            className="mt-2"
          >
            Clear filters
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className={className}>
      {/* Header */}
      <div className="flex flex-col gap-3 mb-6 sm:flex-row sm:items-center sm:justify-between">
        <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
          Transaction History
        </h3>
        
        {showFilters && (
          <div className="flex flex-wrap gap-2">
            {['all', 'topup', 'signup_credit', 'chat_fee', 'consumption', 'ingest', 'refund'].map((type) => (
              <Button
                key={type}
                color={selectedType === type ? 'indigo' : 'zinc'}
                onClick={() => handleTypeFilter(type)}
                className="text-sm px-3 py-1"
              >
                {type === 'all' ? 'All' : formatTransactionType(type)}
              </Button>
            ))}
          </div>
        )}
      </div>

      {/* Transactions Table */}
      <div className="overflow-hidden border border-gray-200 dark:border-gray-700 rounded-lg">
        <Table>
          <TableHead>
            <TableRow>
              <TableHeader>Type</TableHeader>
              <TableHeader>Amount</TableHeader>
              {!compact && <TableHeader>Description</TableHeader>}
              <TableHeader>Date</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {data.transactions.map((transaction) => (
              <TableRow key={transaction.id}>
                <TableCell>
                  <div className="flex items-center space-x-2">
                    {getTransactionIcon(transaction.transactionType)}
                    <Badge color={getTransactionBadgeColor(transaction.transactionType)}>
                      {formatTransactionType(transaction.transactionType)}
                    </Badge>
                  </div>
                </TableCell>
                
                <TableCell>
                  <span className="font-mono text-sm">
                    {formatAmount(transaction.amountUsd, transaction.amountUsdMicros)}
                  </span>
                </TableCell>
                
                {!compact && (
                  <TableCell>
                    <span className="text-sm text-gray-600 dark:text-gray-400">
                      {transaction.description || 'No description'}
                    </span>
                  </TableCell>
                )}
                
                <TableCell>
                  <span className="text-sm text-gray-500 dark:text-gray-400">
                    {formatDate(transaction.createdAt)}
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {/* Pagination */}
      {data.pagination.pages > 1 && (
        <div className="mt-6 flex justify-center">
          <div className="flex items-center justify-between">
            <Button
              color="zinc"
              disabled={data.pagination.page <= 1}
              onClick={() => handlePageChange(data.pagination.page - 1)}
              className="text-sm"
            >
              Previous
            </Button>
            
            <span className="text-sm text-gray-600 dark:text-gray-400">
              Page {data.pagination.page} of {data.pagination.pages}
            </span>
            
            <Button
              color="zinc"
              disabled={data.pagination.page >= data.pagination.pages}
              onClick={() => handlePageChange(data.pagination.page + 1)}
              className="text-sm"
            >
              Next
            </Button>
          </div>
        </div>
      )}

      {/* Summary */}
      {!compact && (
        <div className="mt-4 text-sm text-gray-500 dark:text-gray-400 text-center">
          Showing {data.transactions.length} of {data.pagination.total} transactions
        </div>
      )}

      {/* Loading overlay for pagination */}
      {loading && data && (
        <div className="absolute inset-0 bg-white/75 dark:bg-gray-900/75 flex items-center justify-center">
          <div className="inline-flex items-center text-gray-600 dark:text-gray-400">
            <svg className="animate-spin -ml-1 mr-2 h-4 w-4" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
            </svg>
            Loading...
          </div>
        </div>
      )}
    </div>
  );
}

// Compact version for use in smaller spaces
export function TransactionHistoryCompact(props: Omit<TransactionHistoryProps, 'compact' | 'showFilters'>) {
  return <TransactionHistory {...props} compact={true} showFilters={false} pageSize={5} />;
}