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
// Button import removed - using DropdownButton from dropdown instead
import { TokenBalance } from '../../components/token-balance';
import { PaymentModal } from '../../components/payment-modal';
import { TransactionHistory } from '../../components/transaction-history';
import { TrialStatus } from '../../components/trial-status';
import { PricingPlans } from '../../components/pricing-plans';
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
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  
  // Billing data state - fetched in parent like Dashboard does
  const [tokenBalance, setTokenBalance] = useState<number>(0);
  const [trialStatus, setTrialStatus] = useState<any>(null);
  const [pricingPlans, setPricingPlans] = useState<any[]>([]);
  const [transactions, setTransactions] = useState<any>({ transactions: [], pagination: null });
  const [selectedPlan, setSelectedPlan] = useState<any>(null);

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

  const fetchPricingPlans = async () => {
    try {
      const response = await authenticatedFetch('/api/billing/plans');
      if (!response.ok) throw new Error('Failed to fetch pricing plans');
      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error fetching pricing plans:', error);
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
        // Fetch all billing data in parallel - like Dashboard does
        const [balanceData, trialData, plansData, transactionsData] = await Promise.all([
          fetchTokenBalance(),
          fetchTrialStatus(),
          fetchPricingPlans(),
          fetchTransactions()
        ]);

        // Update state once with all data
        setTokenBalance(balanceData.balance || 0);
        setTrialStatus(trialData);
        setPricingPlans(plansData || []);
        setTransactions(transactionsData || { transactions: [], pagination: null });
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

  const handleAddTokens = () => {
    setIsPaymentModalOpen(true);
  };

  const handleSelectPlan = (plan: any) => {
    setSelectedPlan(plan);
    setIsPaymentModalOpen(true);
  };

  const handlePaymentSuccess = async () => {
    // Refresh billing data after successful payment
    try {
      const [balanceData, transactionsData] = await Promise.all([
        fetchTokenBalance(),
        fetchTransactions()
      ]);
      setTokenBalance(balanceData.balance || 0);
      setTransactions(transactionsData || { transactions: [], pagination: null });
    } catch (error) {
      console.error('Error refreshing billing data:', error);
    }
  };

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
              showAddButton={true} 
              onAddTokensClick={handleAddTokens}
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
            {/* Trial Status */}
            {trialStatus && (
              <div className="mb-8">
                <TrialStatus 
                  data={trialStatus}
                  onUpgradeClick={handleAddTokens}
                />
              </div>
            )}

            {/* Pricing Plans */}
            <div className="mb-8">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
                Available Token Packages
              </h2>
              <PricingPlans 
                plans={pricingPlans}
                onSelectPlan={handleSelectPlan}
                selectedPlanId={selectedPlan?.id}
                currentBalance={tokenBalance}
              />
            </div>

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

        {/* Payment Modal */}
        <PaymentModal
          isOpen={isPaymentModalOpen}
          onClose={() => setIsPaymentModalOpen(false)}
          onSuccess={handlePaymentSuccess}
          currentBalance={tokenBalance}
        />
      </div>
    </SidebarLayout>
  );
}