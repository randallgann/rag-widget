import React, { useState, useCallback } from 'react';
import { Button } from './button';
import { Text } from './text';
import { Heading } from './heading';
import { Input } from './input';
import { Select } from './select';
import { Textarea } from './textarea';
import { Badge } from './badge';
import { Dialog, DialogActions, DialogBody, DialogDescription, DialogTitle } from './dialog';
import { Field, Label } from './fieldset';
import {
  CloudArrowUpIcon,
  DocumentIcon,
  DocumentTextIcon,
  MusicalNoteIcon,
  VideoCameraIcon,
  PlayIcon,
  PauseIcon,
  XMarkIcon,
  ArrowPathIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CheckCircleIcon,
  ExclamationCircleIcon,
  ClockIcon
} from '@heroicons/react/24/outline';
import { UploadJob, UploadFile, Folder } from '../contexts/UploadContext';

interface UploadProgressProps {
  uploadJobs: UploadJob[];
  onStartUpload: (jobId: string, metadata: UploadFile) => Promise<void>;
  onCancelUpload: (jobId: string) => void;
  onRetryUpload: (jobId: string) => void;
  onRemoveJob: (jobId: string) => void;
  onUpdateJob: (jobId: string, updates: Partial<UploadJob>) => void;
  formatFileSize: (bytes: number) => string;
  getFileIcon: (filename: string) => string;
  getFileForJob: (jobId: string) => File | undefined;
  folders?: Folder[];
  selectedFolderId?: string;
}

interface UploadMetadata {
  title: string;
  description: string;
  language: string;
  modelType: 'fast' | 'accurate';
  speakerDiarization: boolean;
  folderId?: string;
}

export const UploadProgress: React.FC<UploadProgressProps> = ({
  uploadJobs,
  onStartUpload,
  onCancelUpload,
  onRetryUpload,
  onRemoveJob,
  onUpdateJob: _onUpdateJob,
  formatFileSize,
  getFileIcon: _getFileIcon,
  getFileForJob,
  folders = [],
  selectedFolderId
}) => {
  const [expandedJobs, setExpandedJobs] = useState<Set<string>>(new Set());
  const [metadataDialogJob, setMetadataDialogJob] = useState<string | null>(null);
  const [metadata, setMetadata] = useState<Record<string, UploadMetadata>>({});
  const [errorDialog, setErrorDialog] = useState<{ open: boolean; jobId: string; message: string }>({
    open: false,
    jobId: '',
    message: ''
  });

  // File format constants
  const audioFormats = ['.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a', '.wma'];
  const videoFormats = ['.mp4', '.avi', '.mov', '.mkv', '.wmv', '.webm', '.flv', '.m4v'];
  const documentFormats = ['.pdf', '.docx', '.txt'];

  // Check if file is a document type
  const isDocumentFile = useCallback((filename: string): boolean => {
    const ext = filename.toLowerCase().match(/\.[^.]*$/)?.[0];
    return documentFormats.includes(ext || '');
  }, []);

  // Get file type icon component
  const getFileIconComponent = useCallback((filename: string) => {
    const ext = filename.toLowerCase().match(/\.[^.]*$/)?.[0];

    if (audioFormats.includes(ext || '')) {
      return <MusicalNoteIcon className="w-5 h-5 text-blue-500" />;
    }
    if (videoFormats.includes(ext || '')) {
      return <VideoCameraIcon className="w-5 h-5 text-green-500" />;
    }
    if (documentFormats.includes(ext || '')) {
      return <DocumentTextIcon className="w-5 h-5 text-orange-500" />;
    }
    return <DocumentIcon className="w-5 h-5 text-gray-500" />;
  }, []);

  // Get processing stage display text
  const getProcessingStageDisplay = useCallback((stage: string | undefined, filename: string): string => {
    if (!stage) return '';

    const isDocument = isDocumentFile(filename);

    // Map processing stages to user-friendly text
    const stageMap: Record<string, string> = {
      // Document processing stages
      'downloading': 'Downloading file...',
      'extracting': isDocument ? 'Extracting text...' : 'Extracting audio...',
      'chunking': isDocument ? 'Analyzing content...' : 'Processing audio...',
      'preparing': 'Preparing segments...',
      'importing': 'Importing to knowledge base...',
      'memory_import': 'Importing to knowledge base...',
      'generating_embeddings': 'Generating embeddings...',
      'completed': 'Completed',
      'failed': 'Failed',
      // Audio/Video processing stages
      'transcribing': 'Transcribing audio...',
      'Initializing': 'Initializing...',
    };

    return stageMap[stage] || stage;
  }, [isDocumentFile]);

  // Toggle job expansion
  const toggleJobExpansion = useCallback((jobId: string) => {
    setExpandedJobs(prev => {
      const newSet = new Set(prev);
      if (newSet.has(jobId)) {
        newSet.delete(jobId);
      } else {
        newSet.add(jobId);
      }
      return newSet;
    });
  }, []);

  // Get status color
  const getStatusColor = useCallback((status: string) => {
    switch (status) {
      case 'completed':
        return 'green';
      case 'failed':
        return 'red';
      case 'processing':
      case 'uploading':
        return 'blue';
      case 'pending':
        return 'zinc';
      default:
        return 'zinc';
    }
  }, []);

  // Get status icon
  const getStatusIcon = useCallback((job: UploadJob) => {
    if (job.uploadStatus === 'failed' || job.processingStatus === 'failed') {
      return <ExclamationCircleIcon className="w-5 h-5 text-red-500" />;
    }
    if (job.processingStatus === 'completed') {
      return <CheckCircleIcon className="w-5 h-5 text-green-500" />;
    }
    if (job.uploadStatus === 'uploading' || job.processingStatus === 'processing') {
      return <ClockIcon className="w-5 h-5 text-blue-500 animate-pulse" />;
    }
    return <CloudArrowUpIcon className="w-5 h-5 text-gray-400" />;
  }, []);

  // Calculate overall progress
  const calculateOverallProgress = useCallback((job: UploadJob) => {
    if (job.processingStatus === 'completed') return 100;
    if (job.uploadStatus === 'failed' || job.processingStatus === 'failed') return 0;
    
    // Weight: 40% upload, 60% processing
    const uploadWeight = 0.4;
    const processingWeight = 0.6;
    
    const uploadProgress = job.uploadProgress || 0;
    const processingProgress = job.processingProgress || 0;
    
    if (job.uploadStatus === 'uploaded') {
      return uploadWeight * 100 + processingWeight * processingProgress;
    }
    
    return uploadWeight * uploadProgress;
  }, []);

  // Format time
  const formatTime = useCallback((date: Date | undefined) => {
    if (!date) return '';
    return new Date(date).toLocaleTimeString('en-US', { 
      hour: '2-digit', 
      minute: '2-digit' 
    });
  }, []);

  // Handle error dialog close and optionally remove the stale job
  const handleErrorDialogClose = useCallback((removeJob: boolean = false) => {
    if (removeJob && errorDialog.jobId) {
      onRemoveJob(errorDialog.jobId);
    }
    setErrorDialog({ open: false, jobId: '', message: '' });
  }, [errorDialog.jobId, onRemoveJob]);

  // Handle metadata submission
  const handleMetadataSubmit = useCallback(async (jobId: string) => {
    const job = uploadJobs.find(j => j.id === jobId);

    if (!job) return;

    // Get the actual File object from the context
    const file = getFileForJob(jobId);
    if (!file) {
      console.error('File not found for job:', jobId);
      // Close the metadata dialog and show error dialog
      setMetadataDialogJob(null);
      setErrorDialog({
        open: true,
        jobId: jobId,
        message: `The file "${job.filename}" is no longer available. This can happen if you refreshed the page after selecting files. Please remove this entry and re-select the file.`
      });
      return;
    }

    // Get metadata with defaults if not explicitly set
    const jobMetadata = metadata[jobId] || {};

    const uploadFile: UploadFile = {
      id: jobId,
      file: file,
      title: jobMetadata.title || job.filename,
      description: jobMetadata.description,
      language: jobMetadata.language || 'en',
      modelType: jobMetadata.modelType || 'fast',
      speakerDiarization: jobMetadata.speakerDiarization || false,
      folderId: jobMetadata.folderId || selectedFolderId
    };

    await onStartUpload(jobId, uploadFile);
    setMetadataDialogJob(null);
  }, [uploadJobs, metadata, onStartUpload, getFileForJob, selectedFolderId]);

  if (uploadJobs.length === 0) {
    return null;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between mb-4">
        <Heading level={3}>Upload Queue ({uploadJobs.length})</Heading>
        <div className="flex items-center space-x-2">
          <Badge color={uploadJobs.filter(j => j.uploadStatus === 'uploading' || j.processingStatus === 'processing').length > 0 ? 'blue' : 'zinc'}>
            {uploadJobs.filter(j => j.uploadStatus === 'uploading' || j.processingStatus === 'processing').length} Active
          </Badge>
          <Badge color="green">
            {uploadJobs.filter(j => j.processingStatus === 'completed').length} Completed
          </Badge>
          {uploadJobs.filter(j => j.uploadStatus === 'failed' || j.processingStatus === 'failed').length > 0 && (
            <Badge color="red">
              {uploadJobs.filter(j => j.uploadStatus === 'failed' || j.processingStatus === 'failed').length} Failed
            </Badge>
          )}
        </div>
      </div>

      <div className="space-y-3">
        {uploadJobs.map((job) => {
          const isExpanded = expandedJobs.has(job.id);
          const overallProgress = calculateOverallProgress(job);
          const _jobMeta = metadata[job.id] || {
            title: job.filename,
            description: '',
            language: 'en',
            modelType: 'fast' as const,
            speakerDiarization: false
          };

          return (
            <div
              key={job.id}
              className="bg-white dark:bg-zinc-800 border border-gray-200 dark:border-zinc-700 rounded-lg shadow-sm overflow-hidden"
            >
              {/* Main Row */}
              <div className="p-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center space-x-3 flex-1">
                    <button
                      onClick={() => toggleJobExpansion(job.id)}
                      className="p-1 hover:bg-gray-100 dark:hover:bg-zinc-700 rounded transition-colors"
                    >
                      {isExpanded ? (
                        <ChevronDownIcon className="w-4 h-4 text-gray-500" />
                      ) : (
                        <ChevronRightIcon className="w-4 h-4 text-gray-500" />
                      )}
                    </button>
                    
                    <div className="flex-shrink-0">
                      {getFileIconComponent(job.filename)}
                    </div>
                    
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center space-x-2">
                        <Text className="font-medium truncate">{job.filename}</Text>
                        <Badge color={getStatusColor(job.uploadStatus === 'uploaded' ? job.processingStatus : job.uploadStatus)}>
                          {job.uploadStatus === 'uploaded' ? job.processingStatus : job.uploadStatus}
                        </Badge>
                      </div>
                      <Text className="text-sm text-gray-500 dark:text-gray-400">
                        {formatFileSize(job.fileSize)}
                        {job.processingStage && ` • ${getProcessingStageDisplay(job.processingStage, job.filename)}`}
                        {job.uploadError && ` • Error: ${job.uploadError}`}
                        {job.processingError && ` • Error: ${job.processingError}`}
                      </Text>
                    </div>
                  </div>
                  
                  <div className="flex items-center space-x-2 ml-4">
                    {/* Progress Bar */}
                    {(job.uploadStatus === 'uploading' || job.processingStatus === 'processing') && (
                      <div className="w-32">
                        <div className="flex items-center space-x-2">
                          <div className="flex-1 bg-gray-200 dark:bg-gray-700 rounded-full h-2 overflow-hidden">
                            <div 
                              className="bg-blue-600 h-2 rounded-full transition-all duration-300" 
                              style={{ width: `${overallProgress}%` }}
                            />
                          </div>
                          <Text className="text-xs text-gray-500 w-10 text-right">
                            {Math.round(overallProgress)}%
                          </Text>
                        </div>
                      </div>
                    )}
                    
                    {/* Status Icon */}
                    {getStatusIcon(job)}
                    
                    {/* Actions */}
                    <div className="flex items-center space-x-1">
                      {job.uploadStatus === 'pending' && (
                        <Button
                          plain
                          onClick={() => setMetadataDialogJob(job.id)}
                          className="p-1"
                        >
                          <PlayIcon className="w-4 h-4" />
                        </Button>
                      )}
                      
                      {(job.uploadStatus === 'uploading' || job.processingStatus === 'processing') && (
                        <Button
                          plain
                          onClick={() => onCancelUpload(job.id)}
                          className="p-1"
                        >
                          <PauseIcon className="w-4 h-4" />
                        </Button>
                      )}
                      
                      {(job.uploadStatus === 'failed' || job.processingStatus === 'failed') && (
                        <Button
                          plain
                          onClick={() => onRetryUpload(job.id)}
                          className="p-1"
                        >
                          <ArrowPathIcon className="w-4 h-4" />
                        </Button>
                      )}
                      
                      <Button
                        plain
                        onClick={() => onRemoveJob(job.id)}
                        className="p-1"
                      >
                        <XMarkIcon className="w-4 h-4" />
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
              
              {/* Expanded Details */}
              {isExpanded && (
                <div className="px-4 pb-4 pt-0 border-t border-gray-200 dark:border-zinc-700">
                  <div className="mt-4 grid grid-cols-2 gap-4 text-sm">
                    <div>
                      <Text className="text-gray-500 dark:text-gray-400">Upload Status</Text>
                      <Text className="font-medium">{job.uploadStatus}</Text>
                      {job.uploadCompletedAt && (
                        <Text className="text-xs text-gray-400">
                          Completed at {formatTime(job.uploadCompletedAt)}
                        </Text>
                      )}
                    </div>
                    
                    <div>
                      <Text className="text-gray-500 dark:text-gray-400">Processing Status</Text>
                      <Text className="font-medium">{job.processingStatus}</Text>
                      {job.processingCompletedAt && (
                        <Text className="text-xs text-gray-400">
                          Completed at {formatTime(job.processingCompletedAt)}
                        </Text>
                      )}
                    </div>
                    
                    {job.processingStage && (
                      <div>
                        <Text className="text-gray-500 dark:text-gray-400">Current Stage</Text>
                        <Text className="font-medium">{getProcessingStageDisplay(job.processingStage, job.filename)}</Text>
                      </div>
                    )}
                    
                    {job.estimatedCompletion && (
                      <div>
                        <Text className="text-gray-500 dark:text-gray-400">Estimated Completion</Text>
                        <Text className="font-medium">{formatTime(job.estimatedCompletion)}</Text>
                      </div>
                    )}
                    
                    {job.transcriptPath && (
                      <div className="col-span-2">
                        <Text className="text-gray-500 dark:text-gray-400">Transcript</Text>
                        <Text className="font-medium text-blue-600 dark:text-blue-400 underline cursor-pointer">
                          View Transcript
                        </Text>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Metadata Dialog */}
      {metadataDialogJob && (
        <Dialog open={true} onClose={() => setMetadataDialogJob(null)}>
          <DialogTitle>Upload Settings</DialogTitle>
          <DialogDescription>
            Configure processing settings for your file
          </DialogDescription>
          <DialogBody>
            <div className="space-y-4">
              <Field>
                <Label>Title</Label>
                <Input
                  value={metadata[metadataDialogJob]?.title || uploadJobs.find(j => j.id === metadataDialogJob)?.filename || ''}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setMetadata(prev => ({
                    ...prev,
                    [metadataDialogJob]: {
                      ...prev[metadataDialogJob],
                      title: e.target.value
                    }
                  }))}
                  placeholder="Enter a title for this file"
                />
              </Field>

              <Field>
                <Label>Description (optional)</Label>
                <Textarea
                  value={metadata[metadataDialogJob]?.description || ''}
                  onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setMetadata(prev => ({
                    ...prev,
                    [metadataDialogJob]: {
                      ...prev[metadataDialogJob],
                      description: e.target.value
                    }
                  }))}
                  placeholder="Add a description"
                  rows={3}
                />
              </Field>

              <Field>
                <Label>Language</Label>
                <Select
                  value={metadata[metadataDialogJob]?.language || 'en'}
                  onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setMetadata(prev => ({
                    ...prev,
                    [metadataDialogJob]: {
                      ...prev[metadataDialogJob],
                      language: e.target.value
                    }
                  }))}
                >
                  <option value="en">English</option>
                  <option value="es">Spanish</option>
                  <option value="fr">French</option>
                  <option value="de">German</option>
                  <option value="ja">Japanese</option>
                  <option value="ko">Korean</option>
                  <option value="zh">Chinese</option>
                </Select>
              </Field>

              {/* Issue #43: documents only for now; the model choice applies to audio and video (#44). */}
              {!isDocumentFile(uploadJobs.find(j => j.id === metadataDialogJob)?.filename || '') && (
                <Field>
                  <Label>Transcription Model</Label>
                  <Select
                    value={metadata[metadataDialogJob]?.modelType || 'fast'}
                    onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setMetadata(prev => ({
                      ...prev,
                      [metadataDialogJob]: {
                        ...prev[metadataDialogJob],
                        modelType: e.target.value as 'fast' | 'accurate'
                      }
                    }))}
                  >
                    <option value="fast">Fast (Lower cost, faster processing)</option>
                    <option value="accurate">Accurate (Higher quality, slower)</option>
                  </Select>
                </Field>
              )}

              <Field>
                <Label>Collection</Label>
                <Select
                  value={metadata[metadataDialogJob]?.folderId || selectedFolderId || ''}
                  onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setMetadata(prev => ({
                    ...prev,
                    [metadataDialogJob]: {
                      ...prev[metadataDialogJob],
                      folderId: e.target.value || undefined
                    }
                  }))}
                >
                  <option value="">No collection (default)</option>
                  {folders.map(folder => (
                    <option key={folder.id} value={folder.id}>
                      {folder.name}
                    </option>
                  ))}
                </Select>
                <Text className="text-xs text-gray-500 mt-1">
                  Choose a collection to organize this document
                </Text>
              </Field>
            </div>
          </DialogBody>
          <DialogActions>
            <Button plain onClick={() => setMetadataDialogJob(null)}>
              Cancel
            </Button>
            <Button color="blue" onClick={() => handleMetadataSubmit(metadataDialogJob)}>
              Start Upload
            </Button>
          </DialogActions>
        </Dialog>
      )}

      {/* Error Dialog for stale/missing files */}
      <Dialog open={errorDialog.open} onClose={() => handleErrorDialogClose(false)}>
        <DialogTitle>
          <div className="flex items-center space-x-2">
            <ExclamationCircleIcon className="w-6 h-6 text-red-500" />
            <span>File Not Available</span>
          </div>
        </DialogTitle>
        <DialogDescription>
          {errorDialog.message}
        </DialogDescription>
        <DialogActions>
          <Button plain onClick={() => handleErrorDialogClose(false)}>
            Keep Entry
          </Button>
          <Button color="red" onClick={() => handleErrorDialogClose(true)}>
            Remove Entry
          </Button>
        </DialogActions>
      </Dialog>
    </div>
  );
};

export default UploadProgress;