import React, { useState, useEffect } from 'react';
import clsx from 'clsx';
import { Badge } from './badge';
import { Button } from './button';

interface TrialStatusData {
  isTrialActive: boolean;
  trialTokensRemaining: number;
  trialExpiresAt: string | null;
  daysRemaining: number;
  reason: string;
  subscriptionStatus: string;
  tokenBalance: number;
}

interface TrialStatusProps {
  className?: string;
  onUpgradeClick?: () => void;
  showUpgradeButton?: boolean;
  autoRefresh?: boolean;
  refreshInterval?: number;
}

export function TrialStatus({
  className,
  onUpgradeClick,
  showUpgradeButton = true,
  autoRefresh = true,
  refreshInterval = 60000 // 1 minute
}: TrialStatusProps) {
  const [trialData, setTrialData] = useState<TrialStatusData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchTrialStatus = async () => {
    try {
      const response = await fetch('/api/billing/trial-status', {
        credentials: 'include'
      });

      if (!response.ok) {
        if (response.status === 401) {
          setError('Authentication required');
          return;
        }
        throw new Error(`Failed to fetch trial status: ${response.status}`);
      }

      const data = await response.json();
      setTrialData(data.data);
      setError(null);
    } catch (err: any) {
      console.error('Error fetching trial status:', err);
      setError(err.message || 'Failed to load trial status');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchTrialStatus();

    let interval: NodeJS.Timeout;
    if (autoRefresh) {
      interval = setInterval(fetchTrialStatus, refreshInterval);
    }

    return () => {
      if (interval) clearInterval(interval);
    };
  }, [autoRefresh, refreshInterval]);

  if (loading) {
    return (
      <div className={clsx('animate-pulse', className)}>
        <div className="p-4 border border-gray-200 rounded-lg">
          <div className="h-6 bg-gray-200 rounded w-32 mb-2"></div>
          <div className="h-4 bg-gray-200 rounded w-48 mb-2"></div>
          <div className="h-4 bg-gray-200 rounded w-40"></div>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className={clsx('p-4 bg-red-50 border border-red-200 rounded-lg text-red-700', className)}>
        <p>{error}</p>
      </div>
    );
  }

  if (!trialData) {
    return null;
  }

  // Don't show if user is not in trial status
  if (trialData.subscriptionStatus !== 'trial' && trialData.subscriptionStatus !== 'trial_expired') {
    return null;
  }

  const getTrialStatusConfig = () => {
    if (!trialData.isTrialActive) {
      if (trialData.reason === 'expired') {
        return {
          color: 'red' as const,
          icon: (
            <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
            </svg>
          ),
          title: 'Trial Expired',
          message: 'Your free trial has ended. Upgrade now to continue using the service.',
          urgency: 'critical'
        };
      } else if (trialData.reason === 'tokens_exhausted') {
        return {
          color: 'amber' as const,
          icon: (
            <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
            </svg>
          ),
          title: 'Trial Tokens Exhausted',
          message: 'You\'ve used all your trial tokens. Purchase more to continue.',
          urgency: 'critical'
        };
      }
    }

    // Active trial warnings
    if (trialData.daysRemaining <= 1) {
      return {
        color: 'red' as const,
        icon: (
          <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
            <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
          </svg>
        ),
        title: 'Trial Ending Soon',
        message: `Your trial expires ${trialData.daysRemaining === 0 ? 'today' : 'tomorrow'}!`,
        urgency: 'critical'
      };
    } else if (trialData.daysRemaining <= 3) {
      return {
        color: 'amber' as const,
        icon: (
          <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
            <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a.75.75 0 000 1.5v3a.75.75 0 001.5 0v-3A.75.75 0 009 9z" clipRule="evenodd" />
          </svg>
        ),
        title: 'Trial Ending Soon',
        message: `${trialData.daysRemaining} days remaining in your trial`,
        urgency: 'warning'
      };
    } else if (trialData.trialTokensRemaining < 1000) {
      return {
        color: 'amber' as const,
        icon: (
          <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
            <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a.75.75 0 000 1.5v3a.75.75 0 001.5 0v-3A.75.75 0 009 9z" clipRule="evenodd" />
          </svg>
        ),
        title: 'Low Trial Tokens',
        message: `Only ${trialData.trialTokensRemaining.toLocaleString()} trial tokens remaining`,
        urgency: 'warning'
      };
    }

    // Active trial - good status
    return {
      color: 'blue' as const,
      icon: (
        <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
          <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.857-9.809a.75.75 0 00-1.214-.882l-3.236 4.53L8.343 10.75a.75.75 0 00-1.186.918l1.643 2.121a.75.75 0 001.186.029l3.857-5.396z" clipRule="evenodd" />
        </svg>
      ),
      title: 'Free Trial Active',
      message: `${trialData.daysRemaining} days and ${trialData.trialTokensRemaining.toLocaleString()} tokens remaining`,
      urgency: 'info'
    };
  };

  const config = getTrialStatusConfig();

  const getAlertClasses = () => {
    const baseClasses = 'p-4 border rounded-lg';
    const urgencyClasses = config.urgency === 'critical' ? 'animate-pulse' : '';
    
    switch (config.color) {
      case 'red':
        return clsx(baseClasses, 'bg-red-50 border-red-200 text-red-700', urgencyClasses);
      case 'amber':
        return clsx(baseClasses, 'bg-amber-50 border-amber-200 text-amber-700', urgencyClasses);
      case 'blue':
        return clsx(baseClasses, 'bg-blue-50 border-blue-200 text-blue-700', urgencyClasses);
      default:
        return clsx(baseClasses, 'bg-gray-50 border-gray-200 text-gray-700', urgencyClasses);
    }
  };

  return (
    <div className={clsx(getAlertClasses(), className)}>
      <div className="flex items-start">
        <div className="flex-shrink-0">
          {config.icon}
        </div>
        
        <div className="ml-3 flex-1">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-medium">
                {config.title}
              </h3>
              <p className="mt-1 text-sm">
                {config.message}
              </p>
              
              {trialData.isTrialActive && (
                <div className="mt-2 flex items-center space-x-4 text-xs">
                  <Badge color="blue" className="text-xs">
                    {trialData.trialTokensRemaining.toLocaleString()} trial tokens
                  </Badge>
                  {trialData.tokenBalance > 0 && (
                    <Badge color="green" className="text-xs">
                      {trialData.tokenBalance.toLocaleString()} paid tokens
                    </Badge>
                  )}
                </div>
              )}
            </div>
            
            {showUpgradeButton && onUpgradeClick && (
              <div className="ml-4">
                <Button
                  color={config.urgency === 'critical' ? 'red' : 'indigo'}
                  onClick={onUpgradeClick}
                  className={clsx(
                    'text-sm',
                    config.urgency === 'critical' && 'animate-bounce'
                  )}
                >
                  {config.urgency === 'critical' ? 'Upgrade Now' : 'Upgrade'}
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// Compact notification version for headers/navbars
export function TrialNotification({
  className,
  onUpgradeClick
}: Pick<TrialStatusProps, 'className' | 'onUpgradeClick'>) {
  const [trialData, setTrialData] = useState<TrialStatusData | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    const fetchTrialStatus = async () => {
      try {
        const response = await fetch('/api/billing/trial-status', {
          credentials: 'include'
        });

        if (response.ok) {
          const data = await response.json();
          setTrialData(data.data);
        }
      } catch (err) {
        console.error('Error fetching trial status:', err);
      }
    };

    fetchTrialStatus();
  }, []);

  if (dismissed || !trialData || trialData.subscriptionStatus !== 'trial') {
    return null;
  }

  const showWarning = !trialData.isTrialActive || 
                     trialData.daysRemaining <= 3 || 
                     trialData.trialTokensRemaining < 1000;

  if (!showWarning) {
    return null;
  }

  return (
    <div className={clsx(
      'flex items-center justify-between p-3 text-sm',
      'bg-amber-50 border border-amber-200 text-amber-800 rounded-lg',
      'dark:bg-amber-900/20 dark:border-amber-800 dark:text-amber-200',
      className
    )}>
      <div className="flex items-center space-x-2">
        <svg className="w-4 h-4 text-amber-500" fill="currentColor" viewBox="0 0 20 20">
          <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
        </svg>
        <span>
          {!trialData.isTrialActive 
            ? 'Trial expired - Upgrade to continue'
            : `Trial ends in ${trialData.daysRemaining} days`
          }
        </span>
      </div>
      
      <div className="flex items-center space-x-2">
        {onUpgradeClick && (
          <Button
            color="amber"
            onClick={onUpgradeClick}
            className="text-xs px-2 py-1"
          >
            Upgrade
          </Button>
        )}
        <button
          onClick={() => setDismissed(true)}
          className="text-amber-500 hover:text-amber-700 dark:text-amber-400 dark:hover:text-amber-200"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
    </div>
  );
}