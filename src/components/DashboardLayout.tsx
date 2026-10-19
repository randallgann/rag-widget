import React from 'react';
import { useLocation } from 'react-router-dom';
import { useRole } from '../views/hooks/useRole';
import { useSurface } from '../views/hooks/useSurface';
import { SidebarLayout } from './sidebar-layout';
import {
  Sidebar,
  SidebarHeader,
  SidebarBody,
  SidebarFooter,
  SidebarItem,
  SidebarLabel,
  SidebarSection,
  SidebarSpacer
} from './sidebar';
import { Navbar, NavbarItem, NavbarSection, NavbarSpacer } from './navbar';
import { Dropdown, DropdownButton, DropdownMenu, DropdownItem, DropdownLabel, DropdownDivider } from './dropdown';
import { Avatar } from './avatar';
import { BrandLockup } from './brand-logo';
import {
  HomeIcon,
  CodeBracketIcon,
  Cog6ToothIcon,
  TicketIcon,
  RectangleStackIcon,
  Square3Stack3DIcon,
} from '@heroicons/react/20/solid';
import {
  VideoCameraIcon,
  CloudArrowUpIcon,
  FolderIcon,
  KeyIcon,
  UserCircleIcon,
  ArrowRightStartOnRectangleIcon,
  ChevronUpIcon,
} from '@heroicons/react/16/solid';

// Navigation configuration - single source of truth
// adminOnly: true items are hidden for normal users
// surface: 'studio' items are hidden for Creator-surface users (FLAG-02)
// YouTube (/channels) is the core, channel-centric surface — visible to ALL
// authenticated users and surfaces. Channel management + the video-selection
// dashboard are decoupled from widgets; the backend already allows any user.
// Upload (/upload) and Library (/library) are Studio-only (surface: 'studio')
// Knowledge (/knowledge) is the orientation page — the ownership tree (channels + their
// widgets + standalone widgets). Visible to ALL users and surfaces: everyone has a knowledge
// estate, so it is deliberately NOT adminOnly.
// API Transcriptions (/collections) lists the collections created through the Transcription API (issue #14),
// kept apart from YouTube channels. Read-only; visible to ALL users.
const navigationItems = [
  { href: '/dashboard', label: 'Dashboard', icon: HomeIcon, exact: true },
  { href: '/knowledge', label: 'Knowledge', icon: RectangleStackIcon },
  { href: '/channels', label: 'YouTube', icon: VideoCameraIcon },
  { href: '/collections', label: 'API Transcriptions', icon: Square3Stack3DIcon },
  { href: '/widgets', label: 'Widgets', icon: CodeBracketIcon },
  { href: '/upload', label: 'Upload', icon: CloudArrowUpIcon, adminOnly: true, surface: 'studio' as const },
  { href: '/library', label: 'Library', icon: FolderIcon, adminOnly: true, surface: 'studio' as const },
  { href: '/user-api-keys', label: 'AI Provider Keys', icon: KeyIcon },
  { href: '/settings/billing', label: 'Billing', icon: TicketIcon },
  { href: '/settings/account', label: 'Settings', icon: Cog6ToothIcon },
];

// Footer items hidden until we have actual content for Support and Changelog
// See todos/033-pending-p3-sidebar-support-changelog-decision.md for future plans
const footerItems: Array<typeof navigationItems[0]> = [];

interface DashboardLayoutProps {
  children: React.ReactNode;
  user: { name?: string; email?: string; picture?: string | null; role?: 'admin' | 'user'; productSurface?: 'creator' | 'studio' } | null;
  navbar?: React.ReactNode;
  onLogout: () => void;
}

// Reusable Account Dropdown (extracted from duplicated code)
function AccountDropdownMenu({
  anchor,
  onLogout
}: {
  anchor: 'top start' | 'bottom end';
  onLogout: () => void;
}) {
  return (
    <DropdownMenu className="min-w-64" anchor={anchor}>
      <DropdownItem href="/settings/account">
        <UserCircleIcon />
        <DropdownLabel>My Account</DropdownLabel>
      </DropdownItem>
      <DropdownDivider />
      <DropdownItem onClick={onLogout}>
        <ArrowRightStartOnRectangleIcon />
        <DropdownLabel>Sign out</DropdownLabel>
      </DropdownItem>
    </DropdownMenu>
  );
}

export const DashboardLayout: React.FC<DashboardLayoutProps> = ({
  children,
  user,
  navbar,
  onLogout
}) => {
  const location = useLocation();
  const { isAdmin } = useRole(user);
  const { isStudio, isCreator } = useSurface(user);
  const visibleItems = navigationItems.filter(item =>
    (!item.adminOnly || isAdmin) &&
    (!item.surface || (item.surface === 'studio' ? isStudio : isCreator))
  );

  // FLAG-03 runtime assertions: YouTube (/channels) visibility and lead position.
  // These are non-fatal dev-aids — they fire only when conditions are true for the current user.
  // Assertion 1: when isAdmin is true, /channels must appear in visibleItems (surface no longer filters it).
  console.assert(
    !isAdmin || visibleItems.some(i => i.href === '/channels'),
    'FLAG-03 violation: /channels is missing from visibleItems for an admin user — YouTube must be visible to all surfaces'
  );
  // Assertion 2: when /channels is visible, it must lead the nav (index <= 2).
  const channelsVisibleIndex = visibleItems.findIndex(i => i.href === '/channels');
  console.assert(
    channelsVisibleIndex === -1 || channelsVisibleIndex <= 2,
    `FLAG-03 violation: /channels is at visibleItems index ${channelsVisibleIndex}, expected <= 2 (YouTube must lead nav)`
  );

  // Automatically determine active item based on current route
  const isActive = (href: string, exact?: boolean) => {
    if (exact) {
      return location.pathname === href;
    }
    return location.pathname.startsWith(href);
  };

  // Routes whose primary content is a wide data table and therefore should use the
  // full viewport width rather than the default max-w-6xl reading column. The channel
  // detail page's video table has 7 columns and was being squeezed into ~1150px.
  const FULL_WIDTH_ROUTE_PATTERNS = [/^\/channels\/(?!new$)[^/]+$/];
  const useFullWidth = FULL_WIDTH_ROUTE_PATTERNS.some((pattern) => pattern.test(location.pathname));

  return (
    <SidebarLayout
      fullWidth={useFullWidth}
      sidebar={
        <Sidebar>
          <SidebarHeader>
            <div className="flex items-center px-2 py-1">
              <BrandLockup />
            </div>
          </SidebarHeader>

          <SidebarBody>
            <SidebarSection>
              {visibleItems.map((item) => (
                <SidebarItem
                  key={item.href}
                  href={item.href}
                  current={isActive(item.href, item.exact)}
                >
                  <item.icon />
                  <SidebarLabel>{item.label}</SidebarLabel>
                </SidebarItem>
              ))}
            </SidebarSection>

            <SidebarSpacer />

            <SidebarSection>
              {footerItems.map((item) => (
                <SidebarItem key={item.href} href={item.href}>
                  <item.icon />
                  <SidebarLabel>{item.label}</SidebarLabel>
                </SidebarItem>
              ))}
            </SidebarSection>
          </SidebarBody>

          <SidebarFooter className="max-lg:hidden">
            {user && (
              <Dropdown>
                <DropdownButton as={SidebarItem}>
                  <span className="flex min-w-0 items-center gap-3">
                    <Avatar src={user.picture} className="size-6" />
                    <span className="min-w-0">
                      <span className="block truncate text-sm/5 font-medium text-zinc-950 dark:text-white">
                        {user.name}
                      </span>
                      <span className="block truncate text-xs/5 font-normal text-zinc-500 dark:text-zinc-400">
                        {user.email}
                      </span>
                    </span>
                  </span>
                  <ChevronUpIcon />
                </DropdownButton>
                <AccountDropdownMenu anchor="top start" onLogout={onLogout} />
              </Dropdown>
            )}
          </SidebarFooter>
        </Sidebar>
      }
      navbar={
        navbar || (
          <Navbar>
            <NavbarSection />
            <NavbarSpacer />
            <NavbarSection>
              {user && (
                <Dropdown>
                  <DropdownButton as={NavbarItem}>
                    <Avatar src={user.picture} className="size-6" />
                  </DropdownButton>
                  <AccountDropdownMenu anchor="bottom end" onLogout={onLogout} />
                </Dropdown>
              )}
            </NavbarSection>
          </Navbar>
        )
      }
    >
      {children}
    </SidebarLayout>
  );
};

export default DashboardLayout;
