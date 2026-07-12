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

  describe('B. NON-admin with the same 2 channels — THE PERMISSION GATE', () => {
    it('shows NO channel-based CTA', async () => {
      renderPage(NON_ADMIN, makeFetch());
      await waitFor(() => expect(screen.getByTestId('standalone-cta')).toBeInTheDocument());

      expect(screen.queryByTestId('channel-cta')).not.toBeInTheDocument();
      expect(screen.queryByText(/Create a widget for UC Berkeley AI/)).not.toBeInTheDocument();
    });

    it('non-admin sees no channel-based CTA but DOES keep the standalone CTA', async () => {
      renderPage(NON_ADMIN, makeFetch());
      await waitFor(() => expect(screen.getByTestId('standalone-cta')).toBeInTheDocument());
      expect(screen.queryByTestId('channel-cta')).not.toBeInTheDocument();
    });

    it('clicking the standalone CTA opens the modal in widget-centric mode (no channel select)', async () => {
      renderPage(NON_ADMIN, makeFetch());
      await waitFor(() => expect(screen.getByTestId('standalone-cta')).toBeInTheDocument());

      fireEvent.click(screen.getByTestId('standalone-cta'));

      await waitFor(() => expect(screen.getByRole('heading', { name: 'Create Widget' })).toBeInTheDocument());
      expect(screen.queryByTestId('create-channel-select')).not.toBeInTheDocument();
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
