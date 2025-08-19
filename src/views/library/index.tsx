import React from 'react';
import { UserProfileResponse } from '@/types/api';
import { SidebarLayout } from '@/components/sidebar-layout';
import { 
  Sidebar, 
  SidebarHeader, 
  SidebarBody, 
  SidebarFooter, 
  SidebarItem, 
  SidebarLabel,
  SidebarSection,
  SidebarSpacer
} from '@/components/sidebar';
import { Navbar, NavbarItem, NavbarSection, NavbarSpacer } from '@/components/navbar';
import { Dropdown, DropdownButton, DropdownMenu, DropdownItem, DropdownLabel, DropdownDivider } from '@/components/dropdown';
import { Avatar } from '@/components/avatar';
import { Heading } from '@/components/heading';
import { Text } from '@/components/text';
import { Button } from '@/components/button';
import {
  ArrowRightStartOnRectangleIcon,
  ChevronUpIcon,
  LightBulbIcon,
  ShieldCheckIcon,
  UserCircleIcon,
  CloudArrowUpIcon,
  FolderIcon,
  VideoCameraIcon,
  CodeBracketIcon,
  Cog8ToothIcon,
  MagnifyingGlassIcon
} from '@heroicons/react/16/solid';
import {
  Cog6ToothIcon,
  HomeIcon,
  QuestionMarkCircleIcon,
  SparklesIcon,
  TicketIcon,
} from '@heroicons/react/20/solid';
import { handleLogout as handleLogoutUtil } from '@/utils/urlUtils';

interface LibraryPageProps {
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  user?: UserProfileResponse['user'] | null;
}

function AccountDropdownMenu({ 
  anchor, 
  userName,
  onLogout 
}: { 
  anchor: 'top start' | 'bottom end'; 
  userName?: string;
  onLogout?: () => void;
}) {
  return (
    <DropdownMenu className="min-w-64" anchor={anchor}>
      <DropdownItem href="/settings/account">
        <UserCircleIcon />
        <DropdownLabel>My Account</DropdownLabel>
      </DropdownItem>
      <DropdownDivider />
      <DropdownItem href="/settings/preferences">
        <Cog8ToothIcon />
        <DropdownLabel>Preferences</DropdownLabel>
      </DropdownItem>
      <DropdownDivider />
      <DropdownItem href="#">
        <ShieldCheckIcon />
        <DropdownLabel>Privacy policy</DropdownLabel>
      </DropdownItem>
      <DropdownItem href="#">
        <LightBulbIcon />
        <DropdownLabel>Share feedback</DropdownLabel>
      </DropdownItem>
      <DropdownDivider />
      <DropdownItem onClick={onLogout}>
        <ArrowRightStartOnRectangleIcon />
        <DropdownLabel>Sign out</DropdownLabel>
      </DropdownItem>
    </DropdownMenu>
  );
}

const LibraryPage: React.FC<LibraryPageProps> = ({ authenticatedFetch, user }) => {
  // Function to handle user logout
  const handleLogout = async (): Promise<void> => {
    await handleLogoutUtil(authenticatedFetch);
  };

  if (!user) {
    return <div className="error">Failed to load user data. Please refresh the page.</div>;
  }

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
              <SidebarItem href="/dashboard">
                <HomeIcon />
                <SidebarLabel>Dashboard</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="/channels">
                <VideoCameraIcon />
                <SidebarLabel>YouTube</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="/upload">
                <CloudArrowUpIcon />
                <SidebarLabel>Upload</SidebarLabel>
              </SidebarItem>
              <SidebarItem current href="/library">
                <FolderIcon />
                <SidebarLabel>Library</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="/widgets">
                <CodeBracketIcon />
                <SidebarLabel>Widgets</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="/settings/billing">
                <TicketIcon />
                <SidebarLabel>Billing</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="/settings/account">
                <Cog6ToothIcon />
                <SidebarLabel>Settings</SidebarLabel>
              </SidebarItem>
            </SidebarSection>

            <SidebarSpacer />

            <SidebarSection>
              <SidebarItem href="#">
                <QuestionMarkCircleIcon />
                <SidebarLabel>Support</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="#">
                <SparklesIcon />
                <SidebarLabel>Changelog</SidebarLabel>
              </SidebarItem>
            </SidebarSection>
          </SidebarBody>

          <SidebarFooter className="max-lg:hidden">
            <Dropdown>
              <DropdownButton as={SidebarItem}>
                <span className="flex min-w-0 items-center gap-3">
                  <Avatar 
                    src={user.picture}
                    className="size-6"
                  />
                  <span className="min-w-0">
                    <span className="block truncate text-sm/5 font-medium text-zinc-950 dark:text-white">{user.name}</span>
                    <span className="block truncate text-xs/5 font-normal text-zinc-500 dark:text-zinc-400">
                      {user.email}
                    </span>
                  </span>
                </span>
                <ChevronUpIcon />
              </DropdownButton>
              <AccountDropdownMenu anchor="top start" onLogout={handleLogout} />
            </Dropdown>
          </SidebarFooter>
        </Sidebar>
      }
      navbar={
        <Navbar>
          <NavbarSection>
            <Heading level={1} className="text-lg font-medium">Content Library</Heading>
          </NavbarSection>
          <NavbarSpacer />
          <NavbarSection>
            <Dropdown>
              <DropdownButton as={NavbarItem}>
                <Avatar 
                  src={user.picture}
                  className="size-6" 
                />
              </DropdownButton>
              <AccountDropdownMenu anchor="bottom end" userName={user.name} onLogout={handleLogout} />
            </Dropdown>
          </NavbarSection>
        </Navbar>
      }
    >
      {/* Library Page Content */}
      <div className="mb-8">
        <Heading level={2} className="mb-2">All Your Content</Heading>
        <Text color="subtle">
          Browse and manage all your transcribed content from YouTube videos and uploaded files in one place.
        </Text>
      </div>

      {/* Temporary placeholder content */}
      <div className="flex flex-col items-center justify-center text-center p-16 bg-gray-50 rounded-lg border-2 border-dashed border-gray-300 my-8 dark:bg-zinc-900 dark:border-zinc-700">
        <FolderIcon className="w-16 h-16 text-gray-400 mb-4" />
        <Heading level={3} className="mb-2 font-medium">Unified library coming soon</Heading>
        <Text color="subtle" className="mb-6 max-w-md">
          This page will show all your YouTube videos and uploaded files with unified search and filtering.
        </Text>
        <Button color="blue">
          <MagnifyingGlassIcon className="w-5 h-5 mr-2" /> Search Content (Coming Soon)
        </Button>
      </div>
    </SidebarLayout>
  );
};

export default LibraryPage;