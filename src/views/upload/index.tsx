import React from 'react';
import { UserProfileResponse } from '@/types/api';
import { Heading } from '@/components/heading';
import { Text } from '@/components/text';
import { UploadZone } from '@/components/upload-zone';
import { UploadProgress } from '@/components/upload-progress';
import { FolderTree } from '@/components/folder-tree';
import { useUpload } from '@/contexts/UploadContext';
import { createLogger } from '../../utils/logger';

const logger = createLogger('UPLOAD');

interface UploadPageProps {
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  user?: UserProfileResponse['user'] | null;
}

const UploadPage: React.FC<UploadPageProps> = ({ authenticatedFetch, user: initialUser }) => {
  const [user, setUser] = React.useState<UserProfileResponse['user'] | null>(initialUser || null);
  const {
    addFiles,
    uploadJobs,
    startUpload,
    cancelUpload,
    retryUpload,
    removeUploadJob,
    updateUploadJob,
    formatFileSize,
    getFileIcon,
    getFileForJob,
    folders,
    createFolder,
    deleteFolder
  } = useUpload();
  
  const [selectedFolderId, setSelectedFolderId] = React.useState<string | undefined>(undefined);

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

  // Handle files selected from upload zone
  const handleFilesSelected = (files: File[]) => {
    logger.debug('Files selected', files);
    addFiles(files);
  };

  // Fetch user profile if not available
  React.useEffect(() => {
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

  if (!user) {
    return <div className="error">Failed to load user data. Please refresh the page.</div>;
  }

  return (
    <>
      {/* Page Header */}
      <div className="mb-6">
        <Heading level={1}>Upload & Transcribe</Heading>
        <Text color="subtle" className="mt-1">
          Upload audio or video files to generate AI-powered transcripts and make them searchable.
        </Text>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
        {/* Folder Tree Sidebar */}
        <div className="lg:col-span-1">
          <div className="bg-white dark:bg-zinc-800 border border-gray-200 dark:border-zinc-700 rounded-lg shadow-sm">
            <FolderTree
              folders={folders}
              selectedFolderId={selectedFolderId}
              onSelectFolder={setSelectedFolderId}
              onCreateFolder={createFolder}
              onDeleteFolder={deleteFolder}
              className="p-2"
            />
          </div>
        </div>

        {/* Main Content Area */}
        <div className="lg:col-span-3 space-y-6">
          {/* Upload Zone */}
          <UploadZone
            onFilesSelected={handleFilesSelected}
          />

          {/* Upload Progress Component */}
          {uploadJobs.length > 0 && (
            <UploadProgress
              uploadJobs={uploadJobs}
              onStartUpload={startUpload}
              onCancelUpload={cancelUpload}
              onRetryUpload={retryUpload}
              onRemoveJob={removeUploadJob}
              onUpdateJob={updateUploadJob}
              formatFileSize={formatFileSize}
              getFileIcon={getFileIcon}
              getFileForJob={getFileForJob}
              folders={folders}
              selectedFolderId={selectedFolderId}
            />
          )}
        </div>
      </div>
    </>
  );
};

export default UploadPage;