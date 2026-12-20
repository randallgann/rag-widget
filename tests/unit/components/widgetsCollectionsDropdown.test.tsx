/**
 * OPENRIG_COLLECTION R5: the widget-create dropdown lists the caller's API collections (GET /api/collections)
 * under a "Collections" group, after the channels. Choosing one submits it as channelId, which createWidget
 * already accepts (it checks ownership only). A user with collections but no channels can still reach the
 * channel-based mode; a failed collections fetch leaves the channels usable.
 */
import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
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

type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;
type MockFn = jest.Mock<FetchFn>;
type Props = React.ComponentProps<typeof WidgetsPage>;

const USER = { id: 'u2', email: 'b@example.com', name: 'User', role: 'user' } as unknown as Props['user'];
const CHANNELS = [{ id: 'ch1', name: 'UC Berkeley AI', config: {}, status: 'active' }];
const COLLECTIONS = [
  { id: 'col-openrig', title: 'OpenRig', sourcesCount: 4 },
  { id: 'col-talks', title: 'Conference talks', sourcesCount: 520 },
];

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

function makeFetch(opts: { channels?: object[]; collections?: object[] | 'fail' } = {}): MockFn {
  const channels = opts.channels ?? CHANNELS;
  const collections = opts.collections ?? COLLECTIONS;
  return jest.fn<FetchFn>(async (url, init) => {
    if (url === '/api/widgets' && init?.method === 'POST') {
      return ok({ status: 'success', data: { widget: { id: 'w-new', name: 'OpenRig Widget' } } });
    }
    if (url === '/api/widgets') return ok({ status: 'success', data: { widgets: [] } });
    if (url === '/api/widgets/centric') return ok({ status: 'success', data: { widgets: [] } });
    if (url === '/api/channels') return ok({ status: 'success', data: { channels } });
    if (url === '/api/collections') {
      if (collections === 'fail') return { ok: false, status: 500, json: async () => ({}) } as unknown as Response;
      return ok({ status: 'success', data: { collections } });
    }
    return ok({ status: 'success', data: {} });
  });
}

const renderPage = (fetchFn: MockFn, entry = '/widgets?create=true') =>
  render(
    <MemoryRouter initialEntries={[entry]}>
      <WidgetsPage authenticatedFetch={fetchFn as unknown as Props['authenticatedFetch']} user={USER} />
    </MemoryRouter>
  );

async function openChannelMode() {
  await waitFor(() => expect(screen.getByTestId('mode-channel-based')).toBeInTheDocument());
  fireEvent.click(screen.getByTestId('mode-channel-based'));
  await waitFor(() => expect(screen.getByTestId('create-channel-select')).toBeInTheDocument());
}

describe('R5: API collections in the widget-create dropdown', () => {
  beforeEach(() => { jest.clearAllMocks(); });

  it('lists the collections under a "Collections" group, after the channels, by title', async () => {
    renderPage(makeFetch());
    await openChannelMode();
    const group = await screen.findByTestId('create-collections-group');
    expect(group).toHaveAttribute('label', 'Collections');
    const inGroup = within(group).getAllByRole('option');
    expect(inGroup.map(o => [o.getAttribute('value'), o.textContent])).toEqual([
      ['col-openrig', 'OpenRig'], ['col-talks', 'Conference talks'],
    ]);
    // the channel stays outside the group
    const channelOption = screen.getByRole('option', { name: 'UC Berkeley AI' });
    expect(group).not.toContainElement(channelOption);
  });

  it('selecting a collection submits POST /api/widgets with channelId = the collection id', async () => {
    const fetchFn = makeFetch();
    renderPage(fetchFn);
    await openChannelMode();
    await screen.findByTestId('create-collections-group');
    fireEvent.change(screen.getByPlaceholderText('e.g., Support Widget'), { target: { value: 'OpenRig Widget' } });
    fireEvent.change(screen.getByTestId('create-channel-select'), { target: { value: 'col-openrig' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Create Widget' }).at(-1)!);
    await waitFor(() => {
      const post = fetchFn.mock.calls.find(([url, init]) => url === '/api/widgets' && init?.method === 'POST');
      expect(post).toBeDefined();
      expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({ name: 'OpenRig Widget', channelId: 'col-openrig' });
    });
  });

  it('a user with collections but no channels can still choose channel-based mode', async () => {
    renderPage(makeFetch({ channels: [] }));
    await openChannelMode();
    expect(screen.queryByTestId('mode-standalone-only')).not.toBeInTheDocument();
    expect(await screen.findByRole('option', { name: 'OpenRig' })).toBeInTheDocument();
  });

  it('no collections: no group', async () => {
    renderPage(makeFetch({ collections: [] }));
    await openChannelMode();
    expect(screen.queryByTestId('create-collections-group')).not.toBeInTheDocument();
  });

  it('a failed collections fetch leaves the channels usable', async () => {
    renderPage(makeFetch({ collections: 'fail' }));
    await openChannelMode();
    expect(screen.getByRole('option', { name: 'UC Berkeley AI' })).toBeInTheDocument();
    expect(screen.queryByTestId('create-collections-group')).not.toBeInTheDocument();
  });
});
