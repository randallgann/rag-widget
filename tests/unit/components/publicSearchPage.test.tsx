/**
 * #51: the public search page (src/views/talks). Anonymous and signed-in visitors, the result
 * card (thumbnail, conference · year · speakers, "Open at m:ss" to the cited second), the share
 * URL, a shared link running on load, and the two 402 states (sign in; top up). Also: the /talks
 * route is declared before App's catch-all, so it renders for a visitor without a session.
 */
import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import React from 'react';
import fs from 'fs';
import path from 'path';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => <div data-testid="markdown">{children}</div> }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

import PublicSearchPage, { formatTimestamp, parseShareQuery, problemOf, shareQuery, signInHref } from '../../../src/views/talks';

const META = {
  slug: 'talks', title: 'Conference Talks 2026', tagline: 'Ask the 2026 conference talks', count: 488,
  conferences: [{ slug: 'pycon-us', label: 'PyCon US', count: 40 }, { slug: 'kubecon-eu', label: 'KubeCon EU', count: 70 }],
  years: [2026], example_questions: ['How should you evaluate AI coding agents?'],
  allowance: { kind: 'anon', limit: 10, remaining: 10 }, sign_in_url: '/api/auth/login?returnTo=%2Ftalks', signed_in: false,
};
const ANSWER = {
  answer: 'Evals first.', matched: 40, allowance: { kind: 'anon', limit: 10, remaining: 9 },
  citations: [{
    type: 'video', source_id: 'v-1', title: 'Evals in practice', snippet: 'A short excerpt.',
    locator: { url: 'https://www.youtube.com/watch?v=aaaaaaaaaa1&t=1256', start_seconds: 1256.4 },
    facets: { conference: 'PyCon US', conference_slug: 'pycon-us', year: 2026, speakers: ['Ada Lovelace', 'Grace Hopper'], event_label: null },
    youtube_id: 'aaaaaaaaaa1', thumbnail_url: 'https://i.ytimg.com/vi/aaaaaaaaaa1/mqdefault.jpg',
  }],
};
const json = (status: number, body: unknown) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) } as Response);

let calls: Array<{ via: 'fetch' | 'auth'; url: string; body?: unknown }>;
let searchResponse: () => Promise<Response>;
const respond = (via: 'fetch' | 'auth') => (url: string, options?: RequestInit) => {
  calls.push({ via, url, body: options?.body ? JSON.parse(options.body as string) : undefined });
  return url.endsWith('/meta') ? json(200, META) : searchResponse();
};
const authenticatedFetch = jest.fn(respond('auth'));

function renderPage(props: Partial<React.ComponentProps<typeof PublicSearchPage>> = {}) {
  return render(
    <PublicSearchPage slug="talks" pagePath="/talks" isAuthenticated={false} isAuthLoading={false} authenticatedFetch={authenticatedFetch} {...props} />
  );
}

beforeEach(() => {
  calls = [];
  jest.clearAllMocks();
  searchResponse = () => json(200, ANSWER);
  (globalThis as { fetch: unknown }).fetch = jest.fn(respond('fetch'));
  window.history.replaceState({}, '', '/talks');
});

describe('helpers', () => {
  it('formatTimestamp: m:ss, h:mm:ss from an hour', () => {
    expect(formatTimestamp(61.9)).toBe('1:01');
    expect(formatTimestamp(1256.4)).toBe('20:56');
    expect(formatTimestamp(3725)).toBe('1:02:05');
    expect(formatTimestamp(undefined)).toBeNull();
  });

  it('the share query round-trips', () => {
    const q = shareQuery('How to eval?', { conference: 'pycon-us', year: 2026, speaker: 'Ada' });
    expect(q).toBe('?q=How+to+eval%3F&conference=pycon-us&year=2026&speaker=Ada');
    expect(parseShareQuery(q)).toEqual({ question: 'How to eval?', filters: { conference: 'pycon-us', year: 2026, speaker: 'Ada' } });
    expect(parseShareQuery('?conference=x')).toBeNull();
  });

  it('signInHref returns to the given path', () => {
    expect(signInHref('/talks?q=a b')).toBe('/api/auth/login?returnTo=%2Ftalks%3Fq%3Da%20b');
  });

  it('problemOf reads the two 402s, a 400 and the rest', () => {
    expect(problemOf(402, { code: 'web_allowance_reached', limit: 10 })).toEqual({ kind: 'allowance', limit: 10 });
    expect(problemOf(402, { type: 'https://api.llmexpert.io/errors/insufficient-balance', balance_usd: '0.00' })).toEqual({ kind: 'funds', balance: '0.00' });
    expect(problemOf(400, { detail: 'x', errors: [{ field: 'filters.conference', message: 'must be one of: a, b' }] })).toEqual({ kind: 'invalid', message: 'must be one of: a, b' });
    expect(problemOf(500, null).kind).toBe('error');
    // #52
    expect(problemOf(503, { code: 'web_allowance_unavailable' })).toEqual({ kind: 'unavailable' });
    expect(problemOf(503, null)).toEqual({ kind: 'unavailable' });
  });
});

describe('the page', () => {
  it('anonymous: the header, tagline, conference chips and examples, with a Sign in link back to the page', async () => {
    renderPage();
    expect(await screen.findByText('Conference Talks 2026')).toBeInTheDocument();
    const subLine = screen.getByText(/Ask the 2026 conference talks/);
    expect(subLine).toBeInTheDocument();
    // NO_COUNT R3/R2: no claimed number of talks in the header sub-line, and the conference chips carry the label only
    expect(subLine.textContent).not.toMatch(/\d+\s+talks?/);
    expect(screen.getByRole('button', { name: 'PyCon US' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'KubeCon EU' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'How should you evaluate AI coding agents?' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/api/auth/login?returnTo=%2Ftalks');
    expect(screen.getByTestId('allowance')).toHaveTextContent('10 free searches left today');
    expect(calls[0]).toEqual({ via: 'fetch', url: '/api/public/search/talks/meta', body: undefined });
    expect(document.title).toBe('Conference Talks 2026 — llmexpert.io');
    expect(document.head.querySelector('meta[property="og:title"]')).toHaveAttribute('content', 'Conference Talks 2026 — llmexpert.io');
  });

  it('a search posts only the question and filters, updates the share URL, and renders the cited talk', async () => {
    renderPage();
    await screen.findByText('Conference Talks 2026');
    fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'What about evals?' } });
    fireEvent.change(screen.getByLabelText('Conference'), { target: { value: 'pycon-us' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));

    expect(await screen.findByTestId('answer')).toHaveTextContent('Evals first.');
    expect(calls[1]).toEqual({ via: 'fetch', url: '/api/public/search/talks', body: { question: 'What about evals?', filters: { conference: 'pycon-us' } } });
    expect(window.location.pathname + window.location.search).toBe('/talks?q=What+about+evals%3F&conference=pycon-us');
    expect(screen.getByText('Searched 40 matching talks')).toBeInTheDocument();
    expect(screen.getByText('PyCon US · 2026 · Ada Lovelace, Grace Hopper')).toBeInTheDocument();
    const open = screen.getByRole('link', { name: 'Open at 20:56' });
    expect(open).toHaveAttribute('href', 'https://www.youtube.com/watch?v=aaaaaaaaaa1&t=1256');
    expect(open).toHaveAttribute('target', '_blank');
    expect(document.querySelector('img')).toHaveAttribute('src', 'https://i.ytimg.com/vi/aaaaaaaaaa1/mqdefault.jpg');
    expect(screen.getByTestId('allowance')).toHaveTextContent('9 free searches left today');
  });

  it('a shared link runs on load, without pushing a new history entry', async () => {
    window.history.replaceState({}, '', '/talks?q=evals&year=2026');
    const before = window.history.length;
    renderPage();
    expect(await screen.findByTestId('answer')).toBeInTheDocument();
    expect(calls.find(c => c.url === '/api/public/search/talks')?.body).toEqual({ question: 'evals', filters: { year: 2026 } });
    expect(window.history.length).toBe(before);
  });

  it('the allowance-reached card offers sign-in back to the current search', async () => {
    searchResponse = () => json(402, { code: 'web_allowance_reached', limit: 10, type: 'https://api.llmexpert.io/errors/web-allowance' });
    window.history.replaceState({}, '', '/talks?q=evals');
    renderPage();
    const card = await screen.findByTestId('problem');
    expect(card).toHaveTextContent("You've used today's 10 free searches.");
    expect(card).toHaveTextContent('$5 of credit and 20 free searches a day');
    expect(screen.getByRole('link', { name: 'Sign in or create an account' })).toHaveAttribute('href', '/api/auth/login?returnTo=%2Ftalks%3Fq%3Devals');
  });

  it('a search that answers before the meta request keeps its own allowance (meta never overwrites it)', async () => {
    let releaseMeta: () => void = () => undefined;
    const metaHeld = new Promise<void>(resolve => { releaseMeta = resolve; });
    (globalThis as { fetch: unknown }).fetch = jest.fn((url: string, options?: RequestInit) => {
      calls.push({ via: 'fetch', url, body: options?.body ? JSON.parse(options.body as string) : undefined });
      return url.endsWith('/meta')
        ? metaHeld.then(() => json(200, META))
        : json(402, { code: 'web_allowance_reached', limit: 10, type: 'https://api.llmexpert.io/errors/web-allowance' });
    });
    window.history.replaceState({}, '', '/talks?q=evals');
    renderPage();
    await screen.findByTestId('problem');
    releaseMeta();
    await screen.findByText('Conference Talks 2026');
    expect(screen.getByTestId('allowance')).toHaveTextContent('No free searches left today');
  });

  it('signed in: searches through authenticatedFetch, shows Dashboard; no funds shows the top-up card', async () => {
    searchResponse = () => json(402, { type: 'https://api.llmexpert.io/errors/insufficient-balance', balance_usd: '0.00', top_up_url: '/settings/billing' });
    renderPage({ isAuthenticated: true });
    await screen.findByText('Conference Talks 2026');
    expect(screen.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('href', '/dashboard');
    fireEvent.click(screen.getByRole('button', { name: 'How should you evaluate AI coding agents?' }));
    const card = await screen.findByTestId('problem');
    expect(card).toHaveTextContent('Your balance is $0.00.');
    expect(screen.getByRole('link', { name: 'Top up' })).toHaveAttribute('href', '/settings/billing');
    expect(screen.getByTestId('allowance')).toHaveTextContent('Free searches used today; each search now costs $0.02 from your balance');
    expect(calls.every(c => c.via === 'auth')).toBe(true);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('waits for the session before loading, so a signed-in visitor is never read as anonymous', async () => {
    const { rerender } = renderPage({ isAuthLoading: true });
    expect(calls).toEqual([]);
    rerender(<PublicSearchPage slug="talks" pagePath="/talks" isAuthenticated isAuthLoading={false} authenticatedFetch={authenticatedFetch} />);
    await waitFor(() => expect(calls[0]?.via).toBe('auth'));
  });

  it('#52: a 503 shows "briefly unavailable" with Retry (re-running the same question), never the sign-in card', async () => {
    let attempts = 0;
    searchResponse = () => (++attempts === 1 ? json(503, { code: 'web_allowance_unavailable', title: 'Search is briefly unavailable' }) : json(200, ANSWER));
    window.history.replaceState({}, '', '/talks?q=evals');
    renderPage();
    const card = await screen.findByTestId('problem');
    expect(card).toHaveTextContent('Search is briefly unavailable. Try again in a moment.');
    expect(screen.queryByRole('link', { name: 'Sign in or create an account' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByTestId('answer')).toBeInTheDocument();
    expect(calls.filter(c => c.url === '/api/public/search/talks').map(c => c.body)).toEqual([{ question: 'evals' }, { question: 'evals' }]);
  });

  it('#52: the counter is hidden while the allowance is unknown (remaining null)', async () => {
    const metaUnknown = { ...META, allowance: { kind: 'anon', limit: 10, remaining: null } };
    (globalThis as { fetch: unknown }).fetch = jest.fn((url: string) => (url.endsWith('/meta') ? json(200, metaUnknown) : json(200, ANSWER)));
    renderPage();
    await screen.findByText('Conference Talks 2026');
    expect(screen.queryByTestId('allowance')).toBeNull();
  });

  it('an empty filter match says nothing was charged', async () => {
    searchResponse = () => json(200, { answer: null, citations: [], matched: 0, allowance: { kind: 'anon', limit: 10, remaining: 10 } });
    window.history.replaceState({}, '', '/talks?q=x&speaker=Nobody');
    renderPage();
    expect(await screen.findByText(/No talk matches these filters. Nothing was charged/)).toBeInTheDocument();
  });
});

describe('App routing', () => {
  it('/talks is a lazy route declared before the catch-all that redirects visitors without a session', () => {
    const app = fs.readFileSync(path.resolve(__dirname, '../../../src/views/App.tsx'), 'utf8');
    expect(app).toMatch(/^const PublicSearchPage = React\.lazy\(\(\) => import\('\.\/talks'\)\);$/m);
    const talks = app.indexOf('<Route exact path="/talks"');
    const catchAll = app.indexOf('<Route path="*"');
    expect(talks).toBeGreaterThan(-1);
    expect(talks).toBeLessThan(catchAll);
    // The talks route renders for anyone: no auth check between it and its page.
    expect(app.slice(talks, app.indexOf('<PublicSearchPage', talks))).not.toMatch(/isAuthenticated\s*\)|getLandingPageUrl|<Redirect/);
  });

  it('app.ts serves the SPA at /talks, and both ingress files route /talks to api-service before the catch-all', () => {
    const root = path.resolve(__dirname, '../../..');
    expect(fs.readFileSync(path.join(root, 'src/app.ts'), 'utf8')).toMatch(/'\/talks', '\/talks\/\*'/);
    for (const file of ['kubernetes/ingress.yml', 'kubernetes/overlays/production/ingress-prod.yaml']) {
      const text = fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
      const talks = text.indexOf('path: /talks\n');
      expect(talks).toBeGreaterThan(-1);
      expect(text.slice(talks, talks + 200)).toMatch(/name: api-service/);
      expect(talks).toBeLessThan(text.indexOf('path: /\n'));
    }
  });
});
