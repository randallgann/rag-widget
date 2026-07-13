import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

import KnowledgePage from '../../../src/views/knowledge';

type MockFn = jest.Mock<any>;

/**
 * The fixture is NON-EMPTY BY CONSTRUCTION.
 *
 * A fixture of { contexts: [], standaloneWidgets: [] } would satisfy any
 * "it rendered" assertion while proving nothing — which is this milestone's
 * signature defect. Every assertion below names a value that only appears if
 * the page actually walked the payload.
 */
const OVERVIEW = {
  status: 'success',
  data: {
    contexts: [
      {
        knowledgeContextId: 'kc-aaaa-1111',
        contextId: 'ai-news',
        displayName: 'AI News',
        channel: { id: 'ch1', name: 'AI News', videoCount: 1077, status: 'active' },
        widgets: [
          { id: 'w1', name: 'AI News Daily Bot', type: 'channel-based', status: 'active' },
          { id: 'w2', name: 'AI News Beta Bot', type: 'channel-based', status: 'inactive' },
        ],
      },
      {
        // The 013/014 backfill could not reach this channel: identity is NULL.
        knowledgeContextId: null,
        contextId: null,
        displayName: 'Claude',
        channel: { id: 'ch2', name: 'Claude', videoCount: 124, status: 'active' },
        widgets: [],
      },
    ],
    standaloneWidgets: [
      { id: 'sw1', name: 'Docs Assistant', slug: 'docs-assistant', contentSourceCount: 3 },
      { id: 'sw2', name: 'Fresh Assistant', slug: 'fresh-assistant', contentSourceCount: 0 },
    ],
    counts: { channels: 2, widgets: 2, standaloneWidgets: 2, videos: 1201 },
  },
};

const EMPTY_OVERVIEW = {
  status: 'success',
  data: {
    contexts: [],
    standaloneWidgets: [],
    counts: { channels: 0, widgets: 0, standaloneWidgets: 0, videos: 0 },
  },
};

const USER = { id: 'u1', name: 'Test User', email: 'test@example.com', role: 'admin' } as any;

/** The copy that must NEVER appear because a request failed. */
const EMPTY_ESTATE_COPY = /you have no channels or widgets yet/i;
/** The copy that must appear whenever the overview could not be loaded. */
const ERROR_COPY = /could not load your knowledge overview/i;

/** A fetch that returns `body` with `ok` for /api/overview. */
function overviewFetch(body: unknown, ok = true, status = 200): MockFn {
  return jest.fn(async (url: string) => {
    if (String(url).includes('/api/overview')) {
      return { ok, status, json: async () => body } as unknown as Response;
    }
    return { ok: true, status: 200, json: async () => ({ data: { user: USER } }) } as unknown as Response;
  }) as unknown as MockFn;
}

describe('KnowledgePage (KC-23)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('renders the ownership tree from a real payload', () => {
    it('renders TWO context cards — one per channel', async () => {
      render(<KnowledgePage authenticatedFetch={overviewFetch(OVERVIEW) as any} user={USER} />);

      await waitFor(() => expect(screen.getAllByTestId('context-card')).toHaveLength(2));
    });

    it('card 1 shows the channel name and its REAL video count (1077)', async () => {
      render(<KnowledgePage authenticatedFetch={overviewFetch(OVERVIEW) as any} user={USER} />);

      expect(await screen.findByText('AI News')).toBeInTheDocument();
      expect(screen.getByText(/1077 videos/)).toBeInTheDocument();
    });

    it('card 2 shows "Claude" and its REAL video count (124) — proving the .map ran past index 0', async () => {
      render(<KnowledgePage authenticatedFetch={overviewFetch(OVERVIEW) as any} user={USER} />);

      expect(await screen.findByText('Claude')).toBeInTheDocument();
      expect(screen.getByText(/124 videos/)).toBeInTheDocument();
    });

    it('card 1 lists BOTH of its widgets, each linking to /widgets/<id>', async () => {
      const { container } = render(
        <KnowledgePage authenticatedFetch={overviewFetch(OVERVIEW) as any} user={USER} />
      );

      expect(await screen.findByText('AI News Daily Bot')).toBeInTheDocument();
      expect(screen.getByText('AI News Beta Bot')).toBeInTheDocument();
      expect(container.querySelector('a[href="/widgets/w1"]')).not.toBeNull();
      expect(container.querySelector('a[href="/widgets/w2"]')).not.toBeNull();
    });

    it('card 2 (no widgets) shows the "no widgets yet" affordance, not a blank space', async () => {
      render(<KnowledgePage authenticatedFetch={overviewFetch(OVERVIEW) as any} user={USER} />);

      expect(await screen.findByText(/no widgets yet/i)).toBeInTheDocument();
    });

    it('the channel title links to /channels/<id>', async () => {
      const { container } = render(
        <KnowledgePage authenticatedFetch={overviewFetch(OVERVIEW) as any} user={USER} />
      );

      await screen.findByText('AI News');
      expect(container.querySelector('a[href="/channels/ch1"]')).not.toBeNull();
      expect(container.querySelector('a[href="/channels/ch2"]')).not.toBeNull();
    });

    it('the create-widget CTA carries the EXACT href /widgets?create=true&channel=ch1', async () => {
      const { container } = render(
        <KnowledgePage authenticatedFetch={overviewFetch(OVERVIEW) as any} user={USER} />
      );

      await screen.findByText('AI News');
      expect(
        container.querySelector('a[href="/widgets?create=true&channel=ch1"]')
      ).not.toBeNull();
      expect(
        container.querySelector('a[href="/widgets?create=true&channel=ch2"]')
      ).not.toBeNull();
    });

    it('renders the counts strip from the payload (2 channels, 1201 videos)', async () => {
      render(<KnowledgePage authenticatedFetch={overviewFetch(OVERVIEW) as any} user={USER} />);

      expect(await screen.findByTestId('counts-strip')).toHaveTextContent('2');
      expect(screen.getByTestId('counts-strip')).toHaveTextContent('1201');
    });
  });

  describe('standalone widgets', () => {
    it('renders BOTH standalone widgets with their REAL contentSourceCount — including 0', async () => {
      const { container } = render(
        <KnowledgePage authenticatedFetch={overviewFetch(OVERVIEW) as any} user={USER} />
      );

      expect(await screen.findByText('Docs Assistant')).toBeInTheDocument();
      expect(screen.getByText('Fresh Assistant')).toBeInTheDocument();

      // 3 sources renders as 3 ...
      expect(screen.getByText(/3 sources/)).toBeInTheDocument();
      // ... and 0 sources renders as 0, NOT as an em-dash, NOT omitted.
      // `contentSourceCount || '—'` would break exactly here.
      expect(screen.getByText(/0 sources/)).toBeInTheDocument();

      expect(container.querySelector('a[href="/widgets/sw1"]')).not.toBeNull();
      expect(container.querySelector('a[href="/widgets/sw2"]')).not.toBeNull();
      expect(screen.getByText(/docs-assistant/)).toBeInTheDocument();
    });
  });

  describe('null identity is shown, never invented', () => {
    it('a context with contextId === null renders "identity not yet materialized" and NO computed id', async () => {
      render(<KnowledgePage authenticatedFetch={overviewFetch(OVERVIEW) as any} user={USER} />);

      expect(await screen.findByText(/identity not yet materialized/i)).toBeInTheDocument();

      // The real identity of card 1 is shown ...
      expect(screen.getByText(/ai-news/)).toBeInTheDocument();
      // ... but nothing resembling a DERIVED identity for card 2 appears as text.
      expect(screen.queryByText(/ch2/)).not.toBeInTheDocument();
      expect(screen.queryByText(/cc-/)).not.toBeInTheDocument();
    });
  });

  describe('a failed fetch is NEVER rendered as an empty estate (T-25-17)', () => {
    it('mode 1 — response.ok === false → error state, and NOT the empty-estate copy', async () => {
      render(
        <KnowledgePage
          authenticatedFetch={overviewFetch({ status: 'error' }, false, 500) as any}
          user={USER}
        />
      );

      expect(await screen.findByText(ERROR_COPY)).toBeInTheDocument();
      expect(screen.queryByText(EMPTY_ESTATE_COPY)).not.toBeInTheDocument();
    });

    it('mode 2 — the fetch THROWS → error state, and NOT the empty-estate copy', async () => {
      const throwingFetch = jest.fn(async (url: string) => {
        if (String(url).includes('/api/overview')) {
          throw new Error('network is down');
        }
        return { ok: true, status: 200, json: async () => ({ data: { user: USER } }) } as unknown as Response;
      }) as unknown as MockFn;

      render(<KnowledgePage authenticatedFetch={throwingFetch as any} user={USER} />);

      expect(await screen.findByText(ERROR_COPY)).toBeInTheDocument();
      expect(screen.queryByText(EMPTY_ESTATE_COPY)).not.toBeInTheDocument();
    });

    it('mode 3 — a 200 whose body has NO contexts array → error state, and NOT the empty-estate copy', async () => {
      render(
        <KnowledgePage
          authenticatedFetch={overviewFetch({ status: 'success', data: { counts: {} } }) as any}
          user={USER}
        />
      );

      expect(await screen.findByText(ERROR_COPY)).toBeInTheDocument();
      expect(screen.queryByText(EMPTY_ESTATE_COPY)).not.toBeInTheDocument();
    });

    it('mode 3b — a 200 with contexts but NO standaloneWidgets array → error state', async () => {
      render(
        <KnowledgePage
          authenticatedFetch={overviewFetch({ status: 'success', data: { contexts: [] } }) as any}
          user={USER}
        />
      );

      expect(await screen.findByText(ERROR_COPY)).toBeInTheDocument();
      expect(screen.queryByText(EMPTY_ESTATE_COPY)).not.toBeInTheDocument();
    });
  });

  describe('a genuinely empty estate IS distinguishable from a failure', () => {
    it('ok:true with empty arrays → the empty-estate copy, and NOT the error state', async () => {
      render(
        <KnowledgePage authenticatedFetch={overviewFetch(EMPTY_OVERVIEW) as any} user={USER} />
      );

      expect(await screen.findByText(EMPTY_ESTATE_COPY)).toBeInTheDocument();
      expect(screen.queryByText(ERROR_COPY)).not.toBeInTheDocument();
    });
  });

  describe('the CLAUDE.md lazy-loaded-page auth pattern', () => {
    it('with no `user` prop, the page self-fetches /api/auth/profile', async () => {
      const fetchMock = overviewFetch(OVERVIEW);

      render(<KnowledgePage authenticatedFetch={fetchMock as any} user={null} />);

      await waitFor(() =>
        expect(
          (fetchMock as any).mock.calls.some((c: any[]) => String(c[0]).includes('/api/auth/profile'))
        ).toBe(true)
      );
      // and once the profile lands, the estate renders
      expect(await screen.findByText('AI News')).toBeInTheDocument();
    });

    it('with no `user` prop and a failing profile fetch, the CLAUDE.md fallback renders', async () => {
      const fetchMock = jest.fn(async (url: string) => {
        if (String(url).includes('/api/auth/profile')) {
          return { ok: false, status: 401, json: async () => ({}) } as unknown as Response;
        }
        return { ok: true, status: 200, json: async () => OVERVIEW } as unknown as Response;
      }) as unknown as MockFn;

      render(<KnowledgePage authenticatedFetch={fetchMock as any} user={null} />);

      expect(await screen.findByText(/failed to load user data/i)).toBeInTheDocument();
    });
  });
});
