/**
 * KC-22 (second half) — /widgets reads ?channel=<id> as a filter, and ?create=true&channel=<id>
 * pre-selects channel-based creation for any user who OWNS that channel (role is irrelevant).
 *
 * The fixture is THREE widgets across TWO channels plus a standalone. A single-channel fixture
 * would pass identically with and without a filter — so every filter assertion asserts the
 * ABSENCE of the excluded rows, not merely the presence of the included one.
 *
 * URL contract published here (Plan 03's /knowledge cards link into it):
 *   /widgets?channel=<id>              -> list filtered to that channel
 *   /widgets?create=true               -> modal opens (existing behavior)
 *   /widgets?create=true&channel=<id>  -> channel is one of YOURS: modal in channel-based mode,
 *                                         channel pre-selected (admin or not)
 *                                      -> channel is NOT yours: ignored, modal stays widget-centric
 *                                         (GET /api/channels is user-scoped, so a foreign id is
 *                                          simply absent; createWidget also 403s server-side)
 *   When both are present, `create` WINS and the list is NOT also filtered.
 */
import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '@testing-library/jest-dom';

jest.mock('@heroicons/react/16/solid', () => ({
  __esModule: true,
  ClipboardDocumentIcon: () => <span />,
  TrashIcon: () => <span />,
  PlusIcon: () => <span />,
  XMarkIcon: () => <span />,
  CheckIcon: () => <span />,
  ExclamationTriangleIcon: () => <span />,
  CodeBracketIcon: () => <span />,
  PaintBrushIcon: () => <span />,
  ChatBubbleLeftRightIcon: () => <span />,
  GlobeAltIcon: () => <span />,
}));

import WidgetsPage from '../../../src/views/widgets/index';

type MockFn = jest.Mock<any>;

const ADMIN = { id: 'u1', email: 'a@example.com', name: 'Admin', role: 'admin' } as any;
const NON_ADMIN = { id: 'u2', email: 'b@example.com', name: 'User', role: 'user' } as any;

const CHANNELS = [
  { id: 'ch1', name: 'UC Berkeley AI', config: { videoCount: 1077 }, status: 'active' },
  { id: 'ch2', name: 'AI News Daily', config: { videoCount: 400 }, status: 'active' },
];

const base = { config: {}, branding: {}, showPoweredBy: true, status: 'active', createdAt: '2026-01-01T00:00:00Z' };

// Channel-bound widgets carry channelId; standalone widgets have channelId: null.
const LEGACY_WIDGETS = [
  { ...base, id: 'w1', name: 'Berkeley Widget', channelId: 'ch1', channel: { id: 'ch1', name: 'UC Berkeley AI' } },
  { ...base, id: 'w2', name: 'News Widget', channelId: 'ch2', channel: { id: 'ch2', name: 'AI News Daily' } },
];
const CENTRIC_WIDGETS = [
  { ...base, id: 'w3', name: 'Solo Docs Widget', channelId: null },
];

const OVERVIEW = {
  status: 'success',
  data: {
    contexts: [
      { knowledgeContextId: 'kc1', contextId: 'berkeley', displayName: 'UC Berkeley AI',
        channel: { id: 'ch1', name: 'UC Berkeley AI', videoCount: 3, status: 'active' }, widgets: [LEGACY_WIDGETS[0]] },
      { knowledgeContextId: 'kc2', contextId: 'ai-news', displayName: 'AI News Daily',
        channel: { id: 'ch2', name: 'AI News Daily', videoCount: 2, status: 'active' }, widgets: [LEGACY_WIDGETS[1]] },
    ],
    standaloneWidgets: [{ id: 'w3', name: 'Solo Docs Widget', slug: null, contentSourceCount: 1 }],
    counts: { channels: 2, widgets: 3, standaloneWidgets: 1, videos: 5 },
  },
};

const ok = (body: any) => ({ ok: true, status: 200, json: async () => body });

const makeFetch = (): MockFn =>
  jest.fn(async (url: any) => {
    if (url === '/api/widgets') return ok({ status: 'success', data: { widgets: LEGACY_WIDGETS } });
    if (url === '/api/widgets/centric') return ok({ status: 'success', data: { widgets: CENTRIC_WIDGETS } });
    if (url === '/api/channels') return ok({ status: 'success', data: { channels: CHANNELS } });
    if (url === '/api/overview') return ok(OVERVIEW);
    return ok({ status: 'success', data: {} });
  }) as unknown as MockFn;

const renderPage = (entry: string, user: any = ADMIN) =>
  render(
    <MemoryRouter initialEntries={[entry]}>
      <WidgetsPage authenticatedFetch={makeFetch() as any} user={user} />
    </MemoryRouter>
  );

describe('KC-22 — /widgets ?channel= filter', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('no param: all three widgets render', async () => {
    renderPage('/widgets');

    await waitFor(() => expect(screen.getByText('Berkeley Widget')).toBeInTheDocument());
    expect(screen.getByText('News Widget')).toBeInTheDocument();
    expect(screen.getByText('Solo Docs Widget')).toBeInTheDocument();
    expect(screen.queryByTestId('channel-filter-banner')).not.toBeInTheDocument();
  });

  it('?channel=ch1: ONLY that channel\'s widget renders — the other two are ABSENT', async () => {
    renderPage('/widgets?channel=ch1');

    await waitFor(() => expect(screen.getByText('Berkeley Widget')).toBeInTheDocument());
    expect(screen.queryByText('News Widget')).not.toBeInTheDocument();
    expect(screen.queryByText('Solo Docs Widget')).not.toBeInTheDocument();
  });

  it('?channel=ch2: ONLY the ch2 widget renders (the filter follows the param, not a fixed row)', async () => {
    renderPage('/widgets?channel=ch2');

    await waitFor(() => expect(screen.getByText('News Widget')).toBeInTheDocument());
    expect(screen.queryByText('Berkeley Widget')).not.toBeInTheDocument();
    expect(screen.queryByText('Solo Docs Widget')).not.toBeInTheDocument();
  });

  it('?channel=ch1: shows a filter affordance naming the channel, and clearing it restores all three rows', async () => {
    renderPage('/widgets?channel=ch1');

    await waitFor(() => expect(screen.getByTestId('channel-filter-banner')).toBeInTheDocument());
    expect(screen.getByTestId('channel-filter-banner')).toHaveTextContent('Filtered by channel: UC Berkeley AI');

    fireEvent.click(screen.getByTestId('clear-channel-filter'));

    await waitFor(() => expect(screen.getByText('News Widget')).toBeInTheDocument());
    expect(screen.getByText('Berkeley Widget')).toBeInTheDocument();
    expect(screen.getByText('Solo Docs Widget')).toBeInTheDocument();
    expect(screen.queryByTestId('channel-filter-banner')).not.toBeInTheDocument();
  });

  it('?channel=<unknown>: an explicit empty-for-this-filter notice and ZERO rows — NEVER the full list', async () => {
    renderPage('/widgets?channel=ch-nonexistent');

    await waitFor(() => expect(screen.getByTestId('filter-empty-notice')).toBeInTheDocument());

    expect(screen.queryByText('Berkeley Widget')).not.toBeInTheDocument();
    expect(screen.queryByText('News Widget')).not.toBeInTheDocument();
    expect(screen.queryByText('Solo Docs Widget')).not.toBeInTheDocument();
    // ...and it is NOT the KC-21 empty state: the two must be distinguishable.
    expect(screen.queryByTestId('channel-aware-empty-state')).not.toBeInTheDocument();
    expect(screen.queryByTestId('standalone-empty-state')).not.toBeInTheDocument();
  });
});

describe("KC-22 — /widgets?create=true&channel= pre-select (gated on OWNERSHIP, not role)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('admin: modal opens in channel-based mode with ch2 pre-selected, and the list is NOT filtered', async () => {
    renderPage('/widgets?create=true&channel=ch2', ADMIN);

    await waitFor(() => expect(screen.getByTestId('create-channel-select')).toBeInTheDocument());
    expect(screen.getByTestId('create-channel-select')).toHaveValue('ch2');
    expect(screen.getByTestId('mode-channel-based')).toHaveClass('border-blue-500');

    // create WINS: the list behind the modal is not also filtered.
    expect(screen.getByText('Berkeley Widget')).toBeInTheDocument();
    expect(screen.getByText('News Widget')).toBeInTheDocument();
    expect(screen.getByText('Solo Docs Widget')).toBeInTheDocument();
    expect(screen.queryByTestId('channel-filter-banner')).not.toBeInTheDocument();
  });

  /*
    The deep link is now keyed on the channel being ONE OF YOUR OWN, not on role. `channels` comes
    from GET /api/channels, which is user-scoped — so a channel you don't own simply isn't in the
    list and cannot be pre-selected. (And widgetController.createWidget 403s regardless.)
  */
  it('NON-admin: ch2 is one of THEIR channels — modal opens channel-based with ch2 pre-selected', async () => {
    renderPage('/widgets?create=true&channel=ch2', NON_ADMIN);

    await waitFor(() => expect(screen.getByTestId('create-channel-select')).toBeInTheDocument());
    expect(screen.getByTestId('create-channel-select')).toHaveValue('ch2');
    expect(screen.getByTestId('mode-channel-based')).toHaveClass('border-blue-500');
  });

  it('a channel the user does NOT own is ignored — modal falls back to widget-centric, nothing pre-selected', async () => {
    // 'ch-not-mine' is absent from GET /api/channels (which only returns the caller's own).
    renderPage('/widgets?create=true&channel=ch-not-mine', NON_ADMIN);

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Create Widget' })).toBeInTheDocument());

    // The toggle still exists (the user owns OTHER channels) but channel-based was NOT auto-selected,
    // and no foreign id leaked into the form.
    const select = screen.queryByTestId('create-channel-select') as HTMLSelectElement | null;
    expect(select?.value ?? '').not.toBe('ch-not-mine');
    expect(screen.getByTestId('mode-channel-based')).not.toHaveClass('border-blue-500');
  });

  it('?create=true alone still opens the modal (existing behavior, unchanged)', async () => {
    renderPage('/widgets?create=true', ADMIN);

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Create Widget' })).toBeInTheDocument());
    expect(screen.queryByTestId('create-channel-select')).not.toBeInTheDocument();
  });
});
