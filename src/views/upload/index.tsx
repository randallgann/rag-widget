import React from 'react';
import { UserProfileResponse } from '@/types/api';
import { Heading } from '@/components/heading';
import { Text } from '@/components/text';
import { UploadZone } from '@/components/upload-zone';
import { UploadProgress } from '@/components/upload-progress';
import { FolderTree } from '@/components/folder-tree';
import { useUpload } from '@/contexts/UploadContext';
import { createLogger } from '../../utils/logger';
import { PriceConfirmDialog } from '../../components/price-confirm-dialog';
import { formatBalanceUsd } from '../../components/token-balance';
import { formatUploadLimit, UploadQuote, useUploadLimits } from '../../contexts/UploadContext';

/** "Transcribe “Talk” (12 min, Whisper) for $0.36." — the price rounded UP to the cent. */
export function uploadPriceSummary(title: string, quote: UploadQuote) {
  const price = (Math.ceil(quote.price_usd_micros / 10_000) / 100).toFixed(2);
  const tier = quote.quality === 'whisper' ? 'Whisper' : 'standard';
  return {
    summary: `Transcribe \u201c${title}\u201d (${quote.billed_minutes} min, ${tier}) for $${price}.`,
    balanceUsd: formatBalanceUsd(quote.balance_usd_micros),
    sufficientFunds: quote.sufficient_funds,
  };
}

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
    deleteFolder,
    pendingPrice,
    confirmPendingPrice,
    cancelPendingPrice
  } = useUpload();
  
  const [selectedFolderId, setSelectedFolderId] = React.useState<string | undefined>(undefined);
  // Issue #43: the document cap the server enforces (GET /api/config).
  const { maxDocumentBytes } = useUploadLimits();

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
        <Heading level={1}>Upload documents</Heading>
        <Text color="subtle" className="mt-1">
          PDF, DOCX or TXT, up to {formatUploadLimit(maxDocumentBytes)}. Uploaded documents become searchable knowledge you can add to a widget.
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

      <PriceConfirmDialog
        open={pendingPrice !== null}
        title="Transcribe this file"
        quote={pendingPrice?.quote?.quote_id ? uploadPriceSummary(pendingPrice.title, pendingPrice.quote) : null}
        notice={pendingPrice?.notice ?? null}
        confirmLabel="Transcribe"
        confirming={pendingPrice?.confirming ?? false}
        onConfirm={confirmPendingPrice}
        onClose={cancelPendingPrice}
      />
    </>
  );
};

export default UploadPage;