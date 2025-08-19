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
import { UploadZone } from '@/components/upload-zone';
import { useUpload } from '@/contexts/UploadContext';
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
  Cog8ToothIcon
} from '@heroicons/react/16/solid';
import {
  Cog6ToothIcon,
  HomeIcon,
  QuestionMarkCircleIcon,
  SparklesIcon,
  TicketIcon,
} from '@heroicons/react/20/solid';
import { handleLogout as handleLogoutUtil } from '@/utils/urlUtils';

interface UploadPageProps {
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

const UploadPage: React.FC<UploadPageProps> = ({ authenticatedFetch, user }) => {
  const { addFiles, uploadJobs } = useUpload();

  // Function to handle user logout
  const handleLogout = async (): Promise<void> => {
    await handleLogoutUtil(authenticatedFetch);
  };

  // Handle files selected from upload zone
  const handleFilesSelected = (files: File[]) => {
    console.log('Files selected:', files);
    addFiles(files);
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
              <SidebarItem current href="/upload">
                <CloudArrowUpIcon />
                <SidebarLabel>Upload</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="/library">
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
            <Heading level={1} className="text-lg font-medium">Upload & Transcribe</Heading>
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
      {/* Upload Page Content */}
      <div className="mb-8">
        <Heading level={2} className="mb-2">Upload Files for Transcription</Heading>
        <Text color="subtle">
          Upload audio or video files to generate AI-powered transcripts and make them searchable.
        </Text>
      </div>

      {/* Upload Zone */}
      <UploadZone
        onFilesSelected={handleFilesSelected}
        className="mb-8"
      />

      {/* Upload Jobs List */}
      {uploadJobs.length > 0 && (
        <div className="mt-8">
          <Heading level={3} className="mb-4">Upload Queue ({uploadJobs.length})</Heading>
          <div className="space-y-4">
            {uploadJobs.map((job) => (
              <div
                key={job.id}
                className="bg-white dark:bg-zinc-800 border border-gray-200 dark:border-zinc-700 rounded-lg p-4 shadow-sm"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center space-x-3">
                    <div className="flex-shrink-0">
                      {job.uploadStatus === 'failed' ? (
                        <div className="w-10 h-10 bg-red-100 dark:bg-red-900/30 rounded-full flex items-center justify-center">
                          <span className="text-red-600 dark:text-red-400 text-lg">✕</span>
                        </div>
                      ) : job.uploadStatus === 'uploaded' ? (
                        <div className="w-10 h-10 bg-green-100 dark:bg-green-900/30 rounded-full flex items-center justify-center">
                          <span className="text-green-600 dark:text-green-400 text-lg">✓</span>
                        </div>
                      ) : (
                        <div className="w-10 h-10 bg-blue-100 dark:bg-blue-900/30 rounded-full flex items-center justify-center">
                          <CloudArrowUpIcon className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                        </div>
                      )}
                    </div>
                    <div>
                      <Text className="font-medium">{job.filename}</Text>
                      <Text className="text-sm text-gray-500 dark:text-gray-400">
                        {(job.fileSize / (1024 * 1024)).toFixed(1)} MB • {job.uploadStatus}
                        {job.uploadError && ` • ${job.uploadError}`}
                      </Text>
                    </div>
                  </div>
                  <div className="flex items-center space-x-2">
                    {job.uploadProgress > 0 && job.uploadProgress < 100 && (
                      <div className="w-24 bg-gray-200 dark:bg-gray-700 rounded-full h-2">
                        <div 
                          className="bg-blue-600 h-2 rounded-full transition-all duration-300" 
                          style={{ width: `${job.uploadProgress}%` }}
                        ></div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </SidebarLayout>
  );
};

export default UploadPage;