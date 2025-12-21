import React, { useState, useEffect } from 'react';
import { UserProfileResponse } from '../../types/api';
import { SidebarLayout } from '../../components/sidebar-layout';
import { handleLogout as handleLogoutUtil } from '../../utils/urlUtils';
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
import { Navbar, NavbarItem, NavbarSection, NavbarSpacer } from '../../components/navbar';
import { Dropdown, DropdownButton, DropdownMenu, DropdownItem, DropdownLabel, DropdownDivider } from '../../components/dropdown';
import { Avatar } from '../../components/avatar';
import { Heading } from '../../components/heading';
import { Text } from '../../components/text';
import { Badge } from '../../components/badge';
import {
  ArrowRightStartOnRectangleIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  Cog8ToothIcon,
  LightBulbIcon,
  ShieldCheckIcon,
  UserCircleIcon,
  CalendarIcon,
  IdentificationIcon,
  EnvelopeIcon,
  KeyIcon,
  ClockIcon,
  CheckCircleIcon,
  XCircleIcon,
  CurrencyDollarIcon,
  CreditCardIcon,
  SparklesIcon as SparklesIconSolid,
  GiftIcon,
  ExclamationTriangleIcon
} from '@heroicons/react/16/solid';
import {
  Cog6ToothIcon,
  HomeIcon,
  QuestionMarkCircleIcon,
  SparklesIcon,
} from '@heroicons/react/20/solid';

interface MyAccountPageProps {
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  user?: UserProfileResponse['user'] | null;
}

function AccountDropdownMenu({ 
  anchor, 
  userName,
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
  )
}

// Helper function to format dates
const formatDate = (dateString: string | null): string => {
  if (!dateString) return 'Never';
  try {
    return new Date(dateString).toLocaleString();
  } catch {
    return 'Invalid date';
  }
};

// Helper function to format JSON data for display
const formatJsonData = (data: any): string => {
  if (!data) return 'None';
  if (typeof data === 'string') return data;
  try {
    return JSON.stringify(data, null, 2);
  } catch {
    return 'Invalid data';
  }
};

const MyAccountPage: React.FC<MyAccountPageProps> = ({ authenticatedFetch, user: initialUser }) => {
  const [user, setUser] = useState<UserProfileResponse['user'] | null>(initialUser || null);
  const [loading, setLoading] = useState(!initialUser);
  const [error, setError] = useState<string | null>(null);
  const [rawUserData, setRawUserData] = useState<any>(null);

  // Create a simple logger
  const logger = {
    debug: (message: string, data?: any) => {
      if (process.env.NODE_ENV !== 'production') {
        console.log(`[ACCOUNT DEBUG] ${message}`, data || '');
      }
    },
    error: (message: string, data?: any) => {
      console.error(`[ACCOUNT ERROR] ${message}`, data || '');
    }
  };

  // Fetch user profile if not available
  const fetchUserProfile = async (): Promise<UserProfileResponse['user']> => {
    logger.debug('Fetching user profile');
    try {
      const response = await authenticatedFetch('/api/auth/profile');
      
      if (!response.ok) {
        throw new Error(`Failed to fetch user profile: ${response.status} ${response.statusText}`);
      }
      
      const data = await response.json();
      logger.debug('User profile data received');
      
      // Store the raw response for debugging purposes
      setRawUserData(data);
      
      // Handle different response formats from profile endpoint
      if (data.data && data.data.user) {
        return data.data.user;
      } else if (data.data) {
        return data.data;
      } else if (data.user) {
        return data.user;
      } else {
        logger.error('Unexpected profile response structure:', data);
        throw new Error('Invalid user profile data structure');
      }
    } catch (error) {
      logger.error('Error fetching user profile:', error);
      throw error;
    }
  };

  // Fetch user profile on component mount
  useEffect(() => {
    if (!user) {
      logger.debug('User not available, fetching user profile');
      fetchUserProfile()
        .then(userData => {
          setUser(userData);
          setLoading(false);
          logger.debug('User profile fetched successfully');
        })
        .catch(error => {
          logger.error('Failed to fetch user profile:', error);
          setError(error.message || 'Failed to load user profile');
          setLoading(false);
        });
    } else {
      setLoading(false);
    }
  }, []);

  // Function to handle user logout
  const handleLogout = async (): Promise<void> => {
    await handleLogoutUtil(authenticatedFetch);
  };

  if (loading) {
    return <div className="loading">Loading account information...</div>;
  }

  if (error) {
    return <div className="error">Error loading account: {error}</div>;
  }

  if (!user) {
    return <div className="error">No user data available</div>;
  }

  return (
    <SidebarLayout
      sidebar={
        <Sidebar>
          <SidebarHeader>
            <div className="flex items-center">
              <img src="/llmexpert-logo.svg" alt="llmexpert.io" className="h-8 w-8 mr-2" />
              <span className="text-lg font-semibold">llmexpert.io</span>
            </div>
          </SidebarHeader>
          <SidebarBody>
            <SidebarSection>
              <SidebarItem href="/dashboard">
                <HomeIcon />
                <SidebarLabel>Dashboard</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="/channels">
                <Cog6ToothIcon />
                <SidebarLabel>Channels</SidebarLabel>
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
            <Heading level={1} className="text-lg font-medium">My Account</Heading>
          </NavbarSection>
          <NavbarSpacer />
          <NavbarSection>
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
      <div className="space-y-8">
        {/* Profile Overview */}
        <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-700 p-6">
          <div className="flex items-start space-x-6">
            <Avatar 
              src={user.picture} 
              className="size-20"
            />
            <div className="flex-1">
              <div className="flex items-center space-x-3">
                <Heading level={2} className="text-xl font-semibold">{user.name}</Heading>
                <Badge color={user.isActive ? 'green' : 'red'}>
                  {user.isActive ? (
                    <>
                      <CheckCircleIcon className="size-4" />
                      Active
                    </>
                  ) : (
                    <>
                      <XCircleIcon className="size-4" />
                      Inactive
                    </>
                  )}
                </Badge>
                <Badge color={user.role === 'admin' ? 'blue' : 'zinc'}>
                  {user.role === 'admin' ? 'Administrator' : 'User'}
                </Badge>
              </div>
              <Text color="subtle" className="mt-1">{user.email}</Text>
              <Text color="subtle" className="mt-2">
                Member since {formatDate(user.createdAt)}
              </Text>
            </div>
          </div>
        </div>

        {/* Account Details */}
        <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-700 p-6">
          <Heading level={3} className="text-lg font-medium mb-4">Account Details</Heading>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-4">
              <div className="flex items-center space-x-3">
                <IdentificationIcon className="size-5 text-zinc-500" />
                <div>
                  <Text className="font-medium">User ID</Text>
                  <Text color="subtle" className="text-sm font-mono">{user.id}</Text>
                </div>
              </div>
              
              <div className="flex items-center space-x-3">
                <EnvelopeIcon className="size-5 text-zinc-500" />
                <div>
                  <Text className="font-medium">Email Address</Text>
                  <Text color="subtle" className="text-sm">{user.email}</Text>
                </div>
              </div>
              
              <div className="flex items-center space-x-3">
                <KeyIcon className="size-5 text-zinc-500" />
                <div>
                  <Text className="font-medium">Role</Text>
                  <Text color="subtle" className="text-sm capitalize">{user.role}</Text>
                </div>
              </div>
            </div>
            
            <div className="space-y-4">
              <div className="flex items-center space-x-3">
                <CalendarIcon className="size-5 text-zinc-500" />
                <div>
                  <Text className="font-medium">Account Created</Text>
                  <Text color="subtle" className="text-sm">{formatDate(user.createdAt)}</Text>
                </div>
              </div>
              
              <div className="flex items-center space-x-3">
                <ClockIcon className="size-5 text-zinc-500" />
                <div>
                  <Text className="font-medium">Last Login</Text>
                  <Text color="subtle" className="text-sm">{formatDate(user.lastLogin)}</Text>
                </div>
              </div>
              
              <div className="flex items-center space-x-3">
                <CheckCircleIcon className="size-5 text-zinc-500" />
                <div>
                  <Text className="font-medium">Account Status</Text>
                  <Text color="subtle" className="text-sm">{user.isActive ? 'Active' : 'Inactive'}</Text>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Token & Billing Status */}
        <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-700 p-6">
          <Heading level={3} className="text-lg font-medium mb-4">Token & Billing Status</Heading>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-4">
              <div className="flex items-center space-x-3">
                <CurrencyDollarIcon className="size-5 text-zinc-500" />
                <div>
                  <Text className="font-medium">Paid Token Balance</Text>
                  <Text color="subtle" className="text-sm font-mono">
                    {(user.tokenBalance ?? 0).toLocaleString()} tokens
                  </Text>
                </div>
              </div>

              <div className="flex items-center space-x-3">
                <GiftIcon className="size-5 text-zinc-500" />
                <div>
                  <Text className="font-medium">Trial Tokens Remaining</Text>
                  <Text color="subtle" className="text-sm font-mono">
                    {(user.trialTokensRemaining ?? 0).toLocaleString()} tokens
                  </Text>
                </div>
              </div>

              <div className="flex items-center space-x-3">
                <SparklesIconSolid className="size-5 text-zinc-500" />
                <div>
                  <Text className="font-medium">Total Available Tokens</Text>
                  <Text className="text-sm font-mono font-semibold text-green-600 dark:text-green-400">
                    {((user.tokenBalance ?? 0) + (user.trialTokensRemaining ?? 0)).toLocaleString()} tokens
                  </Text>
                </div>
              </div>
            </div>

            <div className="space-y-4">
              <div className="flex items-center space-x-3">
                <CheckCircleIcon className="size-5 text-zinc-500" />
                <div>
                  <Text className="font-medium">Subscription Status</Text>
                  <Badge color={
                    user.subscriptionStatus === 'active' ? 'green' :
                    user.subscriptionStatus === 'trial' ? 'blue' :
                    user.subscriptionStatus === 'expired' ? 'red' : 'zinc'
                  }>
                    {user.subscriptionStatus ?? 'unknown'}
                  </Badge>
                </div>
              </div>

              <div className="flex items-center space-x-3">
                <ClockIcon className="size-5 text-zinc-500" />
                <div>
                  <Text className="font-medium">Trial Expires</Text>
                  <div className="flex items-center space-x-2">
                    <Text color="subtle" className="text-sm">
                      {user.trialExpiresAt ? formatDate(user.trialExpiresAt) : 'N/A'}
                    </Text>
                    {user.trialExpiresAt && new Date(user.trialExpiresAt) < new Date() && (
                      <Badge color="red" className="text-xs">
                        <ExclamationTriangleIcon className="size-3 mr-1" />
                        Expired
                      </Badge>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center space-x-3">
                <CreditCardIcon className="size-5 text-zinc-500" />
                <div>
                  <Text className="font-medium">Stripe Customer ID</Text>
                  <Text color="subtle" className="text-sm font-mono">
                    {user.stripeCustomerId || 'Not linked'}
                  </Text>
                </div>
              </div>
            </div>
          </div>

          {/* Quick Stats Summary */}
          <div className="mt-6 pt-4 border-t border-zinc-200 dark:border-zinc-700">
            <div className="flex flex-wrap gap-4">
              {(user.tokenBalance ?? 0) + (user.trialTokensRemaining ?? 0) < 100 && (
                <Badge color="red" className="text-sm">
                  <ExclamationTriangleIcon className="size-4 mr-1" />
                  Low Balance - Consider purchasing more tokens
                </Badge>
              )}
              {user.subscriptionStatus === 'trial' && user.trialExpiresAt && (
                <Badge color="blue" className="text-sm">
                  <GiftIcon className="size-4 mr-1" />
                  Trial Period - {Math.max(0, Math.ceil((new Date(user.trialExpiresAt).getTime() - Date.now()) / (1000 * 60 * 60 * 24)))} days remaining
                </Badge>
              )}
              {user.subscriptionStatus === 'active' && (
                <Badge color="green" className="text-sm">
                  <CheckCircleIcon className="size-4 mr-1" />
                  Active Subscription
                </Badge>
              )}
            </div>
          </div>
        </div>

        {/* User Preferences */}
        <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-700 p-6">
          <Heading level={3} className="text-lg font-medium mb-4">User Preferences</Heading>
          <div className="bg-zinc-50 dark:bg-zinc-800 rounded-md p-4">
            <pre className="text-sm text-zinc-700 dark:text-zinc-300 overflow-x-auto">
              {formatJsonData(user.preferences)}
            </pre>
          </div>
        </div>

        {/* Raw API Response (Development Only) */}
        {process.env.NODE_ENV !== 'production' && rawUserData && (
          <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-700 p-6">
            <Heading level={3} className="text-lg font-medium mb-4">
              Raw API Response 
              <Badge color="yellow" className="ml-2">Development Only</Badge>
            </Heading>
            <Text color="subtle" className="mb-4 text-sm">
              This section shows the complete raw response from the user profile API for debugging purposes.
            </Text>
            <div className="bg-zinc-50 dark:bg-zinc-800 rounded-md p-4 max-h-96 overflow-auto">
              <pre className="text-xs text-zinc-700 dark:text-zinc-300">
                {JSON.stringify(rawUserData, null, 2)}
              </pre>
            </div>
          </div>
        )}
      </div>
    </SidebarLayout>
  );
};

export default MyAccountPage;