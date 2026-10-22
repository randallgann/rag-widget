import React, { useState, useEffect, useRef } from 'react';
import { Heading } from '../../components/heading';
import { Text } from '../../components/text';
import { Button } from '../../components/button';
import { TransactionHistory } from '../../components/transaction-history';
import { TrialStatus } from '../../components/trial-status';
import { formatBalanceUsd } from '../../components/token-balance';
import { UserProfileResponse } from '../../types/api';
import { createLogger } from '../../utils/logger';

const logger = createLogger('BILLING');

/** One-time top-ups (Issue #34 P2). The server maps the tier to the amount. */
export const TOPUP_TIERS = [10, 25, 100] as const;

/** After Stripe sends the user back, wait this long for the webhook's credit before saying "processing". */
const TOPUP_POLL_ATTEMPTS = 10;
const TOPUP_POLL_INTERVAL_MS = 1000;

interface BillingSettingsProps {
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  user?: UserProfileResponse['user'] | null;
  /** Test seams: the poll delay, and the navigation to Stripe Checkout. */
  pollIntervalMs?: number;
  redirect?: (url: string) => void;
}

type Notice = { type: 'success' | 'error' | 'info'; text: string };

const goTo = (url: string) => { window.location.href = url; };

export default function BillingSettings({ authenticatedFetch, user: initialUser, pollIntervalMs = TOPUP_POLL_INTERVAL_MS, redirect = goTo }: BillingSettingsProps) {
  const [user, setUser] = useState<UserProfileResponse['user'] | null>(initialUser || null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Billing data state
  const [balanceUsdMicros, setBalanceUsdMicros] = useState<number>(0);
  const [trialStatus, setTrialStatus] = useState<any>(null);
  const [transactions, setTransactions] = useState<any>({ transactions: [], pagination: null });

  // Each wallet refresh takes a generation number; only the newest one may write its results, so a
  // slow initial load can't overwrite the credited balance a later refresh already showed.
  const walletGeneration = useRef(0);

  // Top-up state
  const [topupLoading, setTopupLoading] = useState<number | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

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
        logger.error('Unexpected profile response structure', data);
        throw new Error('Invalid user profile data structure');
      }
    } catch (error) {
      logger.error('Error fetching user profile', error);
      throw error;
    }
  };

  const fetchBalance = async () => {
    const response = await authenticatedFetch('/api/billing/balance');
    if (!response.ok) throw new Error('Failed to fetch balance');
    const data = await response.json();
    return data.data;
  };

  const fetchTrialStatus = async () => {
    const response = await authenticatedFetch('/api/billing/trial-status');
    if (!response.ok) throw new Error('Failed to fetch balance status');
    const data = await response.json();
    return data.data;
  };

  const fetchTransactions = async (page = 1, limit = 10) => {
    const params = new URLSearchParams({ page: page.toString(), limit: limit.toString() });
    const response = await authenticatedFetch(`/api/billing/transactions?${params}`);
    if (!response.ok) throw new Error('Failed to fetch transactions');
    const data = await response.json();
    return data.data;
  };

  const refreshWallet = async () => {
    const generation = ++walletGeneration.current;
    const [balanceData, trialData, transactionsData] = await Promise.all([
      fetchBalance(),
      fetchTrialStatus(),
      fetchTransactions()
    ]);
    if (generation !== walletGeneration.current) return; // a newer refresh owns the page
    setBalanceUsdMicros(balanceData?.balanceUsdMicros || 0);
    setTrialStatus(trialData);
    setTransactions(transactionsData || { transactions: [], pagination: null });
  };

  const handleTopup = async (tier: number) => {
    setTopupLoading(tier);
    setNotice(null);
    try {
      const response = await authenticatedFetch('/api/billing/topup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tier }),
      });
      const result = await response.json();
      if (response.ok && result.status === 'success' && result.data?.url) {
        redirect(result.data.url);
        return;
      }
      setNotice({ type: 'error', text: result.message || 'Could not start the top-up. Nothing was charged.' });
    } catch (err) {
      logger.error('Error starting a top-up', err);
      setNotice({ type: 'error', text: 'Could not start the top-up. Nothing was charged.' });
    }
    setTopupLoading(null);
  };

  /**
   * Back from Stripe: the credit arrives by webhook, usually within a second or two. Ask whether
   * this session is credited yet for up to ~10 s, then say the payment is processing.
   */
  const awaitTopupCredit = async (sessionId: string) => {
    setNotice({ type: 'info', text: 'Confirming your payment…' });
    for (let attempt = 1; attempt <= TOPUP_POLL_ATTEMPTS; attempt++) {
      try {
        const response = await authenticatedFetch(`/api/billing/topup/status?session_id=${encodeURIComponent(sessionId)}`);
        if (response.ok) {
          const result = await response.json();
          if (result.data?.credited) {
            await refreshWallet();
            setNotice({ type: 'success', text: `$${result.data.amountUsd} has been added to your balance.` });
            return;
          }
        }
      } catch (err) {
        logger.error('Error checking the top-up status', err);
      }
      if (attempt < TOPUP_POLL_ATTEMPTS) {
        await new Promise<void>(resolve => setTimeout(resolve, pollIntervalMs));
      }
    }
    setNotice({ type: 'info', text: 'Your payment is processing. Your balance will update shortly; refresh this page in a minute.' });
  };

  // Fetch user profile if not available
  useEffect(() => {
    if (!user) {
      fetchUserProfile()
        .then(userData => {
          setUser(userData);
        })
        .catch(error => {
          logger.error('Failed to fetch user profile', error);
        });
    }
  }, []);

  // Load the balance, its notice and the ledger
  useEffect(() => {
    const load = async () => {
      setLoading(true);
      try {
        await refreshWallet();
        setError(null);
      } catch (err: any) {
        logger.error('Error loading billing data', err);
        setError('Failed to load billing information. Please refresh the page.');
      } finally {
        setLoading(false);
      }
    };

    load();
  }, [authenticatedFetch]); // authenticatedFetch is stable from App.tsx

  // Return from Stripe Checkout: ?topup=success&session_id=… or ?topup=cancelled
  useEffect(() => {
    const url = new URL(window.location.href);
    const topup = url.searchParams.get('topup');
    const sessionId = url.searchParams.get('session_id');
    if (!topup && !sessionId) return;

    url.searchParams.delete('topup');
    url.searchParams.delete('session_id');
    window.history.replaceState({}, document.title, url.toString());

    if (topup === 'cancelled') {
      setNotice({ type: 'info', text: 'Top-up cancelled. Nothing was charged.' });
    } else if (sessionId) {
      awaitTopupCredit(sessionId);
    }
  }, []);

  const noticeClass = notice?.type === 'success'
    ? 'bg-green-50 dark:bg-green-500/10 border border-green-200 dark:border-green-500/30 text-green-800 dark:text-green-400'
    : notice?.type === 'error'
      ? 'bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/30 text-red-800 dark:text-red-400'
      : 'bg-blue-50 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/30 text-blue-800 dark:text-blue-300';

  return (
    <>
        {/* Page Header */}
        <div className="mb-8">
          <Heading>Billing & Usage</Heading>
          <Text className="mt-2">Your prepaid balance, top-ups and history</Text>
        </div>

        {notice && (
          <div className={`mb-6 p-4 rounded-lg ${noticeClass}`} role="status" data-testid="billing-notice">
            <p>{notice.text}</p>
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="text-center">
              <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600 mx-auto"></div>
              <p className="mt-4 text-gray-600 dark:text-muted-foreground">Loading billing information...</p>
            </div>
          </div>
        ) : error ? (
          <div className="p-4 bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/30 rounded-lg">
            <p className="text-red-800 dark:text-red-400">{error}</p>
          </div>
        ) : (
          <>
            {/* Balance (Issue #34: one prepaid dollar balance) */}
            <div className="mb-8 p-6 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-sm" data-testid="billing-balance">
              <p className="text-sm text-gray-500 dark:text-gray-400">Balance</p>
              <p className="mt-1 text-3xl font-bold text-gray-900 dark:text-white">${formatBalanceUsd(balanceUsdMicros)}</p>
              <p className="mt-1 text-sm font-medium text-gray-700 dark:text-gray-300">Balance never expires.</p>
              <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
                Chat answers cost $0.02 each. Transcription costs $0.01 per minute (Whisper $0.03), with a 1-minute minimum per video.
              </p>
            </div>

            {/* Balance notice: low, empty or needs a top-up */}
            {trialStatus && (
              <div className="mb-8">
                <TrialStatus
                  data={trialStatus}
                />
              </div>
            )}

            {/* Top-ups (Issue #34 P2) */}
            <div className="mb-8" id="add-funds" data-testid="billing-topups">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-1">Add funds</h2>
              <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
                A one-time card payment through Stripe. No subscription; nothing renews.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {TOPUP_TIERS.map(tier => (
                  <Button
                    key={tier}
                    color={tier === 25 ? 'indigo' : 'zinc'}
                    onClick={() => handleTopup(tier)}
                    disabled={topupLoading !== null}
                    className="w-full !py-4 text-lg"
                  >
                    {topupLoading === tier ? 'Redirecting…' : `Add $${tier}`}
                  </Button>
                ))}
              </div>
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
    </>
  );
}
