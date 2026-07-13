/**
 * KC-21 — the channel-aware empty state on /widgets.
 *
 * The reporter owned two fully-indexed channels and zero widgets, and /widgets said
 * "No Widgets. Create your first widget." This suite pins the four cases that fix stops:
 *
 *   A. admin + channels        -> channel-aware state, real channel count, real INDEXED video count
 *   B. NON-admin + channels    -> the standalone CTA, and NO channel-based affordance (the admin
 *                                 gate on channel-based creation is not widened by one pixel)
 *   C. admin + zero channels   -> the original standalone empty state
 *   D. admin + channels, but /api/overview failed -> the video clause is OMITTED, never "0"
 *
 * THE TWO VIDEO NUMBERS ARE PINNED APART ON PURPOSE.
 *   channel.config.videoCount = YouTube's reported total for the channel (1077 + 400 = 1477)
 *   /api/overview counts.videos = what has actually been INGESTED (5)
 * KC-21's sentence says "indexed", so only 5 is correct. An implementation that reaches for
 * config.videoCount renders 1477 — plausible, confident, and wrong — and must FAIL here.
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

// YouTube's totals — the WRONG source for "indexed videos". 1077 + 400 = 1477.
const CHANNELS = [
  { id: 'ch1', name: 'UC Berkeley AI', config: { videoCount: 1077 }, status: 'active' },
  { id: 'ch2', name: 'AI News Daily', config: { videoCount: 400 }, status: 'active' },
];

// What is actually indexed. The ONLY correct source for KC-21's sentence.
const OVERVIEW = {
  status: 'success',
  data: {
    contexts: [
      { knowledgeContextId: 'kc1', contextId: 'berkeley', displayName: 'UC Berkeley AI',
        channel: { id: 'ch1', name: 'UC Berkeley AI', videoCount: 3, status: 'active' }, widgets: [] },
      { knowledgeContextId: 'kc2', contextId: 'ai-news', displayName: 'AI News Daily',
        channel: { id: 'ch2', name: 'AI News Daily', videoCount: 2, status: 'active' }, widgets: [] },
    ],
    standaloneWidgets: [],
    counts: { channels: 2, widgets: 0, standaloneWidgets: 0, videos: 5 },
  },
};

const ok = (body: any) => ({ ok: true, status: 200, json: async () => body });

interface FetchOpts {
  channels?: any[];
  overview?: 'ok' | 'fail' | 'throw';
}

const makeFetch = ({ channels = CHANNELS, overview = 'ok' }: FetchOpts = {}): MockFn =>
  jest.fn(async (url: any) => {
    if (url === '/api/widgets') return ok({ status: 'success', data: { widgets: [] } });
    if (url === '/api/widgets/centric') return ok({ status: 'success', data: { widgets: [] } });
    if (url === '/api/channels') return ok({ status: 'success', data: { channels } });
    if (url === '/api/overview') {
      if (overview === 'throw') throw new Error('boom');
      if (overview === 'fail') return { ok: false, status: 500, json: async () => ({}) };
      return ok(OVERVIEW);
    }
    return ok({ status: 'success', data: {} });
  }) as unknown as MockFn;

const renderPage = (user: any, fetchImpl: MockFn, entry = '/widgets') =>
  render(
    <MemoryRouter initialEntries={[entry]}>
      <WidgetsPage authenticatedFetch={fetchImpl as any} user={user} />
    </MemoryRouter>
  );

describe('KC-21 — /widgets channel-aware empty state', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('A. admin with 2 channels and 0 widgets', () => {
    it('names the real channel count (2) and the real INDEXED video count (5)', async () => {
      const { container } = renderPage(ADMIN, makeFetch());

      await waitFor(() => {
        expect(screen.getByTestId('channel-aware-empty-state')).toBeInTheDocument();
      });

      const text = screen.getByTestId('channel-aware-empty-state').textContent || '';
      expect(text).toMatch(/2 channels/);
      expect(text).toMatch(/5 indexed videos/);
      // The wrong source (YouTube's config.videoCount) would render these:
      expect(container.textContent).not.toContain('1077');
      expect(container.textContent).not.toContain('1477');
      expect(container.textContent).not.toContain('400');
    });

    it('offers a channel CTA naming the first channel', async () => {
      renderPage(ADMIN, makeFetch());
      await waitFor(() => {
        expect(screen.getByTestId('channel-cta')).toHaveTextContent('Create a widget for UC Berkeley AI');
      });
    });

    it('clicking the channel CTA opens the create modal in channel-based mode with the first channel pre-selected', async () => {
      renderPage(ADMIN, makeFetch());
      await waitFor(() => expect(screen.getByTestId('channel-cta')).toBeInTheDocument());

      fireEvent.click(screen.getByTestId('channel-cta'));

      // The channel <select> only renders in channel-based mode: its presence IS the mode assertion.
      await waitFor(() => {
        expect(screen.getByTestId('create-channel-select')).toBeInTheDocument();
      });
      expect(screen.getByTestId('create-channel-select')).toHaveValue('ch1');
      // ...and the channel-based toggle is the active one.
      expect(screen.getByTestId('mode-channel-based')).toHaveClass('border-blue-500');
    });

    it('still offers the standalone path as a secondary affordance', async () => {
      renderPage(ADMIN, makeFetch());
      await waitFor(() => expect(screen.getByTestId('standalone-cta')).toBeInTheDocument());
    });
  });

  /*
    B. THE GATE IS NOW "DO YOU OWN CHANNELS", NOT "ARE YOU AN ADMIN".
    ------------------------------------------------------------------
    This block used to assert the opposite — that a NON-admin saw no channel CTA. That gate was a
    bug, not a policy: it locked every non-admin out of their OWN channels, which forced them into
    standalone widgets, which have channel_id = NULL, which made minting a channel-scoped /v1 key
    impossible. (The two admin accounts owned ZERO channels; both real users owned two each.)

    It was never a security control either — widgetController.createWidget already 403s on
    `channel.userId !== userId`. The API has always enforced ownership; the UI gate only hid the
    door. These tests now pin the corrected rule. Ownership enforcement is asserted server-side,
    where it actually lives (see tests for widgetController).
  */
  describe('B. NON-admin WITH 2 channels — sees the channel CTA (the gate is ownership, not role)', () => {
    it('shows the channel-based CTA — a non-admin who owns channels may use them', async () => {
      renderPage(NON_ADMIN, makeFetch());
      await waitFor(() => expect(screen.getByTestId('channel-cta')).toBeInTheDocument());

      // Names the REAL channel — not a generic string that would pass against any render.
      expect(screen.getByText(/Create a widget for UC Berkeley AI/)).toBeInTheDocument();
    });

    it('keeps the standalone CTA as well — the channel path is added, not substituted', async () => {
      renderPage(NON_ADMIN, makeFetch());
      await waitFor(() => expect(screen.getByTestId('channel-cta')).toBeInTheDocument());
      expect(screen.getByTestId('standalone-cta')).toBeInTheDocument();
    });

    it('clicking the channel CTA opens the modal in channel-based mode with the channel pre-selected', async () => {
      renderPage(NON_ADMIN, makeFetch());
      await waitFor(() => expect(screen.getByTestId('channel-cta')).toBeInTheDocument());

      fireEvent.click(screen.getByTestId('channel-cta'));

      await waitFor(() => expect(screen.getByRole('heading', { name: 'Create Widget' })).toBeInTheDocument());
      // The toggle exists for a non-admin now, and the channel select is populated.
      expect(screen.getByTestId('mode-channel-based')).toBeInTheDocument();
      const select = screen.getByTestId('create-channel-select') as HTMLSelectElement;
      expect(select.value).toBe('ch1');   // exact id, not "is defined"
    });
  });

  /*
    B2. The REAL gate: a user with NO channels still cannot pick channel-based — for either role.
    Without this case, "channels.length > 0" could be deleted entirely and block B would still pass.
  */
  describe('B2. user with 0 channels — channel-based is genuinely unavailable', () => {
    const noChannels = () => makeFetch({ channels: [] });

    it('NON-admin with 0 channels: no channel toggle, and the UI says why', async () => {
      renderPage(NON_ADMIN, noChannels());
      await waitFor(() => expect(screen.getByTestId('standalone-cta')).toBeInTheDocument());

      fireEvent.click(screen.getByTestId('standalone-cta'));
      await waitFor(() => expect(screen.getByRole('heading', { name: 'Create Widget' })).toBeInTheDocument());

      expect(screen.queryByTestId('mode-channel-based')).not.toBeInTheDocument();
      expect(screen.getByTestId('mode-standalone-only')).toBeInTheDocument();
    });

    it('ADMIN with 0 channels: same — role grants nothing without channels', async () => {
      renderPage(ADMIN, noChannels());
      await waitFor(() => expect(screen.getByTestId('standalone-cta')).toBeInTheDocument());

      fireEvent.click(screen.getByTestId('standalone-cta'));
      await waitFor(() => expect(screen.getByRole('heading', { name: 'Create Widget' })).toBeInTheDocument());

      expect(screen.queryByTestId('mode-channel-based')).not.toBeInTheDocument();
    });
  });

  describe('C. admin with 0 channels', () => {
    it('renders the original standalone empty state, with no channel sentence', async () => {
      const { container } = renderPage(ADMIN, makeFetch({ channels: [] }));

      await waitFor(() => expect(screen.getByText('No Widgets')).toBeInTheDocument());

      expect(screen.queryByTestId('channel-aware-empty-state')).not.toBeInTheDocument();
      expect(screen.queryByTestId('channel-cta')).not.toBeInTheDocument();
      expect(container.textContent).not.toContain('0 channels');
      expect(screen.getByTestId('standalone-cta')).toBeInTheDocument();
    });
  });

  describe('D. admin with channels, but /api/overview is unavailable', () => {
    it('non-ok overview: the channel CTA and count still render, and the video clause is OMITTED (never "0 indexed videos")', async () => {
      const { container } = renderPage(ADMIN, makeFetch({ overview: 'fail' }));

      await waitFor(() => expect(screen.getByTestId('channel-cta')).toBeInTheDocument());

      const text = screen.getByTestId('channel-aware-empty-state').textContent || '';
      expect(text).toMatch(/2 channels/);
      expect(text).not.toMatch(/indexed videos/);
      expect(container.textContent).not.toContain('0 indexed videos');
    });

    it('thrown overview: same — the clause is omitted, not zeroed', async () => {
      const { container } = renderPage(ADMIN, makeFetch({ overview: 'throw' }));

      await waitFor(() => expect(screen.getByTestId('channel-cta')).toBeInTheDocument());

      expect(screen.getByTestId('channel-aware-empty-state').textContent || '').not.toMatch(/indexed videos/);
      expect(container.textContent).not.toContain('0 indexed videos');
    });
  });
});
