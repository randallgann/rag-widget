/**
 * T1-P4 — Developer API keys on /settings/account.
 *
 *   A. lists ONLY allChannels keys from /api/keys (channel-scoped keys are counted, not listed)
 *   B. create posts exactly { name, scopes:[query,read,write], allChannels:true, channelIds:[],
 *      rateLimitPerMinute } and reveals the llm_live_ key once
 *   C. a create error surfaces the server's `message`
 *   D. revoke calls DELETE /api/keys/:id only after confirm, then refreshes the list
 */
import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('@heroicons/react/16/solid', () => ({
  __esModule: true,
  KeyIcon: () => <span />,
  TrashIcon: () => <span />,
  PlusIcon: () => <span />,
  ClipboardDocumentIcon: () => <span />,
  CheckIcon: () => <span />,
  XMarkIcon: () => <span />,
}));

import DeveloperApiKeys from '../../../src/views/settings/components/DeveloperApiKeys';

type Key = {
  id: string; name: string; keyPrefix: string; scopes: string[]; allChannels: boolean;
  channels: Array<{ id: string; name: string }>; isActive: boolean; lastUsedAt: string | null; createdAt: string;
};

const DEV_KEY: Key = {
  id: 'k-dev', name: 'pipeline', keyPrefix: 'llm_live_aaaa…', scopes: ['query', 'read', 'write'], allChannels: true,
  channels: [], isActive: true, lastUsedAt: null, createdAt: '2026-10-01T00:00:00Z',
};
const CHANNEL_KEY: Key = {
  id: 'k-chan', name: 'widget bot', keyPrefix: 'llm_live_bbbb…', scopes: ['query', 'read'], allChannels: false,
  channels: [{ id: 'ch1', name: 'Channel 1' }], isActive: true, lastUsedAt: null, createdAt: '2026-10-02T00:00:00Z',
};

const json = (status: number, body: unknown) =>
  Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) } as Response);

let keys: Key[];
let calls: Array<{ url: string; method: string; body?: unknown }>;
let createResponse: () => Promise<Response>;

const authenticatedFetch = jest.fn((url: string, options?: RequestInit) => {
  const method = options?.method || 'GET';
  calls.push({ url, method, body: options?.body ? JSON.parse(options.body as string) : undefined });
  if (url === '/api/keys' && method === 'GET') return json(200, { status: 'success', data: { keys } });
  if (url === '/api/keys' && method === 'POST') return createResponse();
  if (url.startsWith('/api/keys/') && method === 'DELETE') {
    const id = url.split('/').pop();
    keys = keys.map(k => (k.id === id ? { ...k, isActive: false } : k));
    return json(200, { status: 'success' });
  }
  return json(404, {});
});

const renderSection = async () => {
  render(<DeveloperApiKeys authenticatedFetch={authenticatedFetch} />);
  await waitFor(() => expect(screen.queryByTestId('developer-keys-loading')).not.toBeInTheDocument());
};
const gets = () => calls.filter(c => c.url === '/api/keys' && c.method === 'GET').length;

beforeEach(() => {
  keys = [DEV_KEY, CHANNEL_KEY];
  calls = [];
  authenticatedFetch.mockClear();
  createResponse = () => json(201, { status: 'success', data: { key: 'llm_live_0123456789abcdef_' + 'f'.repeat(64) } });
});

describe('DeveloperApiKeys', () => {
  it('A. lists only allChannels keys and counts the channel-scoped ones', async () => {
    await renderSection();

    expect(screen.getByText('pipeline')).toBeInTheDocument();
    expect(screen.queryByText('widget bot')).not.toBeInTheDocument();
    expect(screen.getByText(/1 channel-scoped key,/)).toBeInTheDocument();
    for (const scope of ['query', 'read', 'write']) expect(screen.getAllByText(scope).length).toBeGreaterThan(0);
    expect(screen.getAllByText('all channels').length).toBeGreaterThan(0);
  });

  it('B. create posts exactly the developer-key body and reveals the key once', async () => {
    await renderSection();
    fireEvent.click(screen.getByRole('button', { name: /create key/i }));

    const dialog = screen.getByRole('dialog', { name: /create developer key/i });
    expect(within(dialog).getByText(/create collections, and ingest videos that are billed to your wallet/i)).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText(/name/i), { target: { value: '  my pipeline  ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /create key/i }));

    const revealed = await screen.findByTestId('revealed-key');
    expect(revealed).toHaveTextContent(/^llm_live_0123456789abcdef_f{64}$/);
    expect(screen.getByText(/only be shown once/i)).toBeInTheDocument();

    const post = calls.find(c => c.method === 'POST');
    expect(post?.body).toEqual({
      name: 'my pipeline',
      scopes: ['query', 'read', 'write'],
      allChannels: true,
      channelIds: [],
      rateLimitPerMinute: 60,
    });
    expect(gets()).toBe(2); // refreshed after create

    fireEvent.click(screen.getByRole('button', { name: /done/i }));
    expect(screen.queryByTestId('revealed-key')).not.toBeInTheDocument(); // gone for good
  });

  it('B2. passes a chosen rate limit and an expiry date through', async () => {
    await renderSection();
    fireEvent.click(screen.getByRole('button', { name: /create key/i }));
    const dialog = screen.getByRole('dialog', { name: /create developer key/i });
    fireEvent.change(within(dialog).getByLabelText(/name/i), { target: { value: 'k' } });
    fireEvent.change(within(dialog).getByLabelText(/requests per minute/i), { target: { value: '120' } });
    fireEvent.change(within(dialog).getByLabelText(/expires on/i), { target: { value: '2027-01-31' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /create key/i }));
    await screen.findByTestId('revealed-key');

    const body = calls.find(c => c.method === 'POST')?.body as Record<string, unknown>;
    expect(body.rateLimitPerMinute).toBe(120);
    expect(new Date(body.expiresAt as string).getTime()).toBe(new Date('2027-01-31T23:59:59').getTime());
  });

  it('C. a create error shows the server message and reveals nothing', async () => {
    createResponse = () => json(400, { status: 'error', message: 'expiresAt must be in the future' });
    await renderSection();
    fireEvent.click(screen.getByRole('button', { name: /create key/i }));
    const dialog = screen.getByRole('dialog', { name: /create developer key/i });
    fireEvent.change(within(dialog).getByLabelText(/name/i), { target: { value: 'k' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /create key/i }));

    expect(await within(dialog).findByText('expiresAt must be in the future')).toBeInTheDocument();
    expect(screen.queryByTestId('revealed-key')).not.toBeInTheDocument();
  });

  it('D. revoke calls DELETE /api/keys/:id only after confirm, then refreshes', async () => {
    await renderSection();
    fireEvent.click(screen.getByRole('button', { name: /revoke pipeline/i }));
    expect(calls.some(c => c.method === 'DELETE')).toBe(false); // not before confirm

    fireEvent.click(screen.getByRole('button', { name: /^revoke$/i }));

    expect(await screen.findByText('Key "pipeline" revoked.')).toBeInTheDocument();
    expect(calls.filter(c => c.method === 'DELETE').map(c => c.url)).toEqual(['/api/keys/k-dev']);
    expect(gets()).toBe(2);
    expect(screen.getByText('Revoked')).toBeInTheDocument();
  });

  it('a /api/keys failure stays inside the section with a retry', async () => {
    authenticatedFetch.mockImplementationOnce(() => json(500, {}));
    await renderSection();
    expect(screen.getByText('Failed to fetch API keys')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('pipeline')).toBeInTheDocument();
  });
});
