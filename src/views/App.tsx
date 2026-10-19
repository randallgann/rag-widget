import React, { useState, useEffect, useRef, useCallback } from 'react';
import { BrowserRouter as Router, Route, Redirect, Switch } from 'react-router-dom';
import { UserProfileResponse } from '@/types/api';
import { createLogger, setVerboseLogging } from '../utils/logger';
import { VideoProcessingProvider } from '../contexts/VideoProcessingContext';
import { SignalRProvider } from '../contexts/SignalRContext';
import { UploadProvider } from '../contexts/UploadContext';
import { DashboardLayout } from '../components/DashboardLayout';
import { BrandLockup } from '../components/brand-logo';
import { AnimatedRoutes } from '../components/AnimatedRoutes';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { PageLoader } from '../components/loading';
import { ChannelsSkeleton } from '../components/loading/skeletons/ChannelsSkeleton';
import { LibrarySkeleton } from '../components/loading/skeletons/LibrarySkeleton';
import { TableSkeleton } from '../components/loading/skeletons/TableSkeleton';
import Dashboard from './dashboard';
import AddChannelButton from './channelOnboarding';
import { getLandingPageUrl } from '../utils/urlUtils';

// Route-level code splitting. Defined once at module scope: creating React.lazy inside a
// render callback makes a new component type on every App re-render, which remounts the
// page and re-suspends it — the page can sit on its Suspense fallback indefinitely.
const ChannelsPage = React.lazy(() => import('./channels'));
const ChannelDetailPage = React.lazy(() => import('./channels/detail'));
const ChannelChat = React.lazy(() => import('./channels/chat'));
const CollectionsPage = React.lazy(() => import('./collections'));
const BillingPage = React.lazy(() => import('./settings/billing'));
const MyAccountPage = React.lazy(() => import('./settings/account'));
const UploadPage = React.lazy(() => import('./upload'));
const LibraryPage = React.lazy(() => import('./library'));
const UserApiKeysPage = React.lazy(() => import('./userApiKeys'));
const TelemetryPage = React.lazy(() => import('./telemetry'));
const KnowledgePage = React.lazy(() => import('./knowledge'));
const WidgetsPage = React.lazy(() => import('./widgets'));
const WidgetDetailPage = React.lazy(() => import('./widgets/detail'));

// Configuration interface
interface AppConfig {
  environment: string;
  showDebug: boolean;
}

const logger = createLogger('APP');

interface AuthState {
  isAuthenticated: boolean;
  isLoading: boolean;
  user: UserProfileResponse['user'] | null;
  accessToken: string | null;
  tokenExpiresAt: number | null;
  // Auth0 login succeeded but no local user record exists for this identity
  // (backend returns 403 + code USER_NOT_PROVISIONED). We surface a dedicated
  // "sign out and sign in again" gate rather than a silently-broken dashboard.
  notProvisioned?: boolean;
}

// Function to decode JWT and extract expiration time
const getTokenExpiration = (token: string): number | null => {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) {
      throw new Error('Invalid token format');
    }
    
    // Base64 decode the payload (middle part)
    // Handle base64url format by replacing chars and adding padding
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padding = '='.repeat((4 - base64.length % 4) % 4);
    const jsonPayload = atob(base64 + padding);
    
    const payload = JSON.parse(jsonPayload);
    if (payload.exp) {
      return payload.exp * 1000; // Convert to milliseconds
    }
    return null;
  } catch (error) {
    logger.error('Failed to decode token:', error);
    return null;
  }
};

const App: React.FC = () => {
  // Use a ref to track the latest access token
  const latestAccessToken = useRef<string | null>(null);
  // Use ref for token refresh timer
  const tokenRefreshTimer = useRef<number | null>(null);
  
  const [authState, setAuthState] = useState<AuthState>({
    isAuthenticated: false,
    isLoading: true,
    user: null,
    accessToken: null,
    tokenExpiresAt: null
  });

  // App configuration state
  const [appConfig, setAppConfig] = useState<AppConfig>({
    environment: 'development',
    showDebug: false // Default to suppress; /api/config will enable for non-prod
  });

  // Track URL changes for state_token
  const [location, setLocation] = useState(window.location.href);

  // Clear token refresh timer
  const clearTokenRefreshTimer = useCallback(() => {
    if (tokenRefreshTimer.current !== null) {
      window.clearTimeout(tokenRefreshTimer.current);
      tokenRefreshTimer.current = null;
    }
  }, []);

  // Schedule token refresh based on expiration time
  const scheduleTokenRefresh = useCallback((expiresAt: number) => {
    // Clear any existing timer first
    clearTokenRefreshTimer();
    
    // Calculate time until refresh (5 minutes before expiration)
    const timeUntilRefresh = expiresAt - Date.now() - (5 * 60 * 1000);
    
    // Only schedule if the refresh time is in the future
    if (timeUntilRefresh > 0) {
      logger.debug(`Scheduling token refresh in ${Math.round(timeUntilRefresh / 1000)}s`);
      tokenRefreshTimer.current = window.setTimeout(() => {
        logger.debug('Executing scheduled token refresh');
        refreshToken();
      }, timeUntilRefresh);
    } else {
      // Token is already expired or about to expire, refresh immediately
      logger.debug('Token expired or about to expire, refreshing immediately');
      refreshToken();
    }
  }, []);

  // Listen for URL changes
  useEffect(() => {
    const handleUrlChange = () => {
      logger.debug('URL changed, updating location state');
      setLocation(window.location.href);
    };

    // Listen for popstate events (browser back/forward)
    window.addEventListener('popstate', handleUrlChange);
    
    return () => {
      window.removeEventListener('popstate', handleUrlChange);
    };
  }, []);

  // Cleanup token refresh timer on unmount
  useEffect(() => {
    return () => clearTokenRefreshTimer();
  }, [clearTokenRefreshTimer]);

    const setAccessToken = useCallback((token: string) => {
    logger.debug('Setting access token:', {
      tokenReceived: !!token,
      tokenLength: token?.length || 0,
      tokenPrefix: token ? token.substring(0, 5) + '...' : 'none'
    });

    // Update the ref immediately so it's available to authenticatedFetch
    latestAccessToken.current = token;

    // Get token expiration time
    const expiresAt = getTokenExpiration(token);

    if (expiresAt) {
      logger.debug('Token expiration time decoded:', {
        expiresAt: new Date(expiresAt).toISOString(),
        timeUntilExpiration: Math.round((expiresAt - Date.now()) / 1000) + 's'
      });

      // Schedule token refresh
      scheduleTokenRefresh(expiresAt);
    } else {
      logger.warn('Could not decode token expiration time');
    }

    // Update auth state with token. isLoading is intentionally NOT changed here —
    // callers are responsible for clearing isLoading after all prerequisite data
    // (including user profile) is ready.
    setAuthState(prevState => {
      const newState = {
        ...prevState,
        accessToken: token,
        tokenExpiresAt: expiresAt,
        isAuthenticated: true,
      };

      logger.debug('New auth state after setting token:', {
        isAuthenticated: newState.isAuthenticated,
        isLoading: newState.isLoading,
        hasToken: !!newState.accessToken,
        tokenLength: newState.accessToken?.length || 0,
        expiresAt: expiresAt ? new Date(expiresAt).toISOString() : 'unknown'
      });

      return newState;
    });
  }, [scheduleTokenRefresh]);

  // Check if there's a state_token in the URL (added for debugging)
  useEffect(() => {
    logger.debug('Checking URL for state_token', { currentUrl: location });
    
    const urlParams = new URLSearchParams(window.location.search);
    const stateToken = urlParams.get('state_token');
    
    if (stateToken) {
      logger.debug('State token found in URL', { 
        stateTokenLength: stateToken.length,
        stateTokenPrefix: stateToken.substring(0, 5) + '...'
      });
      
      // Exchange state token for access token
      (async () => {
        try {
          logger.debug('Starting token exchange with state token');
          
          const response = await fetch('/api/auth/token-exchange', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json'
            },
            credentials: 'include',
            body: JSON.stringify({ stateToken })
          });

          if (!response.ok) {
            logger.error(`Token exchange failed with status ${response.status}:`, { statusText: response.statusText });
            throw new Error(`Failed to exchange token: ${response.status}`);
          }

          const data = await response.json();
          logger.debug('State-To-Access token exchange response received', { 
            success: !!data.accessToken,
            accessTokenLength: data.accessToken ? data.accessToken.length : 0,
            hasUserData: !!data.user
          });
          
          // Store the access token in memory and check its expiration
          if (data.accessToken) {
            setAccessToken(data.accessToken);
            logger.debug('Successfully exchanged state token for access token');

            // Phase 16 D-P3: check for post-login checkout intent. Whitelist plan to
            // 'creator' | 'studio' on the client too (defense-in-depth; server enforces).
            const intent = urlParams.get('intent');
            const planKey = urlParams.get('plan');
            if (intent === 'checkout' && (planKey === 'creator' || planKey === 'studio')) {
              logger.debug('Checkout intent detected after token exchange', { plan: planKey });
              try {
                const checkoutResp = await fetch('/api/billing/create-checkout-session', {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${data.accessToken}`
                  },
                  credentials: 'include',
                  body: JSON.stringify({ surface: planKey })
                });

                if (!checkoutResp.ok) {
                  throw new Error(`Checkout session creation failed: ${checkoutResp.status}`);
                }

                const checkoutData = await checkoutResp.json();
                const checkoutUrl = checkoutData?.data?.url || checkoutData?.url;
                if (!checkoutUrl) {
                  throw new Error('No checkout URL returned from server');
                }

                // Scrub intent/plan from the URL before redirecting so a back-button
                // navigation does not retrigger checkout.
                const scrubUrl = new URL(window.location.href);
                scrubUrl.searchParams.delete('intent');
                scrubUrl.searchParams.delete('plan');
                window.history.replaceState({}, document.title, scrubUrl.toString());

                window.location.href = checkoutUrl;
                return; // navigation imminent
              } catch (checkoutError) {
                logger.error('Failed to start checkout after login:', checkoutError);
                alert('Unable to start checkout. Please try again — your account has not been charged.');
                // Scrub URL params even on failure to avoid retrigger loops
                const scrubUrl = new URL(window.location.href);
                scrubUrl.searchParams.delete('intent');
                scrubUrl.searchParams.delete('plan');
                window.history.replaceState({}, document.title, scrubUrl.toString());
              }
            }
          }
          
          // If user data is included in the response, update the auth state
          if (data.user) {
            logger.debug('User data received from database via token exchange response', {
              userId: data.user.id.substring(0, 6) + '...',
              auth0Id: data.user.auth0Id?.substring(0, 6) + '...',
              hasEmail: !!data.user.email,
              role: data.user.role
            });

            setAuthState(prevState => ({
              ...prevState,
              user: data.user,
              isAuthenticated: true,
              isLoading: false,  // Safe to render — user.role is available
            }));
          } else {
            // Token exchanged but no user data — clear loading anyway
            // (user profile will be fetched by component-level fallback)
            setAuthState(prevState => ({
              ...prevState,
              isLoading: false,
            }));
          }
        } catch (error) {
          logger.error('Failed to exchange state token:', error);
          setAuthState(prevState => ({
            ...prevState,
            isLoading: false
          }));
        }
      })();
      
      // Clean up the URL to avoid confusion
      const url = new URL(window.location.href);
      url.searchParams.delete('state_token');
      window.history.replaceState({}, document.title, url.toString());
      
      // After token exchange, fetch user profile information immediately
      // to ensure it's available when rendering Dashboard component
      // (async () => {
      //   try {
      //     if (latestAccessToken.current) {
      //       logger.debug('Fetching user profile after token exchange');
      //       const response = await fetch('/api/auth/profile', {
      //         headers: {
      //           'Authorization': `Bearer ${latestAccessToken.current}`
      //         },
      //         credentials: 'include'
      //       });
            
      //       if (response.ok) {
      //         const data = await response.json();
      //         logger.debug('User profile fetched successfully', {
      //           hasUserData: !!data?.data?.user
      //         });
              
      //         // Update auth state with user information
      //         setAuthState(prevState => ({
      //           ...prevState,
      //           user: data?.data?.user || null
      //         }));
      //       }
      //     }
      //   } catch (error) {
      //     logger.error('Failed to fetch user profile after token exchange:', error);
      //   }
      // })();
    }
  }, [location, setAccessToken]); // This will re-run whenever the URL changes

  const checkAuth = async (): Promise<{ isAuthenticated: boolean; needsTokenRefresh: boolean }> => {
    logger.debug('Checking authentication status');
    try {
      // First, check if we have cookies - show actual cookie content in dev mode
      const cookiesAvailable = document.cookie ? 'Yes' : 'No';
      logger.debug('Cookies available:', cookiesAvailable);

      if (process.env.NODE_ENV !== 'production') {
        const cookies = document.cookie.split(';').map(c => c.trim());
        logger.debug('Cookie details:', {
          count: cookies.length,
          names: cookies.map(c => c.split('=')[0])
        });
      }

      const response = await fetch('/api/auth/check', {
        credentials: 'include', // Include cookies in the request
        headers: {
          'Cache-Control': 'no-cache' // Prevent caching
        }
      });

      if (!response.ok) {
        throw new Error(`Failed to check authentication status: ${response.status}`);
      }

      const jsonResponse = await response.json();

      // Log the full response in development mode
      if (process.env.NODE_ENV !== 'production') {
        logger.debug('Auth check full response:', JSON.stringify(jsonResponse, null, 2));
      } else {
        logger.debug('Auth check response:', jsonResponse);
      }

      const { data } = jsonResponse;

      // Show more detailed debug info
      logger.debug('Auth check details:', {
        hasRefreshToken: data?.hasRefreshToken || false,
        tokenValid: data?.tokenValid || false,
        isAuthenticated: data?.isAuthenticated || false
      });

      const isAuthenticated = data?.isAuthenticated || false;

      // Check if we need to refresh the token
      // We need a refresh if authenticated but no access token in memory
      const hasAccessToken = !!latestAccessToken.current;
      const needsTokenRefresh = isAuthenticated && !hasAccessToken;

      logger.debug('Token refresh check:', {
        isAuthenticated,
        hasAccessToken,
        needsTokenRefresh
      });

      // If we're authenticated but need token refresh, keep isLoading true
      // The calling code will refresh the token and then set isLoading to false
      setAuthState(prevState => {
        // Check if auth status has changed or user data has changed
        const authChanged = prevState.isAuthenticated !== isAuthenticated;
        const userChanged = JSON.stringify(prevState.user) !== JSON.stringify(data?.user);

        if (authChanged || userChanged || prevState.isLoading) {
          logger.info(`Authentication status ${authChanged ? 'changed' : 'unchanged'}: ${isAuthenticated ? 'Authenticated' : 'Not authenticated'}`);

          return {
            isAuthenticated,
            // Keep loading if we're authenticated but need to refresh token
            isLoading: needsTokenRefresh,
            user: data?.user || null,
            accessToken: prevState.accessToken,
            tokenExpiresAt: prevState.tokenExpiresAt
          };
        }

        // No change, return previous state to avoid re-renders
        return prevState;
      });

      return { isAuthenticated, needsTokenRefresh };
    } catch (error) {
      logger.error('Auth check failed:', error);
      // Preserve the access token when auth check fails
      setAuthState(prevState => {
        // Only update if we're changing from authenticated to not authenticated
        if (prevState.isAuthenticated || prevState.isLoading) {
          return {
            isAuthenticated: false,
            isLoading: false,
            user: null,
            accessToken: prevState.accessToken, // Keep existing token
            tokenExpiresAt: prevState.tokenExpiresAt
          };
        }
        return prevState;
      });
      return { isAuthenticated: false, needsTokenRefresh: false };
    }
  };

  // Fetch app configuration
  const fetchAppConfig = async () => {
    try {
      const response = await fetch('/api/config');
      if (response.ok) {
        const result = await response.json();
        if (result.success && result.data) {
          setAppConfig(result.data);
          setVerboseLogging(result.data.showDebug);
          logger.debug('App config loaded:', result.data);
        }
      }
    } catch (error) {
      logger.error('Failed to fetch app config:', error);
      // Keep default config (showDebug: true) if fetch fails
    }
  };

  // Refresh token function - defined before useEffect that uses it
  const refreshToken = async (): Promise<boolean> => {
    try {
      logger.debug('Attempting to refresh token');

      // Clear any existing refresh timer since we're refreshing now
      clearTokenRefreshTimer();

      const response = await fetch('/api/auth/refresh', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json'
        }
      });

      if (!response.ok) {
        logger.error(`Token refresh failed with status ${response.status}`);
        return false;
      }

      const data = await response.json();
      if (data.accessToken) {
        logger.debug('Token refreshed successfully');
        setAccessToken(data.accessToken);
        return true;
      }

      return false;
    } catch (error) {
      logger.error('Error refreshing token:', error);
      return false;
    }
  };

  useEffect(() => {
    const initializeAuth = async () => {
      // Fetch app configuration first
      fetchAppConfig();

      // Check authentication status on component mount
      const { isAuthenticated: _isAuthenticated, needsTokenRefresh } = await checkAuth();

      // If authenticated but no access token, refresh the token
      if (needsTokenRefresh) {
        logger.debug('Authenticated but no access token, initiating token refresh');
        const refreshed = await refreshToken();

        if (!refreshed) {
          logger.warn('Token refresh failed, user will need to re-authenticate');
          // Set isLoading to false since refresh failed
          setAuthState(prevState => ({
            ...prevState,
            isLoading: false,
            // Keep isAuthenticated true - the 401 handling in authenticatedFetch will retry
          }));
        } else {
          // Token refresh succeeded — fetch user profile BEFORE clearing isLoading
          // so that route guards have user.role available on first render
          logger.debug('Token refreshed, fetching user profile before clearing isLoading');
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 10000);
          try {
            const profileResponse = await fetch('/api/auth/profile', {
              headers: {
                'Authorization': `Bearer ${latestAccessToken.current}`
              },
              credentials: 'include',
              signal: controller.signal
            });
            clearTimeout(timeoutId);

            if (profileResponse.ok) {
              const profileData = await profileResponse.json();
              const user = profileData?.data?.user || profileData?.user || null;
              logger.debug('User profile fetched after token refresh', { hasUser: !!user, role: user?.role });

              setAuthState(prevState => ({
                ...prevState,
                user,
                isLoading: false,  // NOW safe to render — user.role is available
              }));
            } else {
              logger.error('Profile fetch returned non-OK status:', profileResponse.status);
              // Distinguish "authenticated but no local account" (403 +
              // USER_NOT_PROVISIONED) from a transient error, so we can gate to
              // a re-login prompt instead of a broken dashboard.
              let notProvisioned = false;
              if (profileResponse.status === 403) {
                try {
                  const body = await profileResponse.clone().json();
                  notProvisioned = body?.code === 'USER_NOT_PROVISIONED';
                } catch {
                  // ignore non-JSON body
                }
              }
              setAuthState(prevState => ({
                ...prevState,
                isLoading: false,
                notProvisioned,
              }));
            }
          } catch (error) {
            clearTimeout(timeoutId);
            logger.error('Failed to fetch user profile after token refresh:', error);
            setAuthState(prevState => ({
              ...prevState,
              isLoading: false,  // Clear loading to avoid infinite spinner
            }));
          }
        }
      }
    };

    initializeAuth();
  }, []);

  // Enhanced authenticated fetch with token refresh capability
  const authenticatedFetch = async (url: string, options: RequestInit = {}): Promise<Response> => {
    // Start with the provided options or empty object
    const fetchOptions: RequestInit = { ...options };

    // Add credentials to include cookies
    fetchOptions.credentials = 'include';

    // Initialize headers if not provided
    if (!fetchOptions.headers) {
      fetchOptions.headers = {};
    }

    // Use the ref for the latest token instead of state to avoid closure issues
    const token = latestAccessToken.current;

    // Log state for debugging
    logger.debug('authenticatedFetch called:', {
      url,
      hasAccessToken: !!token,
      accessTokenLength: token ? token.length : 0,
      stateAccessToken: authState.accessToken ? 'present' : 'missing',
      isAuthenticated: authState.isAuthenticated
    });

    // Add Authorization header if we have a token
    if (token) {
      (fetchOptions.headers as Record<string, string>)['Authorization'] = `Bearer ${token}`;
      logger.debug(`Adding Authorization header for request to ${url}`);
    } else {
      logger.warn(`No access token available for request to ${url}`);
    }

    try {
      // Check if token is expired before making the request
      if (authState.tokenExpiresAt && Date.now() > authState.tokenExpiresAt - (60 * 1000)) {
        logger.debug('Token expired or about to expire, refreshing before request');
        await refreshToken();
        
        // Update the token in the request headers
        const newToken = latestAccessToken.current;
        if (newToken) {
          (fetchOptions.headers as Record<string, string>)['Authorization'] = `Bearer ${newToken}`;
        }
      }
      
      // Make the request
      const response = await fetch(url, fetchOptions);
      
      // If the response is unauthorized and we haven't already tried to refresh
      if (response.status === 401 && !url.includes('/api/auth/refresh')) {
        logger.debug('Received 401, attempting token refresh');
        
        // Try to refresh the token
        const refreshed = await refreshToken();
        
        if (refreshed) {
          // Update the token in the headers with the new one
          const newToken = latestAccessToken.current;
          if (newToken) {
            logger.debug('Retrying request with new token');
            (fetchOptions.headers as Record<string, string>)['Authorization'] = `Bearer ${newToken}`;

            // Retry the request with the new token
            return fetch(url, fetchOptions);
          }
        }
      }

      // Global detection: a 403 USER_NOT_PROVISIONED on ANY authenticated call
      // means the logged-in Auth0 identity has no local account. Flip the gate
      // so the whole app prompts a clean re-login instead of failing silently.
      if (response.status === 403) {
        try {
          const peek = await response.clone().json();
          if (peek?.code === 'USER_NOT_PROVISIONED') {
            setAuthState(prev => (prev.notProvisioned ? prev : { ...prev, notProvisioned: true, isLoading: false }));
          }
        } catch {
          // Non-JSON 403 body — not our signal; ignore.
        }
      }

      return response;
    } catch (error) {
      logger.error(`Fetch error for ${url}:`, error);
      throw error;
    }
  };

  // Redirect to login if not authenticated (kept for potential future use)
  const _ProtectedRoute = ({ component: Component, ...rest }: any) => {
    logger.debug(`ProtectedRoute (${rest.path}) - auth state:`, {
      isLoading: authState.isLoading,
      isAuthenticated: authState.isAuthenticated,
      hasAccessToken: !!authState.accessToken,
      accessTokenLength: authState.accessToken ? authState.accessToken.length : 0
    });

    return (
      <Route
        {...rest}
        render={(props) => {
          if (authState.isLoading) {
            logger.debug(`Loading state for protected route: ${rest.path}`);
            return <PageLoader message="Loading..." />;
          }

          if (authState.isAuthenticated) {
            logger.debug(`User authenticated, rendering protected route: ${rest.path} with accessToken:`, {
              hasToken: !!authState.accessToken,
              tokenLength: authState.accessToken ? authState.accessToken.length : 0
            });
            // Make sure we're passing a user object that matches UserProfileResponse['user']
            return <Component
              {...props}
              authenticatedFetch={authenticatedFetch}
              user={authState.user}
            />;
          }

          logger.debug(`User not authenticated, redirecting to homepage from: ${rest.path}`);
          return <Redirect to={{ pathname: "/", state: { from: props.location } }} />;
        }}
      />
    );
  };

  // Redirect to dashboard if already authenticated
  const GuestRoute = ({ component: Component, ...rest }: any) => {
    logger.debug(`GuestRoute (${rest.path}) - auth state:`, {
      isLoading: authState.isLoading,
      isAuthenticated: authState.isAuthenticated
    });

    return (
      <Route
        {...rest}
        render={(props) => {
          if (authState.isLoading) {
            logger.debug(`Loading state for guest route: ${rest.path}`);
            return <PageLoader message="Loading..." />;
          }
          
          if (!authState.isAuthenticated) {
            logger.debug(`User not authenticated, rendering guest route: ${rest.path}`);
            return <Component {...props} />;
          }
          
          logger.debug(`User authenticated, redirecting to dashboard from: ${rest.path}`);
          return <Redirect to="/dashboard" />;
        }}
      />
    );
  };

  // Handle user logout
  const handleLogout = async (): Promise<void> => {
    clearTokenRefreshTimer();
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
      // Clear auth state
      latestAccessToken.current = null;
      setAuthState({
        isAuthenticated: false,
        isLoading: false,
        user: null,
        accessToken: null,
        tokenExpiresAt: null
      });
      window.location.href = window.location.origin;
    } catch (err) {
      logger.error('Logout failed:', err);
    }
  };

  // Full sign-out that ALSO clears the Auth0 SSO session (redirect to the
  // returned Auth0 /v2/logout URL). Without this, a re-login would silently
  // re-authenticate the same identity — so a not-provisioned account could
  // never escape the loop. Used by the not-provisioned gate.
  const handleReauthLogout = async (): Promise<void> => {
    clearTokenRefreshTimer();
    latestAccessToken.current = null;
    try {
      const res = await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
      const data = await res.json().catch(() => null);
      const logoutUrl = data?.logoutUrl || data?.data?.logoutUrl;
      window.location.href = logoutUrl || `${window.location.origin}/api/auth/login`;
    } catch (err) {
      logger.error('Re-auth logout failed:', err);
      window.location.href = `${window.location.origin}/api/auth/login`;
    }
  };

  // Home page component
  const HomePage: React.FC = () => {
    const handleLogin = () => {
      window.location.href = window.location.origin + '/api/auth/login';
    };

    return (
      <div className="hero-glow min-h-screen flex flex-col items-center justify-center bg-gray-50 dark:bg-zinc-950">
        <div className="max-w-md w-full px-6 py-8 bg-white dark:bg-zinc-900 shadow-md rounded-lg dark:rounded-xl dark:shadow-none dark:ring-1 dark:ring-border">
          <h1 className="mb-6 flex justify-center">
            <BrandLockup size="lg" />
          </h1>
          <p className="text-gray-600 dark:text-zinc-400 text-center mb-8">
            A SaaS service that enables YouTube content creators to add an AI-powered Q&A widget to their websites.
          </p>
          <div className="flex justify-center">
            <button
              onClick={handleLogin}
              className="rounded-full bg-primary px-8 py-3 text-lg font-medium text-primary-foreground hover:bg-primary/80 active:bg-primary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              Log In / Sign Up
            </button>
          </div>
        </div>
      </div>
    );
  };
  
  // Gate: the Auth0 login succeeded but there's no local account for this
  // identity. Rather than a dashboard full of failing requests, show a clear,
  // actionable prompt to sign out (clearing the Auth0 session) and sign back in.
  if (authState.notProvisioned) {
    return (
      <div className="hero-glow min-h-screen flex flex-col items-center justify-center bg-gray-50 dark:bg-zinc-950 px-4">
        <div className="max-w-md w-full px-6 py-8 bg-white dark:bg-zinc-900 shadow-md rounded-lg dark:rounded-xl dark:shadow-none dark:ring-1 dark:ring-border text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-amber-100 dark:bg-amber-900/30">
            <svg className="h-6 w-6 text-amber-600 dark:text-amber-400" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m0 3.75h.008M10.34 3.94l-8.4 14.55A1.5 1.5 0 003.24 21h17.52a1.5 1.5 0 001.3-2.51L13.66 3.94a1.5 1.5 0 00-2.6 0z" />
            </svg>
          </div>
          <h1 className="text-xl font-semibold mb-2">Account not set up</h1>
          <p className="text-gray-600 dark:text-zinc-400 mb-6">
            You&rsquo;re signed in, but this account isn&rsquo;t provisioned here yet.
            Sign out and sign back in with a set-up account (or contact your administrator).
          </p>
          <button
            onClick={handleReauthLogout}
            className="w-full rounded-full bg-primary px-6 py-3 font-medium text-primary-foreground hover:bg-primary/80 active:bg-primary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            Sign out &amp; sign in again
          </button>
        </div>
      </div>
    );
  }

  return (
    <Router>
      {/* Debug bar in development mode */}
      {appConfig.showDebug && (
        <div style={{ 
          position: 'fixed', 
          bottom: 0, 
          left: 0, 
          right: 0, 
          backgroundColor: '#f0f0f0',
          padding: '5px 10px',
          fontSize: '12px',
          zIndex: 9999
        }}>
          Auth status: {authState.isLoading ? 'Loading...' : (authState.isAuthenticated ? 'Authenticated' : 'Not authenticated')}
          &nbsp;|&nbsp;
          Token expires: {authState.tokenExpiresAt ? new Date(authState.tokenExpiresAt).toLocaleTimeString() : 'N/A'}
          &nbsp;|&nbsp;
          Path: {window.location.pathname}
          &nbsp;|&nbsp;
          <button onClick={() => checkAuth()} style={{ textDecoration: 'underline' }}>
            Refresh auth
          </button>
          &nbsp;|&nbsp;
          <button onClick={refreshToken} style={{ textDecoration: 'underline' }}>
            Refresh token
          </button>
          &nbsp;|&nbsp;
          <button 
            onClick={() => {
              clearTokenRefreshTimer();
              fetch('/api/auth/logout', { method: 'POST', credentials: 'include' })
                .then(() => window.location.href = window.location.origin)
                .catch(err => logger.error('Logout failed', err));
            }} 
            style={{ textDecoration: 'underline' }}
          >
            Logout
          </button>
        </div>
      )}
      
      {/* Wrap the entire application with providers to ensure shared connections */}
      <VideoProcessingProvider accessToken={authState.accessToken}>
        {/* Add UploadProvider with authenticated fetch */}
        <UploadProvider
          authenticatedFetch={authenticatedFetch}
          isAuthenticated={authState.isAuthenticated}
          hasAccessToken={!!authState.accessToken}
        >
          {/* Add SignalRProvider with getAuthToken function */}
          <SignalRProvider getAuthToken={async () => {
            // Try to use the existing access token from state/ref
            if (latestAccessToken.current) {
              return latestAccessToken.current;
            }
            
            // If no token, try to refresh
            logger.debug('No token available for SignalR, refreshing');
            const success = await refreshToken();
            if (success && latestAccessToken.current) {
              return latestAccessToken.current;
            }
            
            // If refresh failed, try auth check as fallback
            logger.debug('Token refresh failed, trying auth check');
            await checkAuth();
            
            // Return whatever token we have now, might still be null
            return latestAccessToken.current || '';
          }}>
          <Switch>
            {/* Guest route for home/landing page */}
            <GuestRoute exact path="/" component={HomePage} />

            {/* All authenticated routes wrapped in DashboardLayout */}
            <Route path="*" render={() => {
              // Show loading state while checking authentication
              if (authState.isLoading) {
                return <PageLoader message="Loading..." />;
              }

              // Redirect to landing page if not authenticated
              // Use full-page navigation so the request goes through ingress
              // to the landing page service, rather than staying in the SPA
              if (!authState.isAuthenticated) {
                window.location.href = getLandingPageUrl();
                return <PageLoader message="Redirecting..." />;
              }

              // Derive admin status for route guards
              const isAdmin = authState.user?.role === 'admin';

              // Render authenticated routes within DashboardLayout
              return (
                <DashboardLayout user={authState.user} onLogout={handleLogout}>
                  <AnimatedRoutes>
                    <Switch>
                    <Route exact path="/dashboard" render={(props) => (
                      <Dashboard
                        {...props}
                        authenticatedFetch={authenticatedFetch}
                        user={authState.user}
                      />
                    )} />

                    <Route exact path="/channels" render={() => {
                      return (
                        <ErrorBoundary fallbackMessage="Failed to load channels">
                          <React.Suspense fallback={<ChannelsSkeleton />}>
                            <ChannelsPage authenticatedFetch={authenticatedFetch} user={authState.user} />
                          </React.Suspense>
                        </ErrorBoundary>
                      );
                    }} />

                    <Route exact path="/collections" render={() => {
                      return (
                        <ErrorBoundary fallbackMessage="Failed to load API transcriptions">
                          <React.Suspense fallback={<TableSkeleton rows={4} columns={7} />}>
                            <CollectionsPage authenticatedFetch={authenticatedFetch} user={authState.user} />
                          </React.Suspense>
                        </ErrorBoundary>
                      );
                    }} />

                    <Route path="/channels/new" render={() => {
                      return <AddChannelButton />;
                    }} />

                    <Route exact path="/channels/:channelId" render={(props) => {
                      return (
                        <ErrorBoundary fallbackMessage="Failed to load channel details">
                          <React.Suspense fallback={<PageLoader message="Loading channel details..." />}>
                            <ChannelDetailPage
                              {...props}
                              authenticatedFetch={authenticatedFetch}
                              user={authState.user}
                            />
                          </React.Suspense>
                        </ErrorBoundary>
                      );
                    }} />

                    <Route path="/channels/:channelId/chat" render={(props) => {
                      return (
                        <ErrorBoundary fallbackMessage="Failed to load chat">
                          <React.Suspense fallback={<PageLoader message="Loading chat..." />}>
                            <ChannelChat
                              {...props}
                              authenticatedFetch={authenticatedFetch}
                              user={authState.user}
                            />
                          </React.Suspense>
                        </ErrorBoundary>
                      );
                    }} />

                    {/* Settings Routes */}
                    <Route exact path="/settings/billing" render={(props) => {
                      return (
                        <ErrorBoundary fallbackMessage="Failed to load billing">
                          <React.Suspense fallback={<PageLoader message="Loading billing..." />}>
                            <BillingPage
                              {...props}
                              authenticatedFetch={authenticatedFetch}
                              user={authState.user}
                            />
                          </React.Suspense>
                        </ErrorBoundary>
                      );
                    }} />

                    <Route exact path="/settings/account" render={(props) => {
                      return (
                        <ErrorBoundary fallbackMessage="Failed to load account settings">
                          <React.Suspense fallback={<PageLoader message="Loading account settings..." />}>
                            <MyAccountPage
                              {...props}
                              authenticatedFetch={authenticatedFetch}
                              user={authState.user}
                            />
                          </React.Suspense>
                        </ErrorBoundary>
                      );
                    }} />

                    {/* Upload & Library Routes */}
                    <Route exact path="/upload" render={(props) => {
                      if (!isAdmin) return <Redirect to="/dashboard" />;
                      return (
                        <ErrorBoundary fallbackMessage="Failed to load upload page">
                          <React.Suspense fallback={<PageLoader message="Loading upload..." />}>
                            <UploadPage
                              {...props}
                              authenticatedFetch={authenticatedFetch}
                              user={authState.user}
                            />
                          </React.Suspense>
                        </ErrorBoundary>
                      );
                    }} />

                    <Route exact path="/library" render={(props) => {
                      if (!isAdmin) return <Redirect to="/dashboard" />;
                      return (
                        <ErrorBoundary fallbackMessage="Failed to load library">
                          <React.Suspense fallback={<LibrarySkeleton />}>
                            <LibraryPage
                              {...props}
                              authenticatedFetch={authenticatedFetch}
                              user={authState.user}
                            />
                          </React.Suspense>
                        </ErrorBoundary>
                      );
                    }} />

                    {/* User AI Provider API Keys Management */}
                    <Route exact path="/user-api-keys" render={(props) => {
                      return (
                        <ErrorBoundary fallbackMessage="Failed to load AI provider keys">
                          <React.Suspense fallback={<PageLoader message="Loading AI provider keys..." />}>
                            <UserApiKeysPage
                              {...props}
                              authenticatedFetch={authenticatedFetch}
                              user={authState.user}
                            />
                          </React.Suspense>
                        </ErrorBoundary>
                      );
                    }} />

                    {/* Telemetry Dashboard */}
                    <Route exact path="/telemetry" render={(props) => {
                      return (
                        <ErrorBoundary fallbackMessage="Failed to load telemetry">
                          <React.Suspense fallback={<PageLoader message="Loading telemetry..." />}>
                            <TelemetryPage
                              {...props}
                              authenticatedFetch={authenticatedFetch}
                              user={authState.user}
                            />
                          </React.Suspense>
                        </ErrorBoundary>
                      );
                    }} />

                    {/* Knowledge Overview — the ownership tree (KC-23) */}
                    <Route exact path="/knowledge" render={(props) => {
                      return (
                        <ErrorBoundary fallbackMessage="Failed to load knowledge overview">
                          <React.Suspense fallback={<PageLoader message="Loading knowledge overview..." />}>
                            <KnowledgePage
                              {...props}
                              authenticatedFetch={authenticatedFetch}
                              user={authState.user}
                            />
                          </React.Suspense>
                        </ErrorBoundary>
                      );
                    }} />

                    {/* Widgets Management */}
                    <Route exact path="/widgets" render={(props) => {
                      return (
                        <ErrorBoundary fallbackMessage="Failed to load widgets">
                          <React.Suspense fallback={<TableSkeleton rows={4} columns={5} />}>
                            <WidgetsPage
                              {...props}
                              authenticatedFetch={authenticatedFetch}
                              user={authState.user}
                            />
                          </React.Suspense>
                        </ErrorBoundary>
                      );
                    }} />

                    <Route exact path="/widgets/:widgetId" render={(props) => {
                      return (
                        <ErrorBoundary fallbackMessage="Failed to load widget details">
                          <React.Suspense fallback={<PageLoader message="Loading widget details..." />}>
                            <WidgetDetailPage
                              {...props}
                              authenticatedFetch={authenticatedFetch}
                              user={authState.user}
                            />
                          </React.Suspense>
                        </ErrorBoundary>
                      );
                    }} />

                    {/* Catch all route for authenticated users - redirect to dashboard */}
                    <Route path="*" render={(props) => {
                      logger.warn(`Authenticated user accessed unknown route: ${props.location.pathname}`);
                      return <Redirect to="/dashboard" />;
                    }} />
                  </Switch>
                  </AnimatedRoutes>
                </DashboardLayout>
              );
            }} />
          </Switch>
          </SignalRProvider>
        </UploadProvider>
      </VideoProcessingProvider>
    </Router>
  );
};

export default App;