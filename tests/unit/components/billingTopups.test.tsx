/**
 * Issue #34 P2: the Billing page is the balance, three top-ups, "Balance never expires" and the
 * ledger; no plans, no subscription card, no portal.
 *
 *   A. it shows the balance, $10/$25/$100 and no subscription UI
 *   B. a top-up button posts ONLY {tier} and goes to Stripe's URL
 *   C. back from Stripe, a credited session says how much was added and refreshes the balance
 *   D. still not credited after ~10 polls: "Your payment is processing"
 *   E. a cancelled checkout says nothing was charged
 *   F. a slow initial load never overwrites the credited balance a later refresh showed (review repro)
 */
import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('@heroicons/react/16/solid', () => new Proxy({}, { get: () => () => <span /> }));
jest.mock('@heroicons/react/20/solid', () => new Proxy({}, { get: () => () => <span /> }));
jest.mock('@heroicons/react/24/outline', () => new Proxy({}, { get: () => () => <span /> }));

import BillingSettings from '../../../src/views/settings/billing';

const json = (status: number, body: unknown) =>
  Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) } as Response);

let balanceMicros: number;
let credited: boolean;
let calls: Array<{ url: string; method: string; body?: unknown }>;

const wallet = () => ({ balanceUsdMicros: balanceMicros, balanceUsd: (balanceMicros / 1e6).toFixed(2), subscriptionStatus: 'none' });

const authenticatedFetch = jest.fn((url: string, options?: RequestInit) => {
  const method = options?.method || 'GET';
  calls.push({ url, method, body: options?.body ? JSON.parse(options.body as string) : undefined });
  if (url === '/api/auth/profile') return json(200, { data: { user: { id: 'u1' } } });
  if (url === '/api/billing/balance') return json(200, { status: 'success', data: wallet() });
  if (url === '/api/billing/trial-status') return json(200, { status: 'success', data: { status: 'funded', ...wallet() } });
  if (url.startsWith('/api/billing/transactions')) return json(200, { status: 'success', data: { transactions: [], pagination: null } });
  if (url === '/api/billing/topup' && method === 'POST') {
    return json(200, { status: 'success', data: { sessionId: 'cs_test_1', url: 'https://checkout.stripe.test/cs_test_1' } });
  }
  if (url.startsWith('/api/billing/topup/status')) {
    return json(200, { status: 'success', data: { credited, amountUsd: credited ? '25.00' : null, ...wallet() } });
  }
  return json(404, {});
});

const setUrl = (search: string) => window.history.replaceState({}, '', `/settings/billing${search}`);

const redirect = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  balanceMicros = 4_980_000;
  credited = false;
  calls = [];
  setUrl('');
});

const renderPage = () => render(<BillingSettings authenticatedFetch={authenticatedFetch} user={{ id: 'u1' } as never} pollIntervalMs={1} redirect={redirect} />);

describe('Billing page top-ups (Issue #34 P2)', () => {
  it('A. shows the balance, three top-ups and "Balance never expires", and no subscription UI', async () => {
    renderPage();
    expect(await screen.findByText('$4.98')).toBeInTheDocument();
    expect(screen.getByText('Balance never expires.')).toBeInTheDocument();
    for (const tier of [10, 25, 100]) {
      expect(screen.getByRole('button', { name: `Add $${tier}` })).toBeInTheDocument();
    }
    expect(screen.queryByText(/Subscribe/)).toBeNull();
    expect(screen.queryByText(/Manage Subscription/)).toBeNull();
    expect(screen.queryByText(/Choose a Subscription Plan/)).toBeNull();
    expect(calls.map(c => c.url)).not.toEqual(expect.arrayContaining(['/api/billing/plans', '/api/billing/subscription']));
  });

  it('B. a top-up posts only {tier} and goes to the Checkout URL', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Add $25' }));

    await waitFor(() => expect(redirect).toHaveBeenCalledWith('https://checkout.stripe.test/cs_test_1'));
    const post = calls.find(c => c.url === '/api/billing/topup');
    expect(post).toEqual({ url: '/api/billing/topup', method: 'POST', body: { tier: 25 } });
  });

  it('C. back from Stripe with a credited session: the amount is announced and the balance refreshed', async () => {
    setUrl('?topup=success&session_id=cs_test_1');
    credited = true;
    balanceMicros = 29_980_000;

    renderPage();

    expect(await screen.findByText('$25.00 has been added to your balance.')).toBeInTheDocument();
    expect(await screen.findByText('$29.98')).toBeInTheDocument();
    expect(calls.some(c => c.url === '/api/billing/topup/status?session_id=cs_test_1')).toBe(true);
    expect(window.location.search).toBe('');
  });

  it('D. still not credited after ten polls: "Your payment is processing"', async () => {
    setUrl('?topup=success&session_id=cs_test_1');

    renderPage();

    expect(await screen.findByText(/Your payment is processing/)).toBeInTheDocument();
    expect(calls.filter(c => c.url.startsWith('/api/billing/topup/status'))).toHaveLength(10);
  });

  it('E. a cancelled checkout says nothing was charged and polls nothing', async () => {
    setUrl('?topup=cancelled');

    renderPage();

    expect(await screen.findByText('Top-up cancelled. Nothing was charged.')).toBeInTheDocument();
    expect(calls.some(c => c.url.startsWith('/api/billing/topup/status'))).toBe(false);
  });

  // The reviewer's repro (docs/review/issue-34-p2/01-reviewer-return-race.test.tsx.txt).
  it('F. never replaces a confirmed credited balance with the initial pre-credit snapshot', async () => {
    setUrl('?topup=success&session_id=cs_test_1');
    let balanceReads = 0;
    let transactionReads = 0;
    let releaseInitial: (() => void) | undefined;
    const initialTransactions = new Promise<Response>(resolve => {
      releaseInitial = () => resolve({ ok: true, status: 200, json: async () => ({ data: { transactions: [], pagination: null } }) } as Response);
    });
    const raceFetch = (url: string) => {
      if (url === '/api/billing/balance') return json(200, { data: { balanceUsdMicros: ++balanceReads === 1 ? 4_980_000 : 29_980_000, subscriptionStatus: 'none' } });
      if (url === '/api/billing/trial-status') return json(200, { data: { status: 'funded', balanceUsdMicros: 29_980_000, subscriptionStatus: 'none' } });
      if (url.startsWith('/api/billing/transactions')) return ++transactionReads === 1 ? initialTransactions : json(200, { data: { transactions: [], pagination: null } });
      if (url.startsWith('/api/billing/topup/status')) return json(200, { data: { credited: true, amountUsd: '25.00' } });
      return json(200, { data: { user: { id: 'u1' } } });
    };

    render(<BillingSettings authenticatedFetch={raceFetch} user={{ id: 'u1' } as never} pollIntervalMs={0} redirect={redirect} />);
    await screen.findByText('$25.00 has been added to your balance.');
    releaseInitial!();

    await waitFor(() => expect(screen.getByTestId('billing-balance')).toHaveTextContent('$29.98'));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(screen.getByTestId('billing-balance')).toHaveTextContent('$29.98');
  });
});
