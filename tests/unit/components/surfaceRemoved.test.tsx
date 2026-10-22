/**
 * Issue #34 R2: every account is the same; there is no Creator/Studio split.
 *
 *   A. a user whose STORED surface is 'creator' sees every nav item Studio saw (adminOnly unchanged)
 *   B. the Add Content modal offers every tab, with no surface prop
 *   C. the old post-login `intent=checkout&plan=…` is scrubbed from the URL and starts no checkout
 *   D. nothing in src reads the surface any more
 */
import { describe, it, expect, jest } from '@jest/globals';
import React from 'react';
import fs from 'fs';
import path from 'path';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '@testing-library/jest-dom';

import { DashboardLayout } from '../../../src/components/DashboardLayout';
import { AddContentModal } from '../../../src/views/widgets/components/AddContentModal';
import { withoutRetiredCheckoutIntent } from '../../../src/utils/urlUtils';

type LayoutUser = React.ComponentProps<typeof DashboardLayout>['user'];
/** A fixture as the profile endpoint still returns it: the column stays, unread (R2). */
const creatorUser = (role: 'admin' | 'user') =>
  ({ name: 'Creator', email: 'c@example.com', role, productSurface: 'creator' }) as unknown as LayoutUser;

const renderLayout = (user: LayoutUser) =>
  render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <DashboardLayout user={user} onLogout={() => undefined}>
        <div>page</div>
      </DashboardLayout>
    </MemoryRouter>
  );

const navHrefs = () => Array.from(document.querySelectorAll('a')).map(a => a.getAttribute('href'));

describe('Issue #34 R2: no surface gating', () => {
  it('A. an admin whose stored surface is creator sees Upload and Library', () => {
    renderLayout(creatorUser('admin'));
    expect(navHrefs()).toEqual(expect.arrayContaining(['/upload', '/library', '/channels', '/widgets', '/settings/billing']));
  });

  it('A. a non-admin sees Upload and Library too (Issue #43: open to every account, documents only)', () => {
    renderLayout(creatorUser('user'));
    expect(navHrefs()).toContain('/upload');
    expect(navHrefs()).toContain('/library');
    expect(navHrefs()).toContain('/channels');
  });

  it('B. the Add Content modal offers YouTube, Document and URL', () => {
    const noop = jest.fn(() => Promise.resolve());
    render(
      <AddContentModal isOpen onClose={() => undefined} widgetId="w1" onAddYouTube={noop} onAddDocument={noop} onAddUrl={noop} />
    );
    for (const tab of ['YouTube', 'Document', 'URL']) {
      expect(screen.getByRole('button', { name: new RegExp(`^${tab}$`) })).toBeInTheDocument();
    }
  });

  it('C. the retired checkout intent is scrubbed; other params stay', () => {
    expect(withoutRetiredCheckoutIntent('https://app.test/dashboard?state_token=abc&intent=checkout&plan=creator'))
      .toBe('https://app.test/dashboard?state_token=abc');
    expect(withoutRetiredCheckoutIntent('https://app.test/dashboard?plan=studio')).toBe('https://app.test/dashboard');
    expect(withoutRetiredCheckoutIntent('https://app.test/dashboard?state_token=abc')).toBeNull();
  });

  it('C. App.tsx no longer starts a checkout after login', () => {
    const app = fs.readFileSync(path.join(__dirname, '../../../src/views/App.tsx'), 'utf8');
    expect(app).not.toContain('create-checkout-session');
    expect(app).toContain('withoutRetiredCheckoutIntent(window.location.href)');
  });

  it('D. nothing in src reads the product surface to gate the UI', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.tsx?$/.test(entry.name) && /useSurface|isStudio|isCreator/.test(fs.readFileSync(full, 'utf8'))) {
          offenders.push(path.relative(process.cwd(), full));
        }
      }
    };
    walk(path.join(__dirname, '../../../src'));
    expect(offenders).toEqual([]);
    expect(fs.existsSync(path.join(__dirname, '../../../src/views/hooks/useSurface.ts'))).toBe(false);
  });
});
