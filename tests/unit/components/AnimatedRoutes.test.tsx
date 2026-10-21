/**
 * Issue #30: Dashboard -> Manage left /channels/<id> blank (its wrapper stuck at opacity 0).
 *
 * AnimatePresence mode="wait" keeps rendering the EXITING wrapper until its exit finishes. When the
 * child Switch read the live location, that exiting wrapper rendered the NEW route; a lazy route's
 * motion fallback (PageLoader) then mounted inside a non-present tree and the swap never happened.
 *
 * jsdom does not run framer-motion's animations to a visible end state, so opacity is not asserted
 * here (the real-browser check is the lead's, after deploy). The rule asserted instead, with real
 * framer-motion: every wrapper (data-route) renders only its own route, and the exiting wrapper
 * never holds the new route or its fallback.
 */
import { describe, it, expect } from '@jest/globals';
import React from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Switch, useParams } from 'react-router-dom';
import type { RouteComponentProps } from 'react-router-dom';
import '@testing-library/jest-dom';
import { AnimatedRoutes } from '../../../src/components/AnimatedRoutes';
import { PageLoader } from '../../../src/components/loading/PageLoader';

const Dashboard: React.FC = () => <div data-page="/dashboard">dashboard</div>;

const Detail: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  return <div data-page={`/channels/${id}`}>detail {id}</div>;
};

const Youtube: React.FC = () => <div data-page="/youtube">youtube</div>;

/** A lazy route that stays suspended until the test resolves it (a fresh one per test: lazy caches). */
function deferredLazy(Component: React.FC) {
  let resolve!: () => void;
  const loaded = new Promise<{ default: React.FC }>(r => { resolve = () => r({ default: Component }); });
  return { Lazy: React.lazy(() => loaded), resolve: () => act(async () => { resolve(); await loaded; }) };
}

function renderApp(start: string) {
  let history!: RouteComponentProps['history'];
  const detail = deferredLazy(Detail);
  const youtube = deferredLazy(Youtube);
  const view = render(
    <MemoryRouter initialEntries={[start]}>
      <Route render={(props) => { history = props.history; return null; }} />
      <AnimatedRoutes>
        <Switch>
          <Route exact path="/dashboard" component={Dashboard} />
          <Route exact path="/youtube" render={() => (
            <React.Suspense fallback={<PageLoader message="Loading youtube..." />}>
              <youtube.Lazy />
            </React.Suspense>
          )} />
          <Route exact path="/channels/:id" render={() => (
            <React.Suspense fallback={<PageLoader message="Loading channel details..." />}>
              <detail.Lazy />
            </React.Suspense>
          )} />
        </Switch>
      </AnimatedRoutes>
    </MemoryRouter>,
  );
  return { history, detail, youtube, container: view.container };
}

function wrappers(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[data-route]'));
}

/** Every wrapper renders only pages of its own route. */
function expectEachWrapperPinned(container: HTMLElement) {
  const all = wrappers(container);
  expect(all.length).toBeGreaterThan(0);
  for (const w of all) {
    const pages = Array.from(w.querySelectorAll('[data-page]')).map(p => p.getAttribute('data-page'));
    for (const page of pages) expect(page).toBe(w.getAttribute('data-route'));
  }
}

function wrapper(container: HTMLElement, route: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-route="${route}"]`);
}

describe('AnimatedRoutes pins each wrapper to its own location (Issue #30)', () => {
  it('eager -> lazy: the exiting /dashboard wrapper keeps the dashboard, never the detail page or its loader', async () => {
    const { history, detail, container } = renderApp('/dashboard');
    expect(wrapper(container, '/dashboard')).toHaveTextContent('dashboard');

    act(() => { history.push('/channels/abc'); });

    const exiting = wrapper(container, '/dashboard');
    expect(exiting).not.toBeNull();
    expect(exiting!.querySelector('[data-page="/dashboard"]')).not.toBeNull();
    expect(exiting!.querySelector('[data-page="/channels/abc"]')).toBeNull();
    expect(exiting!.querySelector('[role="status"]')).toBeNull();
    expectEachWrapperPinned(container);

    // The swap completes and the detail page lands in its own wrapper.
    await waitFor(() => expect(wrapper(container, '/channels/abc')).not.toBeNull());
    await detail.resolve();
    await waitFor(() => expect(wrapper(container, '/channels/abc')!.querySelector('[data-page="/channels/abc"]')).not.toBeNull());
    expect(wrapper(container, '/dashboard')).toBeNull();
    expectEachWrapperPinned(container);
  });

  it('lazy -> lazy: the exiting /youtube wrapper never renders the detail route or its loader', async () => {
    const { history, youtube, detail, container } = renderApp('/youtube');
    await youtube.resolve();
    await waitFor(() => expect(wrapper(container, '/youtube')!.querySelector('[data-page="/youtube"]')).not.toBeNull());

    act(() => { history.push('/channels/abc'); });

    const exiting = wrapper(container, '/youtube');
    expect(exiting).not.toBeNull();
    expect(exiting!.querySelector('[data-page="/youtube"]')).not.toBeNull();
    expect(exiting!.querySelector('[role="status"]')).toBeNull();
    expectEachWrapperPinned(container);

    await waitFor(() => expect(wrapper(container, '/channels/abc')).not.toBeNull());
    await detail.resolve();
    await waitFor(() => expect(wrapper(container, '/channels/abc')!.querySelector('[data-page="/channels/abc"]')).not.toBeNull());
    expectEachWrapperPinned(container);
  });

  it('same route, new id: the exiting /channels/a wrapper keeps channel a', async () => {
    const { history, detail, container } = renderApp('/channels/a');
    await detail.resolve();
    await waitFor(() => expect(wrapper(container, '/channels/a')!.querySelector('[data-page="/channels/a"]')).not.toBeNull());

    act(() => { history.push('/channels/b'); });

    const exiting = wrapper(container, '/channels/a');
    expect(exiting).not.toBeNull();
    expect(exiting!.querySelector('[data-page="/channels/a"]')).not.toBeNull();
    expect(exiting!.querySelector('[data-page="/channels/b"]')).toBeNull();
    expectEachWrapperPinned(container);

    await waitFor(() => expect(wrapper(container, '/channels/b')!.querySelector('[data-page="/channels/b"]')).not.toBeNull());
    expectEachWrapperPinned(container);
  });
});
