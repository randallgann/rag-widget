import React, { useState, useEffect } from 'react';
import { UserProfileResponse } from '@/types/api';
import { SidebarLayout } from '@/components/sidebar-layout';
import { ContentLibrary } from '@/components/content-library';
import { useUpload } from '@/contexts/UploadContext';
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

interface LibraryPageProps {
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  user?: UserProfileResponse['user'] | null;
}

function AccountDropdownMenu({
  anchor,
  userName: _userName,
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

const LibraryPage: React.FC<LibraryPageProps> = ({ authenticatedFetch, user: initialUser }) => {
  const [user, setUser] = useState<UserProfileResponse['user'] | null>(initialUser || null);
  const { uploads, folders, createFolder, deleteFolder } = useUpload();
  const [videos, setVideos] = useState([]);
  const [loading, setLoading] = useState(true);

  // Function to handle user logout
  const handleLogout = async (): Promise<void> => {
    await handleLogoutUtil(authenticatedFetch);
  };

  // Fetch user profile if not available
  const fetchUserProfile = async (): Promise<UserProfileResponse['user']> => {
    try {
      const response = await authenticatedFetch('/api/auth/profile');
      
      if (!response.ok) {
        throw new Error(`Failed to fetch user profile: ${response.status} ${response.statusText}`);
      }
      
      const data = await response.json();
      
      // Handle different response formats from profile endpoint
      if (data.data && data.data.user) {
        return data.data.user;
      } else if (data.data) {
        return data.data;
      } else if (data.user) {
        return data.user;
      } else {
        throw new Error('Invalid user profile data structure');
      }
    } catch (error) {
      console.error('Error fetching user profile:', error);
      throw error;
    }
  };

  // Fetch unified content library
  const fetchVideos = async () => {
    try {
      setLoading(true);
      const response = await authenticatedFetch('/api/library');
      if (response.ok) {
        const result = await response.json();
        setVideos(result.data?.content || []);
      }
    } catch (error) {
      console.error('Error fetching content library:', error);
    } finally {
      setLoading(false);
    }
  };

  // Handle content actions
  const handleDeleteContent = async (id: string, type: 'youtube' | 'upload') => {
    try {
      const endpoint = type === 'youtube' ? `/api/videos/${id}` : `/api/uploads/${id}`;
      const response = await authenticatedFetch(endpoint, { method: 'DELETE' });
      
      if (response.ok) {
        if (type === 'youtube') {
          setVideos(prev => prev.filter((v: any) => v.id !== id));
        }
        // Upload deletion would be handled by the UploadContext
      }
    } catch (error) {
      console.error(`Error deleting ${type}:`, error);
    }
  };

  const handleViewTranscript = (id: string, type: 'youtube' | 'upload') => {
    // Navigate to transcript view or open modal
    console.log(`View transcript for ${type}:`, id);
  };

  const handleShareContent = (id: string, type: 'youtube' | 'upload') => {
    // Handle sharing functionality
    console.log(`Share ${type}:`, id);
  };

  // Fetch user profile if not available
  useEffect(() => {
    if (!user) {
      fetchUserProfile()
        .then(userData => {
          setUser(userData);
        })
        .catch(error => {
          console.error('Failed to fetch user profile:', error);
        });
    }
  }, []);

  // Load data on mount
  useEffect(() => {
    fetchVideos();
  }, []);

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
              <SidebarItem href="/widgets">
                <CodeBracketIcon />
                <SidebarLabel>Widgets</SidebarLabel>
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
            {/* Navigation handled by ContentLibrary component */}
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
      {/* Content Library */}
      <ContentLibrary
        uploads={uploads}
        videos={videos}
        folders={folders}
        loading={loading}
        onCreateFolder={createFolder}
        onDeleteFolder={deleteFolder}
        onDeleteContent={handleDeleteContent}
        onViewTranscript={handleViewTranscript}
        onShareContent={handleShareContent}
      />
    </SidebarLayout>
  );
};

export default LibraryPage;