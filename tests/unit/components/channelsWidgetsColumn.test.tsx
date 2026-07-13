/**
 * KC-22 — the Widgets column on /channels, which cannot lie about zero.
 *
 * "We could not fetch it" and "there are none" are DIFFERENT ANSWERS. This milestone's signature
 * defect is a failed fetch rendering as a confident `0` (an empty Qdrant collection list that was
 * empty because the *fetch* failed, read as a clean PASS). So: `null` -> `—`, and four distinct
 * failure modes each assert that NO cell in the column renders `0`.
 *
 * The malformed-200 case asserts `logger.warn`. That assertion is LOAD-BEARING, not decoration:
 * the helper's `n === undefined` branch already renders `—` for an empty map (it must, for the
 * channel-absent-from-payload case), so the RENDERED OUTPUT alone cannot distinguish "the guard
 * caught a malformed payload" from "the map was empty". The warn is the guard's only distinct
 * observable effect — without it, no mutation of the guard could ever fire.
 */
import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '@testing-library/jest-dom';

const mockLogger = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
};

jest.mock('../../../src/utils/logger', () => ({
  __esModule: true,
  createLogger: () => mockLogger,
  setVerboseLogging: jest.fn(),
}));

jest.mock('@heroicons/react/16/solid', () => ({
  __esModule: true,
  PlusIcon: () => <span />,
  VideoCameraIcon: () => <span />,
  DocumentTextIcon: () => <span />,
  TrashIcon: () => <span />,
  ArrowPathIcon: () => <span />,
}));

jest.mock('@/views/channelOnboarding', () => ({
  __esModule: true,
  ChannelOnboardingModal: () => <div data-testid="onboarding-modal" />,
}));

import ChannelsPage from '../../../src/views/channels/index';

type MockFn = jest.Mock<any>;

const USER = { id: 'u1', email: 'a@example.com', name: 'Admin', role: 'admin' } as any;

// CH3 is deliberately ABSENT from the overview payload — "we have no row for this channel"
// is an unknown, not a zero.
const CHANNELS = [
  { id: 'ch1', name: 'UC Berkeley AI', description: 'a', userId: 'u1', config: {}, status: 'active', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
  { id: 'ch2', name: 'AI News Daily', description: 'b', userId: 'u1', config: {}, status: 'active', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
  { id: 'ch3', name: 'Ghost Channel', description: 'c', userId: 'u1', config: {}, status: 'active', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
];

const OVERVIEW = {
  status: 'success',
  data: {
    contexts: [
      { knowledgeContextId: 'kc1', contextId: 'berkeley', displayName: 'UC Berkeley AI',
        channel: { id: 'ch1', name: 'UC Berkeley AI', videoCount: 3, status: 'active' },
        widgets: [
          { id: 'w1', name: 'W1', type: 'channel-based', status: 'active' },
          { id: 'w2', name: 'W2', type: 'channel-based', status: 'active' },
        ] },
      { knowledgeContextId: 'kc2', contextId: 'ai-news', displayName: 'AI News Daily',
        channel: { id: 'ch2', name: 'AI News Daily', videoCount: 2, status: 'active' },
        widgets: [] },   // a REAL zero
    ],
    standaloneWidgets: [],
    counts: { channels: 3, widgets: 2, standaloneWidgets: 0, videos: 5 },
  },
};

const ok = (body: any) => ({ ok: true, status: 200, json: async () => body });

type OverviewMode = 'ok' | 'notOk' | 'throw' | 'malformed';

const makeFetch = (overview: OverviewMode): MockFn =>
  jest.fn(async (url: any) => {
    if (url === '/api/channels') return ok({ status: 'success', data: { channels: CHANNELS } });
    if (url === '/api/overview') {
      if (overview === 'throw') throw new Error('boom');
      if (overview === 'notOk') return { ok: false, status: 500, json: async () => ({}) };
      // A 200 whose body has no `contexts` — exactly how this milestone's defects disguise themselves.
      if (overview === 'malformed') return ok({ status: 'success', data: {} });
      return ok(OVERVIEW);
    }
    return ok({ status: 'success', data: {} });
  }) as unknown as MockFn;

const renderPage = (fetchImpl: MockFn) =>
  render(
    <MemoryRouter initialEntries={['/channels']}>
      <ChannelsPage authenticatedFetch={fetchImpl as any} user={USER} />
    </MemoryRouter>
  );

const cell = (id: string) => screen.getByTestId(`widget-count-${id}`);

describe('KC-22 — the Widgets column on /channels', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('the happy path', () => {
    it('renders a Widgets header', async () => {
      renderPage(makeFetch('ok'));
      await waitFor(() => expect(screen.getByText('Widgets')).toBeInTheDocument());
    });

    it('renders CH1 = 2 as a link to /widgets?channel=ch1', async () => {
      renderPage(makeFetch('ok'));
      await waitFor(() => expect(cell('ch1')).toHaveTextContent('2'));

      const link = cell('ch1').querySelector('a');
      expect(link).not.toBeNull();
      expect(link).toHaveAttribute('href', '/widgets?channel=ch1');
      expect(link).toHaveTextContent('2');
    });

    it('renders CH2 = 0 as a real zero (not an em dash) — a zero IS an answer', async () => {
      renderPage(makeFetch('ok'));
      await waitFor(() => expect(cell('ch2')).toHaveTextContent('0'));
      expect(cell('ch2').textContent).toBe('0');
      expect(cell('ch2').textContent).not.toContain('—');
    });

    it('renders CH3 — a channel absent from the overview payload — as "—", never "0"', async () => {
      renderPage(makeFetch('ok'));
      await waitFor(() => expect(cell('ch3')).toHaveTextContent('—'));
      expect(cell('ch3').textContent).not.toContain('0');
    });
  });

  describe.each([
    ['non-ok (500)', 'notOk' as OverviewMode],
    ['thrown', 'throw' as OverviewMode],
    ['malformed 200 (no contexts key)', 'malformed' as OverviewMode],
  ])('failure mode: %s', (_label, mode) => {
    it('renders "—" in EVERY Widgets cell and NEVER "0"', async () => {
      renderPage(makeFetch(mode));

      await waitFor(() => expect(cell('ch1')).toBeInTheDocument());

      for (const id of ['ch1', 'ch2', 'ch3']) {
        expect(cell(id).textContent).toBe('—');
        expect(cell(id).textContent).not.toContain('0');
        expect(cell(id).querySelector('a')).toBeNull();
      }
    });

    it('still renders the channels list (a failed count fetch must not blank the page)', async () => {
      renderPage(makeFetch(mode));

      await waitFor(() => expect(screen.getByText('UC Berkeley AI')).toBeInTheDocument());
      expect(screen.getByText('AI News Daily')).toBeInTheDocument();
      expect(screen.getByText('Ghost Channel')).toBeInTheDocument();
    });
  });

  describe('the malformed-200 guard', () => {
    it('WARNS — the guard\'s only observable effect distinct from the "n === undefined" branch', async () => {
      renderPage(makeFetch('malformed'));

      await waitFor(() => expect(cell('ch1')).toHaveTextContent('—'));

      expect(mockLogger.warn).toHaveBeenCalled();
      const warned = mockLogger.warn.mock.calls.map((c: any[]) => String(c[0])).join(' | ');
      expect(warned).toMatch(/contexts/i);
    });

    it('does NOT warn on the happy path (the warn assertion above is not vacuous)', async () => {
      renderPage(makeFetch('ok'));

      await waitFor(() => expect(cell('ch1')).toHaveTextContent('2'));
      expect(mockLogger.warn).not.toHaveBeenCalled();
    });
  });
});
