import React, { createContext, useContext, useState, useEffect, ReactNode, useCallback } from 'react';

// Storage key for localStorage
const UPLOAD_STORAGE_KEY = 'rag-widget-uploads';

// Supported file formats (from UI design document)
export const SUPPORTED_AUDIO_FORMATS = ['.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a', '.wma'];
export const SUPPORTED_VIDEO_FORMATS = ['.mp4', '.avi', '.mov', '.mkv', '.wmv', '.webm', '.flv', '.m4v'];
export const SUPPORTED_FORMATS = [...SUPPORTED_AUDIO_FORMATS, ...SUPPORTED_VIDEO_FORMATS];

// File size limits
export const MAX_FILE_SIZE = 2 * 1024 * 1024 * 1024; // 2GB
export const MAX_DURATION_SECONDS = 4 * 60 * 60; // 4 hours

// Upload interfaces
export interface UploadFile {
  id: string;
  file: File;
  title: string;
  description?: string;
  language?: string;
  folderId?: string;
  tags?: string[];
  // Processing options
  modelType?: 'fast' | 'accurate';
  speakerDiarization?: boolean;
  customVocabulary?: string[];
}

export interface UploadJob {
  id: string;
  filename: string;
  fileSize: number;
  uploadId?: string; // Backend upload ID once created
  // Upload progress
  uploadProgress: number; // 0-100 for file upload
  uploadStatus: 'pending' | 'uploading' | 'uploaded' | 'failed';
  uploadError?: string;
  // Processing progress
  processingProgress: number; // 0-100 for transcription
  processingStatus: 'pending' | 'processing' | 'completed' | 'failed';
  processingStage?: string;
  processingError?: string;
  // Timestamps
  startTime: Date;
  uploadCompletedAt?: Date;
  processingCompletedAt?: Date;
  estimatedCompletion?: Date;
  // Results
  transcriptPath?: string;
  // UI state
  isExpanded?: boolean;
  showDetails?: boolean;
}

export interface Upload {
  id: string;
  userId: string;
  originalFilename: string;
  fileSize: number;
  mimeType?: string;
  format: string;
  durationSeconds?: number;
  title: string;
  description?: string;
  language?: string;
  processingStatus: 'pending' | 'processing' | 'completed' | 'failed';
  processingProgress: number;
  processingStage?: string;
  processingError?: string;
  processingStartedAt?: Date;
  processingCompletedAt?: Date;
  filePath?: string;
  audioPath?: string;
  transcriptPath?: string;
  folderId?: string;
  tags?: string[];
  status: 'active' | 'inactive' | 'pending';
  createdAt: Date;
  updatedAt: Date;
}

export interface Folder {
  id: string;
  userId: string;
  name: string;
  parentId?: string;
  contentType: 'youtube' | 'upload' | 'mixed';
  createdAt: Date;
  updatedAt: Date;
  children?: Folder[];
}

// File validation result
export interface FileValidationResult {
  valid: boolean;
  error?: string;
  warnings?: string[];
}

interface UploadContextType {
  // Current upload queue
  uploadJobs: UploadJob[];
  // User uploads from backend
  uploads: Upload[];
  // Folders
  folders: Folder[];
  // Loading states
  loading: boolean;
  
  // File operations
  addFiles: (files: File[], metadata?: Partial<UploadFile>) => void;
  removeUploadJob: (jobId: string) => void;
  updateUploadJob: (jobId: string, updates: Partial<UploadJob>) => void;
  retryUpload: (jobId: string) => void;
  
  // Backend operations  
  startUpload: (jobId: string, metadata: UploadFile) => Promise<void>;
  cancelUpload: (jobId: string) => void;
  
  // Data fetching
  fetchUploads: () => Promise<void>;
  fetchFolders: () => Promise<void>;
  
  // Folder operations
  createFolder: (name: string, parentId?: string) => Promise<Folder>;
  deleteFolder: (folderId: string) => Promise<void>;
  
  // Validation
  validateFile: (file: File) => FileValidationResult;
  
  // Utility functions
  formatFileSize: (bytes: number) => string;
  getFileIcon: (filename: string) => string;
}

const UploadContext = createContext<UploadContextType | undefined>(undefined);

interface UploadProviderProps {
  children: ReactNode;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
}

export const UploadProvider: React.FC<UploadProviderProps> = ({
  children,
  authenticatedFetch
}) => {
  const [uploadJobs, setUploadJobs] = useState<UploadJob[]>([]);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [loading, setLoading] = useState(false);

  // File validation function
  const validateFile = useCallback((file: File): FileValidationResult => {
    const ext = file.name.toLowerCase().match(/\.[^.]*$/)?.[0];
    
    if (!ext || !SUPPORTED_FORMATS.includes(ext)) {
      return { 
        valid: false, 
        error: `Unsupported file format. Supported formats: ${SUPPORTED_FORMATS.join(', ')}` 
      };
    }
    
    if (file.size > MAX_FILE_SIZE) {
      return { 
        valid: false, 
        error: `File size exceeds maximum limit of ${formatFileSize(MAX_FILE_SIZE)}` 
      };
    }
    
    const warnings: string[] = [];
    
    // Add warnings for large files
    if (file.size > 500 * 1024 * 1024) { // 500MB
      warnings.push('Large file detected. Upload may take several minutes.');
    }
    
    return { valid: true, warnings };
  }, []);

  // Format file size helper
  const formatFileSize = useCallback((bytes: number): string => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  }, []);

  // Get file icon based on extension
  const getFileIcon = useCallback((filename: string): string => {
    const ext = filename.toLowerCase().match(/\.[^.]*$/)?.[0];
    if (SUPPORTED_AUDIO_FORMATS.includes(ext || '')) return '🎵';
    if (SUPPORTED_VIDEO_FORMATS.includes(ext || '')) return '🎥';
    return '📄';
  }, []);

  // Add files to upload queue
  const addFiles = useCallback((files: File[], metadata?: Partial<UploadFile>) => {
    const newJobs: UploadJob[] = files.map(file => {
      const validation = validateFile(file);
      
      return {
        id: `upload_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
        filename: file.name,
        fileSize: file.size,
        uploadProgress: 0,
        uploadStatus: validation.valid ? 'pending' : 'failed',
        uploadError: validation.error,
        processingProgress: 0,
        processingStatus: 'pending',
        startTime: new Date(),
        isExpanded: false,
        showDetails: false,
      };
    });

    setUploadJobs(prev => [...prev, ...newJobs]);
    
    // Store in localStorage for persistence
    localStorage.setItem(UPLOAD_STORAGE_KEY, JSON.stringify([...uploadJobs, ...newJobs]));
  }, [uploadJobs, validateFile]);

  // Remove upload job
  const removeUploadJob = useCallback((jobId: string) => {
    setUploadJobs(prev => {
      const updated = prev.filter(job => job.id !== jobId);
      localStorage.setItem(UPLOAD_STORAGE_KEY, JSON.stringify(updated));
      return updated;
    });
  }, []);

  // Update upload job
  const updateUploadJob = useCallback((jobId: string, updates: Partial<UploadJob>) => {
    setUploadJobs(prev => {
      const updated = prev.map(job => 
        job.id === jobId ? { ...job, ...updates } : job
      );
      localStorage.setItem(UPLOAD_STORAGE_KEY, JSON.stringify(updated));
      return updated;
    });
  }, []);

  // Start upload process
  const startUpload = useCallback(async (jobId: string, metadata: UploadFile) => {
    const job = uploadJobs.find(j => j.id === jobId);
    if (!job) return;

    try {
      updateUploadJob(jobId, { 
        uploadStatus: 'uploading',
        uploadProgress: 0 
      });

      const formData = new FormData();
      formData.append('file', metadata.file);
      formData.append('title', metadata.title);
      if (metadata.description) formData.append('description', metadata.description);
      if (metadata.language) formData.append('language', metadata.language);
      if (metadata.folderId) formData.append('folderId', metadata.folderId);
      if (metadata.tags) formData.append('tags', metadata.tags.join(','));

      const response = await authenticatedFetch('/api/uploads', {
        method: 'POST',
        body: formData,
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.message || 'Upload failed');
      }

      const result = await response.json();
      
      updateUploadJob(jobId, {
        uploadStatus: 'uploaded',
        uploadProgress: 100,
        uploadId: result.data.id,
        uploadCompletedAt: new Date(),
        processingStatus: 'processing',
      });

      // Start processing automatically
      await startProcessing(result.data.id, metadata);
      
      // Refresh uploads list
      await fetchUploads();
      
    } catch (error: any) {
      updateUploadJob(jobId, {
        uploadStatus: 'failed',
        uploadError: error.message,
      });
    }
  }, [uploadJobs, updateUploadJob, authenticatedFetch]);

  // Start processing
  const startProcessing = useCallback(async (uploadId: string, metadata: UploadFile) => {
    try {
      const response = await authenticatedFetch(`/api/uploads/${uploadId}/process`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          modelType: metadata.modelType || 'fast',
          speakerDiarization: metadata.speakerDiarization || false,
          customVocabulary: metadata.customVocabulary || [],
        }),
      });

      if (!response.ok) {
        throw new Error('Failed to start processing');
      }
    } catch (error) {
      console.error('Error starting processing:', error);
    }
  }, [authenticatedFetch]);

  // Cancel upload
  const cancelUpload = useCallback((jobId: string) => {
    // TODO: Implement actual upload cancellation
    updateUploadJob(jobId, {
      uploadStatus: 'failed',
      uploadError: 'Upload cancelled by user',
    });
  }, [updateUploadJob]);

  // Retry upload
  const retryUpload = useCallback((jobId: string) => {
    updateUploadJob(jobId, {
      uploadStatus: 'pending',
      uploadProgress: 0,
      uploadError: undefined,
      processingStatus: 'pending',
      processingProgress: 0,
      processingError: undefined,
    });
  }, [updateUploadJob]);

  // Fetch uploads from backend
  const fetchUploads = useCallback(async () => {
    try {
      setLoading(true);
      const response = await authenticatedFetch('/api/uploads');
      
      if (response.ok) {
        const result = await response.json();
        setUploads(result.data || []);
      }
    } catch (error) {
      console.error('Error fetching uploads:', error);
    } finally {
      setLoading(false);
    }
  }, [authenticatedFetch]);

  // Fetch folders from backend
  const fetchFolders = useCallback(async () => {
    try {
      const response = await authenticatedFetch('/api/folders');

      if (response.ok) {
        const result = await response.json();
        setFolders(result.data || []);
      } else {
        console.error('UploadContext: Failed to fetch folders:', response.status, response.statusText);
      }
    } catch (error) {
      console.error('Error fetching folders:', error);
    }
  }, [authenticatedFetch]);

  // Create folder
  const createFolder = useCallback(async (name: string, parentId?: string): Promise<Folder> => {
    const response = await authenticatedFetch('/api/folders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        parentId,
        contentType: 'mixed',
      }),
    });

    if (!response.ok) {
      const errorData = await response.json();
      throw new Error(errorData.message || 'Failed to create folder');
    }

    const result = await response.json();
    const newFolder = result.data;
    
    setFolders(prev => [...prev, newFolder]);
    
    return newFolder;
  }, [authenticatedFetch]);

  // Delete folder
  const deleteFolder = useCallback(async (folderId: string): Promise<void> => {
    const response = await authenticatedFetch(`/api/folders/${folderId}`, {
      method: 'DELETE',
    });

    if (!response.ok) {
      const errorData = await response.json();
      throw new Error(errorData.message || 'Failed to delete folder');
    }

    setFolders(prev => prev.filter(folder => folder.id !== folderId));
  }, [authenticatedFetch]);

  // Track if initial load has been done
  const hasLoadedRef = React.useRef(false);

  // Load data on mount
  useEffect(() => {
    // Only run once on initial mount
    if (hasLoadedRef.current) return;

    // Load persisted upload jobs
    const stored = localStorage.getItem(UPLOAD_STORAGE_KEY);
    if (stored) {
      try {
        const jobs = JSON.parse(stored);
        setUploadJobs(jobs);
      } catch (error) {
        console.error('Error loading stored upload jobs:', error);
      }
    }

    // Fetch data if authenticatedFetch is available
    if (authenticatedFetch && typeof authenticatedFetch === 'function') {
      hasLoadedRef.current = true;

      // Call fetchUploads inline
      (async () => {
        try {
          setLoading(true);
          const response = await authenticatedFetch('/api/uploads');

          if (response.ok) {
            const result = await response.json();
            setUploads(result.data || []);
          }
        } catch (error) {
          console.error('Error fetching uploads:', error);
        } finally {
          setLoading(false);
        }
      })();

      // Call fetchFolders inline
      (async () => {
        try {
          const response = await authenticatedFetch('/api/folders');

          if (response.ok) {
            const result = await response.json();
            setFolders(result.data || []);
          } else {
            console.error('UploadProvider: Failed to fetch folders:', response.status, response.statusText);
          }
        } catch (error) {
          console.error('Error fetching folders:', error);
        }
      })();
    }
  }, [authenticatedFetch]); // Only depend on authenticatedFetch

  const contextValue: UploadContextType = {
    uploadJobs,
    uploads,
    folders,
    loading,
    addFiles,
    removeUploadJob,
    updateUploadJob,
    retryUpload,
    startUpload,
    cancelUpload,
    fetchUploads,
    fetchFolders,
    createFolder,
    deleteFolder,
    validateFile,
    formatFileSize,
    getFileIcon,
  };

  return (
    <UploadContext.Provider value={contextValue}>
      {children}
    </UploadContext.Provider>
  );
};

export const useUpload = () => {
  const context = useContext(UploadContext);
  if (context === undefined) {
    throw new Error('useUpload must be used within an UploadProvider');
  }
  return context;
};

export default UploadContext;