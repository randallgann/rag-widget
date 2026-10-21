/**
 * Issue #33 R4: the channels list's video-count chip for stored 'pending' videos reads
 * "Not processed: N" (the #30 badge label), never "Pending:", and only when N > 0.
 */
import { describe, it, expect, jest } from '@jest/globals';
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '@testing-library/jest-dom';

jest.mock('../../../src/utils/logger', () => ({
  __esModule: true,
  createLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
  setVerboseLogging: jest.fn(),
}));

jest.mock('@heroicons/react/16/solid', () => ({
  __esModule: true,
  PlusIcon: () => <span />,
  VideoCameraIcon: () => <span />,
  Cog6ToothIcon: () => <span />,
  TrashIcon: () => <span />,
  ArrowPathIcon: () => <span />,
}));

jest.mock('@/views/channelOnboarding', () => ({
  __esModule: true,
  ChannelOnboardingModal: () => <div data-testid="onboarding-modal" />,
}));

import ChannelsPage from '../../../src/views/channels/index';

type PageProps = React.ComponentProps<typeof ChannelsPage>;
const USER = { id: 'u1', email: 'a@example.com', name: 'Admin', role: 'admin' } as unknown as PageProps['user'];
const base = { userId: 'u1', config: {}, status: 'active', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };
const CHANNELS = [
  { ...base, id: 'ch1', name: 'With pending', description: 'a', videoStats: { total: 30, processed: 10, processing: 2, pending: 18, failed: 0 } },
  { ...base, id: 'ch2', name: 'All done', description: 'b', videoStats: { total: 5, processed: 5, processing: 0, pending: 0, failed: 0 } },
];

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const fetchImpl = jest.fn(async (url: string) => {
  if (url === '/api/channels') return ok({ status: 'success', data: { channels: CHANNELS } });
  return ok({ status: 'success', data: { contexts: [] } });
});

describe('channels list pending chip (Issue #33 R4)', () => {
  it('reads "Not processed: N" and never "Pending:"', async () => {
    render(
      <MemoryRouter initialEntries={['/channels']}>
        <ChannelsPage authenticatedFetch={fetchImpl as unknown as PageProps['authenticatedFetch']} user={USER} />
      </MemoryRouter>
    );

    await waitFor(() => expect(screen.getByText('Not processed: 18')).toBeInTheDocument());
    expect(screen.queryByText(/Pending:/)).toBeNull();
    // Shown only when N > 0: the second channel has no pending videos, so exactly one chip.
    expect(screen.getAllByText(/^Not processed:/)).toHaveLength(1);
  });
});
