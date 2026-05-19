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
import {
  HomeIcon,
  CodeBracketIcon,
  Cog6ToothIcon,
  TicketIcon,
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
const navigationItems = [
  { href: '/dashboard', label: 'Dashboard', icon: HomeIcon, exact: true },
  { href: '/widgets', label: 'Widgets', icon: CodeBracketIcon },
  { href: '/channels', label: 'YouTube', icon: VideoCameraIcon, adminOnly: true, surface: 'studio' as const },
  { href: '/upload', label: 'Upload', icon: CloudArrowUpIcon, adminOnly: true, surface: 'studio' as const },
  { href: '/library', label: 'Library', icon: FolderIcon, adminOnly: true, surface: 'studio' as const },
  { href: '/user-api-keys', label: 'AI Provider Keys', icon: KeyIcon },
  { href: '/settings/billing', label: 'Billing', icon: TicketIcon },
  { href: '/settings/account', label: 'Settings', icon: Cog6ToothIcon },
];

// FLAG-03 ordering assertion: YouTube (/channels) must remain in lead position (index <= 2)
// This guards against silent regression of the "YouTube leads nav" intent.
const channelsIndex = navigationItems.findIndex(item => item.href === '/channels');
console.assert(
  channelsIndex <= 2,
  `FLAG-03 violation: /channels nav item is at index ${channelsIndex}, expected <= 2 (YouTube must lead nav)`
);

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

  // Automatically determine active item based on current route
  const isActive = (href: string, exact?: boolean) => {
    if (exact) {
      return location.pathname === href;
    }
    return location.pathname.startsWith(href);
  };

  return (
    <SidebarLayout
      sidebar={
        <Sidebar>
          <SidebarHeader>
            <div className="flex items-center">
              <img src="/llmexpert-logo.svg" alt="llmexpert.io" className="h-8 w-8 mr-2" />
              <span className="text-lg font-bold">llmexpert.io</span>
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
