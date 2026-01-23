import React, { useState, useEffect } from 'react';
import { UserProfileResponse, LoginHistoryResponse, LoginHistoryEntry } from '../../types/api';
import { Avatar } from '../../components/avatar';
import { Heading } from '../../components/heading';
import { Text } from '../../components/text';
import { Badge } from '../../components/badge';
import {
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
  ExclamationTriangleIcon,
  ComputerDesktopIcon,
  GlobeAltIcon
} from '@heroicons/react/16/solid';

interface MyAccountPageProps {
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  user?: UserProfileResponse['user'] | null;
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
  const [loginHistory, setLoginHistory] = useState<LoginHistoryEntry[]>([]);
  const [loginHistoryLoading, setLoginHistoryLoading] = useState(true);
  const [loginHistoryPage, setLoginHistoryPage] = useState(1);
  const [loginHistoryTotal, setLoginHistoryTotal] = useState(0);
  const loginHistoryLimit = 10;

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

  // Fetch login history
  const fetchLoginHistory = async (page: number = 1): Promise<void> => {
    logger.debug('Fetching login history', { page });
    setLoginHistoryLoading(true);
    try {
      const response = await authenticatedFetch(`/api/user/login-history?page=${page}&limit=${loginHistoryLimit}`);

      if (!response.ok) {
        throw new Error(`Failed to fetch login history: ${response.status} ${response.statusText}`);
      }

      const data = await response.json();
      logger.debug('Login history data received', data);

      if (data.success && data.data) {
        setLoginHistory(data.data.activities || []);
        setLoginHistoryTotal(data.data.pagination?.total || 0);
        setLoginHistoryPage(data.data.pagination?.page || 1);
      }
    } catch (error) {
      logger.error('Error fetching login history:', error);
      // Non-critical error, don't set main error state
    } finally {
      setLoginHistoryLoading(false);
    }
  };

  // Parse user agent string for display
  const parseUserAgent = (userAgent: string | null): { browser: string; os: string } => {
    if (!userAgent) return { browser: 'Unknown', os: 'Unknown' };

    let browser = 'Unknown';
    let os = 'Unknown';

    // Detect browser
    if (userAgent.includes('Chrome') && !userAgent.includes('Edg')) {
      browser = 'Chrome';
    } else if (userAgent.includes('Firefox')) {
      browser = 'Firefox';
    } else if (userAgent.includes('Safari') && !userAgent.includes('Chrome')) {
      browser = 'Safari';
    } else if (userAgent.includes('Edg')) {
      browser = 'Edge';
    }

    // Detect OS
    if (userAgent.includes('Windows')) {
      os = 'Windows';
    } else if (userAgent.includes('Mac OS')) {
      os = 'macOS';
    } else if (userAgent.includes('Linux')) {
      os = 'Linux';
    } else if (userAgent.includes('Android')) {
      os = 'Android';
    } else if (userAgent.includes('iPhone') || userAgent.includes('iPad')) {
      os = 'iOS';
    }

    return { browser, os };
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

    // Fetch login history
    fetchLoginHistory(1);
  }, []);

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
    <>
      {/* Page Header */}
      <div className="mb-6">
        <Heading level={1}>My Account</Heading>
        <Text color="subtle" className="mt-1">
          View your account details and subscription status.
        </Text>
      </div>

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

        {/* Login History */}
        <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-700 p-6">
          <Heading level={3} className="text-lg font-medium mb-4">Login History</Heading>
          <Text color="subtle" className="mb-4 text-sm">
            Recent login activity for your account. Review this periodically for any suspicious activity.
          </Text>

          {loginHistoryLoading ? (
            <div className="text-center py-8">
              <Text color="subtle">Loading login history...</Text>
            </div>
          ) : loginHistory.length === 0 ? (
            <div className="text-center py-8">
              <Text color="subtle">No login history available yet.</Text>
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-zinc-200 dark:divide-zinc-700">
                  <thead>
                    <tr>
                      <th className="px-4 py-3 text-left text-xs font-medium text-zinc-500 uppercase tracking-wider">
                        Date & Time
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-zinc-500 uppercase tracking-wider">
                        IP Address
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-zinc-500 uppercase tracking-wider">
                        Device
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 dark:divide-zinc-700">
                    {loginHistory.map((entry) => {
                      const { browser, os } = parseUserAgent(entry.userAgent);
                      return (
                        <tr key={entry.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-800">
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="flex items-center">
                              <ClockIcon className="size-4 text-zinc-400 mr-2" />
                              <Text className="text-sm">{formatDate(entry.timestamp)}</Text>
                            </div>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="flex items-center">
                              <GlobeAltIcon className="size-4 text-zinc-400 mr-2" />
                              <Text className="text-sm font-mono">{entry.ipAddress || 'Unknown'}</Text>
                            </div>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="flex items-center">
                              <ComputerDesktopIcon className="size-4 text-zinc-400 mr-2" />
                              <Text className="text-sm">{browser} on {os}</Text>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Pagination */}
              {loginHistoryTotal > loginHistoryLimit && (
                <div className="mt-4 flex items-center justify-between">
                  <Text color="subtle" className="text-sm">
                    Showing {((loginHistoryPage - 1) * loginHistoryLimit) + 1} - {Math.min(loginHistoryPage * loginHistoryLimit, loginHistoryTotal)} of {loginHistoryTotal} entries
                  </Text>
                  <div className="flex space-x-2">
                    <button
                      onClick={() => fetchLoginHistory(loginHistoryPage - 1)}
                      disabled={loginHistoryPage <= 1}
                      className="px-3 py-1 text-sm border border-zinc-300 dark:border-zinc-600 rounded-md disabled:opacity-50 disabled:cursor-not-allowed hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    >
                      Previous
                    </button>
                    <button
                      onClick={() => fetchLoginHistory(loginHistoryPage + 1)}
                      disabled={loginHistoryPage * loginHistoryLimit >= loginHistoryTotal}
                      className="px-3 py-1 text-sm border border-zinc-300 dark:border-zinc-600 rounded-md disabled:opacity-50 disabled:cursor-not-allowed hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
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
    </>
  );
};

export default MyAccountPage;