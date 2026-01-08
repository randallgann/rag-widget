import React, { useState, useEffect } from 'react';
// Link component not currently used
import { Navbar, NavbarItem, NavbarSection, NavbarSpacer } from '../../components/navbar';
import { SidebarLayout } from '../../components/sidebar-layout';
import {
  Sidebar,
  SidebarHeader,
  SidebarBody,
  SidebarFooter,
  SidebarItem,
  SidebarLabel,
  SidebarSection,
  SidebarSpacer
} from '../../components/sidebar';
import { Dropdown, DropdownButton, DropdownMenu, DropdownItem, DropdownLabel, DropdownDivider } from '../../components/dropdown';
import { Avatar } from '../../components/avatar';
import { Heading } from '../../components/heading';
import { Text } from '../../components/text';
import { Button } from '../../components/button';
import { Badge } from '../../components/badge';
import { TokenBalance } from '../../components/token-balance';
import { TransactionHistory } from '../../components/transaction-history';
import { TrialStatus } from '../../components/trial-status';
import { UserProfileResponse } from '../../types/api';
import {
  ArrowRightStartOnRectangleIcon,
  ChevronUpIcon,
  Cog8ToothIcon,
  ShieldCheckIcon,
  UserCircleIcon,
  LightBulbIcon,
} from '@heroicons/react/16/solid';
import {
  Cog6ToothIcon,
  HomeIcon,
  QuestionMarkCircleIcon,
  SparklesIcon,
  VideoCameraIcon,
  CodeBracketIcon,
  TicketIcon,
} from '@heroicons/react/20/solid';

interface BillingSettingsProps {
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  user?: UserProfileResponse['user'] | null;
}

interface SubscriptionPlan {
  id: string;
  name: string;
  description: string;
  priceMonthly: number;
  tokensIncluded: number;
  widgetsIncluded: number;
  features: string[];
  stripePriceId: string;
}

interface SubscriptionDetails {
  hasSubscription: boolean;
  subscription: {
    id: string;
    status: string;
    planName: string;
    currentPeriodStart: string;
    currentPeriodEnd: string;
    cancelAtPeriodEnd: boolean;
  } | null;
}

function AccountDropdownMenu({
  anchor,
  userName: _userName,
  onLogout
}: {
  anchor: 'top start' | 'bottom end';
  userName?: string;
  onLogout?: () => void;
}) {
  return (
    <DropdownMenu className="min-w-64" anchor={anchor}>
      <DropdownItem href="/settings/account">
        <UserCircleIcon />
        <DropdownLabel>My Account</DropdownLabel>
      </DropdownItem>
      <DropdownDivider />
      <DropdownItem href="/settings/preferences">
        <Cog8ToothIcon />
        <DropdownLabel>Preferences</DropdownLabel>
      </DropdownItem>
      <DropdownDivider />
      <DropdownItem href="#">
        <ShieldCheckIcon />
        <DropdownLabel>Privacy policy</DropdownLabel>
      </DropdownItem>
      <DropdownItem href="#">
        <LightBulbIcon />
        <DropdownLabel>Share feedback</DropdownLabel>
      </DropdownItem>
      <DropdownDivider />
      <DropdownItem onClick={onLogout}>
        <ArrowRightStartOnRectangleIcon />
        <DropdownLabel>Sign out</DropdownLabel>
      </DropdownItem>
    </DropdownMenu>
  );
}

export default function BillingSettings({ authenticatedFetch, user: initialUser }: BillingSettingsProps) {
  const [user, setUser] = useState<UserProfileResponse['user'] | null>(initialUser || null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Billing data state
  const [tokenBalance, setTokenBalance] = useState<number>(0);
  const [trialStatus, setTrialStatus] = useState<any>(null);
  const [transactions, setTransactions] = useState<any>({ transactions: [], pagination: null });

  // Subscription state
  const [subscriptionPlans, setSubscriptionPlans] = useState<SubscriptionPlan[]>([]);
  const [subscriptionDetails, setSubscriptionDetails] = useState<SubscriptionDetails | null>(null);
  const [checkoutLoading, setCheckoutLoading] = useState<string | null>(null);
  const [checkoutMessage, setCheckoutMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Fetch user profile if not available
  const fetchUserProfile = async (): Promise<UserProfileResponse['user']> => {
    try {
      const response = await authenticatedFetch('/api/auth/profile');
      
      if (!response.ok) {
        throw new Error(`Failed to fetch user profile: ${response.status} ${response.statusText}`);
      }
      
      const data = await response.json();
      
      // Handle different response formats from profile endpoint
      if (data.data && data.data.user) {
        return data.data.user;
      } else if (data.data) {
        return data.data;
      } else if (data.user) {
        return data.user;
      } else {
        console.error('Unexpected profile response structure:', data);
        throw new Error('Invalid user profile data structure');
      }
    } catch (error) {
      console.error('Error fetching user profile:', error);
      throw error;
    }
  };

  // API fetch functions - following Dashboard pattern
  const fetchTokenBalance = async () => {
    try {
      const response = await authenticatedFetch('/api/billing/balance');
      if (!response.ok) throw new Error('Failed to fetch token balance');
      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error fetching token balance:', error);
      throw error;
    }
  };

  const fetchTrialStatus = async () => {
    try {
      const response = await authenticatedFetch('/api/billing/trial-status');
      if (!response.ok) throw new Error('Failed to fetch trial status');
      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error fetching trial status:', error);
      throw error;
    }
  };

  const fetchTransactions = async (page = 1, limit = 10) => {
    try {
      const params = new URLSearchParams({
        page: page.toString(),
        limit: limit.toString()
      });
      const response = await authenticatedFetch(`/api/billing/transactions?${params}`);
      if (!response.ok) throw new Error('Failed to fetch transactions');
      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error fetching transactions:', error);
      throw error;
    }
  };

  const fetchSubscriptionPlans = async () => {
    try {
      const response = await authenticatedFetch('/api/billing/plans');
      if (!response.ok) throw new Error('Failed to fetch subscription plans');
      const data = await response.json();
      return data.data?.plans || [];
    } catch (error) {
      console.error('Error fetching subscription plans:', error);
      return [];
    }
  };

  const fetchSubscriptionDetails = async () => {
    try {
      const response = await authenticatedFetch('/api/billing/subscription');
      if (!response.ok) throw new Error('Failed to fetch subscription details');
      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error fetching subscription details:', error);
      return null;
    }
  };

  const handleSubscribe = async (priceId: string, planName: string) => {
    if (!priceId) {
      setCheckoutMessage({ type: 'error', text: `No Stripe price ID configured for ${planName}. Please contact support.` });
      return;
    }

    setCheckoutLoading(priceId);
    setCheckoutMessage(null);
    try {
      const response = await authenticatedFetch('/api/billing/create-checkout-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ priceId }),
      });

      const result = await response.json();

      if (result.status === 'success' && result.data.url) {
        window.location.href = result.data.url;
      } else {
        setCheckoutMessage({ type: 'error', text: result.message || 'Failed to create checkout session' });
      }
    } catch (err) {
      setCheckoutMessage({ type: 'error', text: 'Failed to create checkout session' });
    } finally {
      setCheckoutLoading(null);
    }
  };

  const handleManageSubscription = async () => {
    try {
      const response = await authenticatedFetch('/api/billing/create-portal-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });

      const result = await response.json();

      if (result.status === 'success' && result.data.url) {
        window.location.href = result.data.url;
      } else {
        setCheckoutMessage({ type: 'error', text: result.message || 'Failed to open subscription portal' });
      }
    } catch (err) {
      setCheckoutMessage({ type: 'error', text: 'Failed to open subscription portal' });
    }
  };

  const verifyCheckoutSuccess = async (sessionId: string) => {
    try {
      const response = await authenticatedFetch(`/api/billing/checkout-success?session_id=${sessionId}`);
      const result = await response.json();

      if (result.status === 'success') {
        setCheckoutMessage({ type: 'success', text: 'Your subscription is now active! Tokens have been credited to your account.' });
        // Refresh subscription data
        const [subDetails, balanceData] = await Promise.all([
          fetchSubscriptionDetails(),
          fetchTokenBalance()
        ]);
        setSubscriptionDetails(subDetails);
        setTokenBalance(balanceData.balance || 0);
      } else {
        setCheckoutMessage({ type: 'error', text: result.message || 'Failed to verify checkout' });
      }
    } catch (err) {
      setCheckoutMessage({ type: 'error', text: 'Failed to verify checkout session' });
    }
  };

  // Fetch user profile if not available
  useEffect(() => {
    if (!user) {
      fetchUserProfile()
        .then(userData => {
          setUser(userData);
        })
        .catch(error => {
          console.error('Failed to fetch user profile:', error);
        });
    }
  }, []);

  // Single useEffect to fetch all billing data - following Dashboard pattern
  useEffect(() => {
    const fetchAllBillingData = async () => {
      setLoading(true);
      try {
        // Fetch all billing data in parallel
        const [balanceData, trialData, transactionsData, subPlans, subDetails] = await Promise.all([
          fetchTokenBalance(),
          fetchTrialStatus(),
          fetchTransactions(),
          fetchSubscriptionPlans(),
          fetchSubscriptionDetails()
        ]);

        // Update state once with all data
        setTokenBalance(balanceData.balance || 0);
        setTrialStatus(trialData);
        setTransactions(transactionsData || { transactions: [], pagination: null });
        setSubscriptionPlans(subPlans || []);
        setSubscriptionDetails(subDetails);
        setError(null);
      } catch (err: any) {
        console.error('Error loading billing data:', err);
        setError('Failed to load billing information. Please refresh the page.');
      } finally {
        setLoading(false);
      }
    };

    fetchAllBillingData();
  }, [authenticatedFetch]); // authenticatedFetch is stable from App.tsx

  // Handle checkout success redirect
  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const sessionId = urlParams.get('session_id');

    if (sessionId) {
      verifyCheckoutSuccess(sessionId);
      // Clean up URL
      const url = new URL(window.location.href);
      url.searchParams.delete('session_id');
      window.history.replaceState({}, document.title, url.toString());
    }
  }, []);

  const handleLogout = () => {
    window.location.href = '/api/auth/logout';
  };

  return (
    <SidebarLayout
      sidebar={
        <Sidebar>
          <SidebarHeader>
            <div className="flex items-center">
              <img src="/llmexpert-logo.svg" alt="llmexpert.io" className="h-8 w-8 mr-2" />
              <span className="text-lg font-bold">llmexpert.io</span>
            </div>
          </SidebarHeader>

          <SidebarBody>
            <SidebarSection>
              <SidebarItem href="/dashboard">
                <HomeIcon />
                <SidebarLabel>Dashboard</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="/channels">
                <VideoCameraIcon />
                <SidebarLabel>Channels</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="/widgets">
                <CodeBracketIcon />
                <SidebarLabel>Widgets</SidebarLabel>
              </SidebarItem>
              <SidebarItem current href="/settings/billing">
                <TicketIcon />
                <SidebarLabel>Billing</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="/settings/account">
                <Cog6ToothIcon />
                <SidebarLabel>Settings</SidebarLabel>
              </SidebarItem>
            </SidebarSection>

            <SidebarSpacer />

            <SidebarSection>
              <SidebarItem href="#">
                <QuestionMarkCircleIcon />
                <SidebarLabel>Support</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="#">
                <SparklesIcon />
                <SidebarLabel>Changelog</SidebarLabel>
              </SidebarItem>
            </SidebarSection>
          </SidebarBody>

          <SidebarFooter className="max-lg:hidden">
            <Dropdown>
              <DropdownButton as={SidebarItem}>
                <span className="flex min-w-0 items-center gap-3">
                  <Avatar 
                    src={user?.picture}
                    className="size-6"
                  />
                  <span className="min-w-0">
                    <span className="block truncate text-sm/5 font-medium text-zinc-950 dark:text-white">{user?.name}</span>
                    <span className="block truncate text-xs/5 font-normal text-zinc-500 dark:text-zinc-400">
                      {user?.email}
                    </span>
                  </span>
                </span>
                <ChevronUpIcon />
              </DropdownButton>
              <AccountDropdownMenu anchor="top start" onLogout={handleLogout} />
            </Dropdown>
          </SidebarFooter>
        </Sidebar>
      }
      navbar={
        <Navbar>
          <NavbarSection>
            <Heading level={1} className="text-lg font-medium">Billing & Usage</Heading>
          </NavbarSection>
          <NavbarSpacer />
          <NavbarSection>
            <TokenBalance
              balance={tokenBalance}
              trialTokens={trialStatus?.trialTokensRemaining || 0}
              subscriptionStatus={trialStatus?.subscriptionStatus || 'active'}
              showAddButton={false}
              loading={loading}
              error={error}
              className="mr-4"
            />
            <Dropdown>
              <DropdownButton as={NavbarItem}>
                <Avatar 
                  src={user?.picture}
                  className="size-6" 
                />
              </DropdownButton>
              <AccountDropdownMenu anchor="bottom end" userName={user?.name} onLogout={handleLogout} />
            </Dropdown>
          </NavbarSection>
        </Navbar>
      }
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* Page Header */}
        <div className="mb-8">
          <Heading>Billing & Usage</Heading>
          <Text className="mt-2">Manage your subscription, tokens, and payment methods</Text>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="text-center">
              <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600 mx-auto"></div>
              <p className="mt-4 text-gray-600">Loading billing information...</p>
            </div>
          </div>
        ) : error ? (
          <div className="p-4 bg-red-50 border border-red-200 rounded-lg">
            <p className="text-red-800">{error}</p>
          </div>
        ) : (
          <>
            {/* Checkout Success/Error Message */}
            {checkoutMessage && (
              <div className={`mb-6 p-4 rounded-lg ${checkoutMessage.type === 'success' ? 'bg-green-50 border border-green-200' : 'bg-red-50 border border-red-200'}`}>
                <div className="flex items-center">
                  {checkoutMessage.type === 'success' ? (
                    <svg className="w-5 h-5 text-green-500 mr-2" fill="currentColor" viewBox="0 0 20 20">
                      <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                    </svg>
                  ) : (
                    <svg className="w-5 h-5 text-red-500 mr-2" fill="currentColor" viewBox="0 0 20 20">
                      <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                    </svg>
                  )}
                  <p className={checkoutMessage.type === 'success' ? 'text-green-800' : 'text-red-800'}>
                    {checkoutMessage.text}
                  </p>
                </div>
              </div>
            )}

            {/* Current Subscription Status */}
            {subscriptionDetails?.hasSubscription && subscriptionDetails.subscription && (
              <div className="mb-8 p-6 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-sm">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
                    Current Subscription
                  </h2>
                  <Badge color={subscriptionDetails.subscription.status === 'active' ? 'green' : 'yellow'}>
                    {subscriptionDetails.subscription.status}
                  </Badge>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
                  <div>
                    <p className="text-sm text-gray-500 dark:text-gray-400">Plan</p>
                    <p className="font-medium text-gray-900 dark:text-white">{subscriptionDetails.subscription.planName}</p>
                  </div>
                  <div>
                    <p className="text-sm text-gray-500 dark:text-gray-400">Current Period</p>
                    <p className="font-medium text-gray-900 dark:text-white">
                      {new Date(subscriptionDetails.subscription.currentPeriodStart).toLocaleDateString()} - {new Date(subscriptionDetails.subscription.currentPeriodEnd).toLocaleDateString()}
                    </p>
                  </div>
                  <div>
                    <p className="text-sm text-gray-500 dark:text-gray-400">Renews</p>
                    <p className="font-medium text-gray-900 dark:text-white">
                      {subscriptionDetails.subscription.cancelAtPeriodEnd ? 'Cancels at period end' : new Date(subscriptionDetails.subscription.currentPeriodEnd).toLocaleDateString()}
                    </p>
                  </div>
                </div>
                <Button color="zinc" onClick={handleManageSubscription}>
                  Manage Subscription
                </Button>
              </div>
            )}

            {/* Trial Status */}
            {trialStatus && !subscriptionDetails?.hasSubscription && (
              <div className="mb-8">
                <TrialStatus
                  data={trialStatus}
                />
              </div>
            )}

            {/* Subscription Plans */}
            {!subscriptionDetails?.hasSubscription && subscriptionPlans.length > 0 && (
              <div className="mb-8">
                <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-2">
                  Choose a Subscription Plan
                </h2>
                <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
                  Subscribe to get monthly tokens and unlock all features
                </p>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                  {subscriptionPlans.map((plan) => (
                    <div
                      key={plan.id}
                      className={`relative rounded-lg border-2 p-6 transition-all duration-200 ${plan.name === 'Pro' ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-900/20' : 'border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800'} shadow-sm hover:shadow-md`}
                    >
                      {plan.name === 'Pro' && (
                        <div className="absolute -top-3 left-1/2 transform -translate-x-1/2">
                          <Badge color="indigo">Most Popular</Badge>
                        </div>
                      )}
                      <div className="flex flex-col h-full">
                        <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-1">
                          {plan.name}
                        </h3>
                        <p className="text-sm text-gray-500 dark:text-gray-400 mb-4 min-h-[40px]">
                          {plan.description}
                        </p>
                        <div className="mb-4">
                          <span className="text-3xl font-bold text-gray-900 dark:text-white">
                            ${plan.priceMonthly}
                          </span>
                          <span className="text-gray-500 dark:text-gray-400">/month</span>
                        </div>
                        <div className="mb-4 text-sm">
                          <p className="font-medium text-gray-900 dark:text-white">
                            {(plan.tokensIncluded / 1000).toFixed(0)}K tokens/month
                          </p>
                          <p className="text-gray-500 dark:text-gray-400">
                            {plan.widgetsIncluded} widgets included
                          </p>
                        </div>
                        <ul className="flex-1 space-y-2 mb-6">
                          {plan.features.map((feature, idx) => (
                            <li key={idx} className="flex items-center text-sm text-gray-600 dark:text-gray-300">
                              <svg className="w-4 h-4 text-green-500 mr-2 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                                <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                              </svg>
                              {feature}
                            </li>
                          ))}
                        </ul>
                        <Button
                          color={plan.name === 'Pro' ? 'indigo' : 'zinc'}
                          onClick={() => handleSubscribe(plan.stripePriceId, plan.name)}
                          disabled={checkoutLoading === plan.stripePriceId}
                          className="w-full"
                        >
                          {checkoutLoading === plan.stripePriceId ? 'Redirecting...' : 'Subscribe'}
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
                <p className="mt-4 text-sm text-gray-500 dark:text-gray-400 text-center">
                  All plans are billed monthly. Cancel anytime from your subscription settings.
                </p>
              </div>
            )}

            {/* Transaction History */}
            <div className="mb-8">
              <TransactionHistory
                data={transactions}
                onPageChange={(page) => {
                  fetchTransactions(page).then(data => {
                    setTransactions(data || { transactions: [], pagination: null });
                  });
                }}
              />
            </div>
          </>
        )}
      </div>
    </SidebarLayout>
  );
}