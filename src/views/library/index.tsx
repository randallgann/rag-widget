import React, { useState, useEffect } from 'react';
import { UserProfileResponse } from '@/types/api';
import { ContentLibrary } from '@/components/content-library';
import { useUpload } from '@/contexts/UploadContext';
import { Heading } from '@/components/heading';
import { Text } from '@/components/text';
import { createLogger } from '../../utils/logger';

const logger = createLogger('LIBRARY');

interface LibraryPageProps {
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  user?: UserProfileResponse['user'] | null;
}

const LibraryPage: React.FC<LibraryPageProps> = ({ authenticatedFetch, user: initialUser }) => {
  const [user, setUser] = useState<UserProfileResponse['user'] | null>(initialUser || null);
  const { uploads, folders, createFolder, deleteFolder } = useUpload();
  const [videos, setVideos] = useState([]);
  const [loading, setLoading] = useState(true);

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
      logger.error('Error fetching user profile', error);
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
        // Issue #43: /api/library returns every source (snake_case rows from content_library). Uploads
        // come from UploadContext, so only the YouTube rows are videos here (else uploads show twice).
        const rows = (result.data?.content || []) as Array<Record<string, unknown>>;
        setVideos(rows
          .filter(row => row.source_type === 'youtube')
          .map(row => ({
            id: row.id,
            title: row.title,
            description: row.description,
            status: row.processing_status,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
            durationSeconds: row.duration_seconds,
          })) as never);
      }
    } catch (error) {
      logger.error('Error fetching content library', error);
    } finally {
      setLoading(false);
    }
  };

  // Handle content actions
  // Issue #43: only uploads are deleted here (the Library offers Delete on upload rows only);
  // YouTube videos are managed from Channels.
  const handleDeleteContent = async (id: string, type: 'youtube' | 'upload') => {
    if (type !== 'upload') return;
    try {
      await authenticatedFetch(`/api/uploads/${id}`, { method: 'DELETE' });
      // Upload deletion would be handled by the UploadContext
    } catch (error) {
      logger.error(`Error deleting ${type}`, error);
    }
  };

  const handleViewTranscript = (id: string, type: 'youtube' | 'upload') => {
    // Navigate to transcript view or open modal
    logger.debug(`View transcript for ${type}`, id);
  };

  const handleShareContent = (id: string, type: 'youtube' | 'upload') => {
    // Handle sharing functionality
    logger.debug(`Share ${type}`, id);
  };

  // Fetch user profile if not available
  useEffect(() => {
    if (!user) {
      fetchUserProfile()
        .then(userData => {
          setUser(userData);
        })
        .catch(error => {
          logger.error('Failed to fetch user profile', error);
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
    <>
      {/* Page Header */}
      <div className="mb-6">
        <Heading level={1}>Content Library</Heading>
        <Text color="subtle" className="mt-1">
          Browse and manage all your uploaded documents and YouTube videos.
        </Text>
      </div>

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
    </>
  );
};

export default LibraryPage;