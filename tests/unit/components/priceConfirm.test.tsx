/**
 * Issue #34 P3: the price-confirm dialog (channel processing, uploads, widget content) and the
 * widget spending settings.
 *
 *   A. the dialog shows "… for $X.XX. Balance $Y.YY." and Confirm only when the balance covers it;
 *      otherwise a "Top up" link to Billing and no Confirm
 *   B. the summaries round the price UP to the cent and floor the balance
 *   C. the spending section saves the cap in dollars and shows "Paused: …"
 */
import { describe, it, expect, jest } from '@jest/globals';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('@heroicons/react/16/solid', () => new Proxy({}, { get: () => () => <span /> }));
jest.mock('@heroicons/react/20/solid', () => new Proxy({}, { get: () => () => <span /> }));

import { PriceConfirmDialog } from '../../../src/components/price-confirm-dialog';
import { processQuoteSummary } from '../../../src/views/channels/detail';
import { WidgetSpending, WidgetPausedBadge } from '../../../src/views/widgets/components/WidgetSpending';

describe('A. PriceConfirmDialog', () => {
  it('offers Confirm when the balance covers the price', () => {
    const onConfirm = jest.fn();
    render(
      <PriceConfirmDialog open title="Process videos" confirmLabel="Process" confirming={false} onConfirm={onConfirm} onClose={() => undefined}
        quote={{ summary: 'Process 2 videos (12 min) for $0.12.', balanceUsd: '4.98', sufficientFunds: true, notes: ['Intro: already processed'] }} />
    );
    expect(screen.getByTestId('price-confirm-summary')).toHaveTextContent('Process 2 videos (12 min) for $0.12. Balance $4.98.');
    expect(screen.getByText('Intro: already processed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Process' }));
    expect(onConfirm).toHaveBeenCalled();
  });

  it('a short balance offers "Top up" to Billing instead of Confirm', () => {
    render(
      <PriceConfirmDialog open title="Process videos" confirmLabel="Process" confirming={false} onConfirm={() => undefined} onClose={() => undefined}
        notice="This costs $0.12; your balance is $0.05."
        quote={{ summary: 'Process 2 videos (12 min) for $0.12.', balanceUsd: '0.05', sufficientFunds: false }} />
    );
    expect(screen.getByTestId('price-confirm-notice')).toHaveTextContent('This costs $0.12; your balance is $0.05.');
    expect(screen.queryByRole('button', { name: 'Process' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Top up' })).toHaveAttribute('href', '/settings/billing#add-funds');
  });
});

describe('B. summaries', () => {
  it('round the price up to the cent and floor the balance', () => {
    expect(processQuoteSummary({
      quote_id: 'qt_X', videos: 1, billed_minutes: 3, price_usd_micros: 30_001, balance_usd_micros: 4_987_654, sufficient_funds: true,
      not_processable: [{ video_id: 'v9', title: 'Live show', reason: 'live' }],
    })).toEqual({
      summary: 'Process 1 video (3 min) for $0.04.',
      balanceUsd: '4.98',
      sufficientFunds: true,
      notes: ['Live show: live or upcoming: not available yet'],
    });
  });
});

describe('C. WidgetSpending', () => {
  const billing = {
    exempt: false, feeUsd: '0.02', dailyCapUsd: null, effectiveDailyCapUsd: '1', defaultDailyCapUsd: '1', spentTodayUsd: '0.14', paused: null,
  } as const;

  it('saves a cap in dollars and reports the result', async () => {
    const saved = { ...billing, dailyCapUsd: '2.5', effectiveDailyCapUsd: '2.5' };
    const fetchMock = jest.fn((..._a: unknown[]) => Promise.resolve({ ok: true, json: () => Promise.resolve({ status: 'success', data: saved }) } as Response));
    const onChange = jest.fn();
    render(<WidgetSpending widgetId="w1" billing={billing} onChange={onChange} authenticatedFetch={fetchMock} />);

    expect(screen.getByText(/Spent today: \$0\.14 of \$1\.00/)).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('Default (1.00/day)'), { target: { value: '2.50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save cap' }));

    await waitFor(() => expect(onChange).toHaveBeenCalledWith(saved));
    expect(fetchMock).toHaveBeenCalledWith('/api/widgets/w1/billing', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ dailyCapUsd: '2.50' }) }));
  });

  it('a paused widget shows why', () => {
    render(<WidgetPausedBadge billing={{ ...billing, paused: 'daily_cap' }} />);
    expect(screen.getByTestId('widget-paused-badge')).toHaveTextContent('Paused: daily cap reached');
  });
});
