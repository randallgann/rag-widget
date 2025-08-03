import React, { useState, useEffect } from 'react';
import clsx from 'clsx';
import { Button } from './button';
import { Badge } from './badge';
import { Heading } from './heading';

interface PricingPlan {
  id: string;
  name: string;
  price: number;
  priceCents: number;
  tokens: number;
  pricePerToken: number;
  savings: number;
}

interface PricingPlansProps {
  onSelectPlan?: (plan: PricingPlan) => void;
  selectedPlanId?: string;
  className?: string;
  showHeader?: boolean;
  compact?: boolean;
  currentBalance?: number;
}

export function PricingPlans({
  onSelectPlan,
  selectedPlanId,
  className,
  showHeader = true,
  compact = false,
  currentBalance = 0
}: PricingPlansProps) {
  const [plans, setPlans] = useState<PricingPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const fetchPlans = async () => {
      try {
        const response = await fetch('/api/billing/plans', {
          credentials: 'include'
        });
        
        if (!response.ok) {
          throw new Error(`Failed to fetch plans: ${response.status}`);
        }
        
        const data = await response.json();
        setPlans(data.data);
        setError(null);
      } catch (err: any) {
        console.error('Error fetching pricing plans:', err);
        setError(err.message || 'Failed to load pricing plans');
      } finally {
        setLoading(false);
      }
    };

    fetchPlans();
  }, []);

  if (loading) {
    return (
      <div className={clsx('space-y-4', className)}>
        {showHeader && (
          <div className="animate-pulse">
            <div className="h-6 bg-gray-200 rounded w-48 mx-auto mb-2"></div>
            <div className="h-4 bg-gray-200 rounded w-64 mx-auto"></div>
          </div>
        )}
        <div className={clsx(
          'grid gap-4',
          compact ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-3'
        )}>
          {[1, 2, 3].map((i) => (
            <div key={i} className="animate-pulse">
              <div className="border rounded-lg p-6">
                <div className="h-6 bg-gray-200 rounded w-20 mb-2"></div>
                <div className="h-8 bg-gray-200 rounded w-16 mb-4"></div>
                <div className="space-y-2 mb-4">
                  <div className="h-4 bg-gray-200 rounded"></div>
                  <div className="h-4 bg-gray-200 rounded w-3/4"></div>
                </div>
                <div className="h-10 bg-gray-200 rounded"></div>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className={clsx('text-center text-red-600', className)}>
        <p>{error}</p>
        <Button 
          color="zinc" 
          onClick={() => window.location.reload()}
          className="mt-2"
        >
          Retry
        </Button>
      </div>
    );
  }

  const getRecommendedPlan = () => {
    // Recommend Pro plan for most users, Business for heavy usage
    if (currentBalance < 50000) return 'Pro';
    return 'Business';
  };

  const getPlanBadgeColor = (planName: string) => {
    switch (planName.toLowerCase()) {
      case 'starter': return 'blue';
      case 'pro': return 'indigo';
      case 'business': return 'purple';
      default: return 'zinc';
    }
  };

  return (
    <div className={className}>
      {showHeader && (
        <div className="text-center mb-8">
          <Heading level={2} className="text-2xl font-bold text-gray-900 dark:text-white">
            Choose Your Plan
          </Heading>
          <p className="mt-2 text-gray-600 dark:text-gray-300">
            Select the token package that best fits your usage needs
          </p>
        </div>
      )}

      <div className={clsx(
        'grid gap-6',
        compact ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-3'
      )}>
        {plans.map((plan) => {
          const isSelected = selectedPlanId === plan.id;
          const isRecommended = plan.name === getRecommendedPlan();
          const isPopular = plan.name === 'Pro';

          return (
            <div
              key={plan.id}
              className={clsx(
                'relative rounded-lg border-2 p-6 transition-all duration-200',
                isSelected 
                  ? 'border-indigo-500 ring-2 ring-indigo-200 dark:ring-indigo-800' 
                  : 'border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600',
                'bg-white dark:bg-gray-800 shadow-sm hover:shadow-md'
              )}
            >
              {/* Popular/Recommended Badge */}
              {(isPopular || isRecommended) && (
                <div className="absolute -top-3 left-1/2 transform -translate-x-1/2">
                  <Badge color={isPopular ? 'indigo' : 'green'} className="px-3 py-1">
                    {isPopular ? 'Most Popular' : 'Recommended'}
                  </Badge>
                </div>
              )}

              <div className="flex flex-col h-full">
                {/* Plan Header */}
                <div className="mb-4">
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
                      {plan.name}
                    </h3>
                    {plan.savings > 0 && (
                      <Badge color="green" className="text-xs">
                        {plan.savings}% savings
                      </Badge>
                    )}
                  </div>
                  
                  <div className="flex items-baseline">
                    <span className="text-3xl font-bold text-gray-900 dark:text-white">
                      ${plan.price}
                    </span>
                    <span className="ml-2 text-gray-500 dark:text-gray-400">
                      / {plan.tokens.toLocaleString()} tokens
                    </span>
                  </div>
                  
                  <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                    ${plan.pricePerToken.toFixed(6)} per token
                  </p>
                </div>

                {/* Plan Features */}
                <div className="flex-1 mb-6">
                  <ul className="space-y-2 text-sm text-gray-600 dark:text-gray-300">
                    <li className="flex items-center">
                      <svg className="w-4 h-4 text-green-500 mr-2 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                        <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                      </svg>
                      {plan.tokens.toLocaleString()} tokens included
                    </li>
                    <li className="flex items-center">
                      <svg className="w-4 h-4 text-green-500 mr-2 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                        <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                      </svg>
                      No expiration date
                    </li>
                    <li className="flex items-center">
                      <svg className="w-4 h-4 text-green-500 mr-2 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                        <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                      </svg>
                      Full platform access
                    </li>
                    {plan.name === 'Pro' && (
                      <li className="flex items-center">
                        <svg className="w-4 h-4 text-green-500 mr-2 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                          <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                        </svg>
                        Best value for regular users
                      </li>
                    )}
                    {plan.name === 'Business' && (
                      <li className="flex items-center">
                        <svg className="w-4 h-4 text-green-500 mr-2 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                          <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                        </svg>
                        Ideal for heavy usage
                      </li>
                    )}
                  </ul>
                </div>

                {/* Select Button */}
                <Button
                  color={isSelected ? 'indigo' : getPlanBadgeColor(plan.name)}
                  onClick={() => onSelectPlan?.(plan)}
                  className={clsx(
                    'w-full',
                    isSelected && 'ring-2 ring-indigo-200 dark:ring-indigo-800'
                  )}
                  disabled={isSelected}
                >
                  {isSelected ? 'Selected' : `Choose ${plan.name}`}
                </Button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Usage Guidance */}
      {!compact && (
        <div className="mt-8 p-4 bg-gray-50 dark:bg-gray-800 rounded-lg">
          <h4 className="font-medium text-gray-900 dark:text-white mb-2">
            Token Usage Guide
          </h4>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm text-gray-600 dark:text-gray-300">
            <div>
              <strong>Basic chat:</strong> ~100 tokens
            </div>
            <div>
              <strong>Complex queries:</strong> ~200-500 tokens
            </div>
            <div>
              <strong>Video summaries:</strong> ~1,000-2,000 tokens
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Compact version for use in modals
export function PricingPlansCompact(props: Omit<PricingPlansProps, 'compact' | 'showHeader'>) {
  return <PricingPlans {...props} compact={true} showHeader={false} />;
}