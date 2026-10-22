import React, { createContext, useContext, useState, useEffect, ReactNode, useCallback } from 'react';

// Storage key for localStorage
const UPLOAD_STORAGE_KEY = 'rag-widget-uploads';

// File formats. Issue #43: documents only for now (the server's list, uploadLimits.DOCUMENT_EXTENSIONS;
// a test pins them equal). Audio and video are recognised only to say "coming soon" and for icons.
export const SUPPORTED_AUDIO_FORMATS = ['.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a', '.wma'];
export const SUPPORTED_VIDEO_FORMATS = ['.mp4', '.avi', '.mov', '.mkv', '.wmv', '.webm', '.flv', '.m4v'];
export const SUPPORTED_DOCUMENT_FORMATS = ['.pdf', '.docx', '.txt'];
export const SUPPORTED_FORMATS = [...SUPPORTED_DOCUMENT_FORMATS];
export const MEDIA_UPLOAD_UNAVAILABLE_MESSAGE = 'Audio and video upload is coming soon. You can upload PDF, DOCX or TXT files.';

// File size limits. Issue #38: the server's caps come from GET /api/config (uploadLimits); these
// are only the defaults shown while that loads (they match the server's defaults).
export const MAX_MEDIA_FILE_SIZE = 100 * 1024 * 1024; // 100MB for audio/video
export const MAX_DOCUMENT_FILE_SIZE = 100 * 1024 * 1024; // 100MB for documents
export const MAX_FILE_SIZE = MAX_MEDIA_FILE_SIZE; // Default to max media size for backwards compatibility
export const MAX_DURATION_SECONDS = 4 * 60 * 60; // 4 hours

export interface UploadLimits {
  maxMediaBytes: number;
  maxDocumentBytes: number;
}

const DEFAULT_UPLOAD_LIMITS: UploadLimits = { maxMediaBytes: MAX_MEDIA_FILE_SIZE, maxDocumentBytes: MAX_DOCUMENT_FILE_SIZE };

// One /api/config read per page load, shared by every component that shows or checks a cap.
let uploadLimitsRequest: Promise<UploadLimits> | null = null;

function loadUploadLimits(): Promise<UploadLimits> {
  if (!uploadLimitsRequest) {
    // Started inside a promise so a fetch that throws (or is missing) still falls back to the defaults.
    uploadLimitsRequest = Promise.resolve()
      .then(() => fetch('/api/config'))
      .then(res => (res.ok ? res.json() : null))
      .then(body => {
        const limits = body?.data?.uploadLimits;
        return limits && limits.maxMediaBytes > 0 && limits.maxDocumentBytes > 0
          ? { maxMediaBytes: Number(limits.maxMediaBytes), maxDocumentBytes: Number(limits.maxDocumentBytes) }
          : DEFAULT_UPLOAD_LIMITS;
      })
      .catch(() => {
        uploadLimitsRequest = null; // try again next time
        return DEFAULT_UPLOAD_LIMITS;
      });
  }
  return uploadLimitsRequest;
}

/** The upload caps the server enforces (the defaults until /api/config answers). */
export function useUploadLimits(): UploadLimits {
  const [limits, setLimits] = useState<UploadLimits>(DEFAULT_UPLOAD_LIMITS);
  useEffect(() => {
    let active = true;
    loadUploadLimits().then(loaded => {
      if (active) setLimits(loaded);
    });
    return () => {
      active = false;
    };
  }, []);
  return limits;
}

/** "100 MB", "1.5 GB", "64 KB": the same text as the server's messages. */
export function formatUploadLimit(bytes: number): string {
  const mb = 1024 * 1024;
  if (bytes >= 1024 * mb) {
    const gb = bytes / (1024 * mb);
    return `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`;
  }
  if (bytes >= mb) return `${Math.round(bytes / mb)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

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

/** POST /api/uploads/:id/quote (Issue #34 P3-R6): the binding price of processing a media upload. */
export interface UploadQuote {
  quote_id: string | null;
  free: boolean;
  quality: 'standard' | 'whisper' | null;
  duration_seconds: number | null;
  billed_minutes: number;
  price_usd_micros: number;
  balance_usd_micros: number;
  sufficient_funds: boolean;
}

/** A media upload waiting for its price to be confirmed (the upload page shows the dialog). */
export interface PendingUploadPrice {
  jobId: string;
  uploadId: string;
  title: string;
  metadata: UploadFile;
  quote: UploadQuote | null;
  notice: string | null;
  confirming: boolean;
}

interface UploadContextType {
  // Issue #34 P3-R6: media processing is paid; its price is confirmed first
  pendingPrice: PendingUploadPrice | null;
  confirmPendingPrice: () => Promise<void>;
  cancelPendingPrice: () => void;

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
  getFileForJob: (jobId: string) => File | undefined;
}

const UploadContext = createContext<UploadContextType | undefined>(undefined);

interface UploadProviderProps {
  children: ReactNode;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  // The provider wraps the whole app, so it mounts BEFORE auth finishes. These let the
  // initial /api/uploads + /api/folders fetches wait for a token instead of firing token-less
  // and getting 401s on every page load (issue #73).
  isAuthenticated?: boolean;
  hasAccessToken?: boolean;
}

export const UploadProvider: React.FC<UploadProviderProps> = ({
  children,
  authenticatedFetch,
  isAuthenticated = false,
  hasAccessToken = false
}) => {
  const [uploadJobs, setUploadJobs] = useState<UploadJob[]>([]);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [loading, setLoading] = useState(false);

  // Store File objects separately (can't be serialized to localStorage)
  const fileMapRef = React.useRef<Map<string, File>>(new Map());
  const uploadLimits = useUploadLimits();

  // Check if extension is a document type
  const isDocumentFormat = useCallback((ext: string): boolean => {
    return SUPPORTED_DOCUMENT_FORMATS.includes(ext.toLowerCase());
  }, []);

  // File validation function
  const validateFile = useCallback((file: File): FileValidationResult => {
    const ext = file.name.toLowerCase().match(/\.[^.]*$/)?.[0];

    if (ext && (SUPPORTED_AUDIO_FORMATS.includes(ext) || SUPPORTED_VIDEO_FORMATS.includes(ext))) {
      return { valid: false, error: MEDIA_UPLOAD_UNAVAILABLE_MESSAGE };
    }
    if (!ext || !SUPPORTED_FORMATS.includes(ext)) {
      return {
        valid: false,
        error: `Unsupported file format. Supported formats: ${SUPPORTED_FORMATS.join(', ')}`
      };
    }

    // Use type-specific file size limits (the server's, Issue #38)
    const maxSize = isDocumentFormat(ext) ? uploadLimits.maxDocumentBytes : uploadLimits.maxMediaBytes;
    if (file.size > maxSize) {
      const fileType = isDocumentFormat(ext) ? 'documents' : 'media files';
      return {
        valid: false,
        error: `File size exceeds maximum limit of ${formatUploadLimit(maxSize)} for ${fileType}`
      };
    }

    const warnings: string[] = [];

    // Add warnings for large files
    if (file.size > 500 * 1024 * 1024) { // 500MB
      warnings.push('Large file detected. Upload may take several minutes.');
    }

    return { valid: true, warnings };
  }, [isDocumentFormat, uploadLimits]);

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
    if (SUPPORTED_DOCUMENT_FORMATS.includes(ext || '')) return '📄';
    return '📁';
  }, []);

  // Add files to upload queue
  const addFiles = useCallback((files: File[], _metadata?: Partial<UploadFile>) => {
    const newJobs: UploadJob[] = files.map(file => {
      const validation = validateFile(file);
      const jobId = `upload_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

      // Store the actual File object in the map
      fileMapRef.current.set(jobId, file);

      return {
        id: jobId,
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

    // Store in localStorage for persistence (without File objects)
    localStorage.setItem(UPLOAD_STORAGE_KEY, JSON.stringify([...uploadJobs, ...newJobs]));
  }, [uploadJobs, validateFile]);

  // Get File object for a job
  const getFileForJob = useCallback((jobId: string): File | undefined => {
    return fileMapRef.current.get(jobId);
  }, []);

  // Remove upload job
  const removeUploadJob = useCallback((jobId: string) => {
    // Remove from file map
    fileMapRef.current.delete(jobId);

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

      // Start processing: documents at once (free); media after its price is confirmed
      await startProcessing(result.data.id, metadata, jobId);
      
      // Refresh uploads list
      await fetchUploads();
      
    } catch (error: any) {
      updateUploadJob(jobId, {
        uploadStatus: 'failed',
        uploadError: error.message,
      });
    }
  }, [uploadJobs, updateUploadJob, authenticatedFetch]);

  // Issue #34 P3-R6: media processing is charged by length, so it waits for a confirmed price.
  const [pendingPrice, setPendingPrice] = useState<PendingUploadPrice | null>(null);

  const sendProcess = useCallback(async (uploadId: string, metadata: UploadFile, quoteId: string | null) => {
    return authenticatedFetch(`/api/uploads/${uploadId}/process`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        modelType: metadata.modelType || 'fast',
        speakerDiarization: metadata.speakerDiarization || false,
        customVocabulary: metadata.customVocabulary || [],
        ...(quoteId ? { quote_id: quoteId } : {}),
      }),
    });
  }, [authenticatedFetch]);

  // Start processing: price it first; a document is free and starts at once
  const startProcessing = useCallback(async (uploadId: string, metadata: UploadFile, jobId: string) => {
    try {
      const quoteResponse = await authenticatedFetch(`/api/uploads/${uploadId}/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelType: metadata.modelType || 'fast' }),
      });
      const quoteBody = await quoteResponse.json().catch(() => ({}));
      if (!quoteResponse.ok) {
        // 422: the length couldn't be read, so it can't be priced or processed
        updateUploadJob(jobId, { processingStatus: 'failed', processingError: quoteBody.message || 'Could not price this file.' });
        return;
      }
      const quote = quoteBody.data as UploadQuote;
      if (quote.free) {
        const response = await sendProcess(uploadId, metadata, null);
        if (!response.ok) {
          throw new Error('Failed to start processing');
        }
        return;
      }
      updateUploadJob(jobId, { processingStatus: 'pending' });
      setPendingPrice({
        jobId, uploadId, title: metadata.title, metadata, quote,
        notice: quote.quote_id ? null : 'Pricing is unavailable right now. Nothing was charged; try again in a moment.',
        confirming: false,
      });
    } catch (error) {
      console.error('Error starting processing:', error);
    }
  }, [authenticatedFetch, sendProcess, updateUploadJob]);

  const confirmPendingPrice = useCallback(async () => {
    const pending = pendingPrice;
    if (!pending?.quote?.quote_id) return;
    setPendingPrice({ ...pending, confirming: true });
    try {
      const response = await sendProcess(pending.uploadId, pending.metadata, pending.quote.quote_id);
      const body = await response.json().catch(() => ({}));
      if (response.ok) {
        updateUploadJob(pending.jobId, { processingStatus: 'processing' });
        setPendingPrice(null);
        return;
      }
      if ((response.status === 409 || response.status === 402) && body.data?.quote) {
        // Nothing was charged: show the fresh price (409) or the short balance (402)
        setPendingPrice({ ...pending, quote: body.data.quote as UploadQuote, notice: body.message ?? null, confirming: false });
        return;
      }
      setPendingPrice({ ...pending, notice: body.message || 'Could not start processing. Nothing was charged.', confirming: false });
    } catch (error) {
      console.error('Error starting processing:', error);
      setPendingPrice({ ...pending, notice: 'Could not start processing. Nothing was charged.', confirming: false });
    }
  }, [pendingPrice, sendProcess, updateUploadJob]);

  const cancelPendingPrice = useCallback(() => {
    if (pendingPrice) {
      updateUploadJob(pendingPrice.jobId, {
        processingStatus: 'failed',
        processingError: 'Not processed: the price was not confirmed. Nothing was charged.',
      });
    }
    setPendingPrice(null);
  }, [pendingPrice, updateUploadJob]);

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

  // Listen for WebSocket upload status updates (dispatched from VideoProcessingContext)
  useEffect(() => {
    const handleUploadStatusUpdate = (event: CustomEvent) => {
      const { uploadId, processingStatus, processingProgress, processingStage, processingError, type } = event.detail;

      console.log(`UploadContext received status update for ${uploadId}:`, event.detail);

      // Find and update the corresponding upload job
      setUploadJobs(prev => {
        // Find the job that has this uploadId
        const jobIndex = prev.findIndex(job => job.uploadId === uploadId);
        if (jobIndex === -1) {
          console.log(`Upload job not found for uploadId: ${uploadId}`);
          return prev;
        }

        const job = prev[jobIndex];
        const updated = [...prev];

        // Map the status to our job status
        const _uploadStatus = job.uploadStatus;
        let jobProcessingStatus = job.processingStatus;

        if (processingStatus === 'completed' || type === 'document_imported') {
          jobProcessingStatus = 'completed';
        } else if (processingStatus === 'failed' || type === 'document_import_error') {
          jobProcessingStatus = 'failed';
        } else if (processingStatus === 'processing') {
          jobProcessingStatus = 'processing';
        }

        updated[jobIndex] = {
          ...job,
          processingProgress: processingProgress || job.processingProgress,
          processingStatus: jobProcessingStatus,
          processingStage: processingStage || job.processingStage,
          processingError: processingError,
          processingCompletedAt: jobProcessingStatus === 'completed' ? new Date() : job.processingCompletedAt
        };

        console.log(`Updated upload job ${job.id} (uploadId: ${uploadId}) - progress: ${updated[jobIndex].processingProgress}%, status: ${jobProcessingStatus}`);

        // Persist to localStorage
        localStorage.setItem(UPLOAD_STORAGE_KEY, JSON.stringify(updated));

        return updated;
      });
    };

    // Add event listener
    window.addEventListener('uploadStatusUpdate', handleUploadStatusUpdate as EventListener);

    // Cleanup
    return () => {
      window.removeEventListener('uploadStatusUpdate', handleUploadStatusUpdate as EventListener);
    };
  }, []);

  // Load data on mount
  useEffect(() => {
    // Only run once on initial mount
    if (hasLoadedRef.current) return;

    // Load persisted upload jobs, filtering out stale entries
    const stored = localStorage.getItem(UPLOAD_STORAGE_KEY);
    if (stored) {
      try {
        const jobs: UploadJob[] = JSON.parse(stored);
        // Filter out stale jobs that:
        // 1. Don't have an uploadId (never uploaded to backend) AND
        // 2. Are still in 'pending' status (File object was lost on page refresh)
        // Keep jobs that are uploaded/processing/completed/failed as they're tracked server-side
        const validJobs = jobs.filter(job => {
          // Keep jobs that have been uploaded to the backend
          if (job.uploadId) {
            return true;
          }
          // Remove pending jobs without uploadId - they're stale (File object lost)
          if (job.uploadStatus === 'pending') {
            console.log(`Removing stale upload job from localStorage: ${job.id} (${job.filename})`);
            return false;
          }
          // Keep failed jobs so user can see the error
          return true;
        });

        // Update localStorage if we removed any stale jobs
        if (validJobs.length !== jobs.length) {
          localStorage.setItem(UPLOAD_STORAGE_KEY, JSON.stringify(validJobs));
          console.log(`Cleaned up ${jobs.length - validJobs.length} stale upload jobs from localStorage`);
        }

        setUploadJobs(validJobs);
      } catch (error) {
        console.error('Error loading stored upload jobs:', error);
      }
    }

    hasLoadedRef.current = true;
  }, []); // localStorage restore only — runs once on mount, needs no auth

  // Initial server fetch. Kept SEPARATE from the localStorage restore above and gated on auth:
  // the provider mounts app-wide before login completes, so firing these on bare mount produced
  // token-less requests and a 401 on every page load (issue #73). Waits for a token, then fetches
  // once. hasFetchedRef prevents a re-fetch when authState re-renders after the first success.
  const hasFetchedRef = React.useRef(false);
  useEffect(() => {
    if (hasFetchedRef.current) return;
    if (!isAuthenticated || !hasAccessToken) return;
    if (typeof authenticatedFetch !== 'function') return;

    hasFetchedRef.current = true;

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
  }, [authenticatedFetch, isAuthenticated, hasAccessToken]);

  const contextValue: UploadContextType = {
    pendingPrice,
    confirmPendingPrice,
    cancelPendingPrice,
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
    getFileForJob,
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