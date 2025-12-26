import React, { useCallback, useState, useRef } from 'react';
import { Button } from './button';
import { Text } from './text';
import { Heading } from './heading';
import {
  CloudArrowUpIcon,
  ExclamationTriangleIcon,
  CheckCircleIcon,
  DocumentIcon,
  DocumentTextIcon,
  MusicalNoteIcon,
  VideoCameraIcon
} from '@heroicons/react/24/outline';
import clsx from 'clsx';

interface UploadZoneProps {
  onFilesSelected: (files: File[]) => void;
  acceptedFormats?: string[];
  maxFileSize?: number;
  maxFiles?: number;
  disabled?: boolean;
  className?: string;
}

interface FileValidationResult {
  valid: boolean;
  error?: string;
  warnings?: string[];
}

// File format constants
const AUDIO_FORMATS = ['.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a', '.wma'];
const VIDEO_FORMATS = ['.mp4', '.avi', '.mov', '.mkv', '.wmv', '.webm', '.flv', '.m4v'];
const DOCUMENT_FORMATS = ['.pdf', '.docx', '.txt'];
const ALL_FORMATS = [...AUDIO_FORMATS, ...VIDEO_FORMATS, ...DOCUMENT_FORMATS];

// File size limits
const MAX_MEDIA_SIZE = 2 * 1024 * 1024 * 1024; // 2GB for audio/video
const MAX_DOCUMENT_SIZE = 100 * 1024 * 1024; // 100MB for documents

export const UploadZone: React.FC<UploadZoneProps> = ({
  onFilesSelected,
  acceptedFormats = ALL_FORMATS,
  maxFileSize = MAX_MEDIA_SIZE,
  maxFiles = 10,
  disabled = false,
  className
}) => {
  const [dragOver, setDragOver] = useState(false);
  const [dragCount, setDragCount] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Check if extension is a document type
  const isDocumentFormat = useCallback((ext: string): boolean => {
    return DOCUMENT_FORMATS.includes(ext.toLowerCase());
  }, []);

  // Get max file size based on file type
  const getMaxFileSizeForType = useCallback((ext: string): number => {
    return isDocumentFormat(ext) ? MAX_DOCUMENT_SIZE : MAX_MEDIA_SIZE;
  }, [isDocumentFormat]);

  // File validation
  const validateFiles = useCallback((fileList: FileList): { validFiles: File[]; errors: string[] } => {
    const files = Array.from(fileList);
    const validFiles: File[] = [];
    const errors: string[] = [];

    if (files.length > maxFiles) {
      errors.push(`Maximum ${maxFiles} files allowed. Selected: ${files.length}`);
      return { validFiles, errors };
    }

    files.forEach((file, index) => {
      const ext = file.name.toLowerCase().match(/\.[^.]*$/)?.[0];

      if (!ext || !acceptedFormats.includes(ext)) {
        errors.push(`File ${index + 1}: Unsupported format "${ext}". Supported: ${acceptedFormats.join(', ')}`);
        return;
      }

      // Use type-specific file size limits
      const fileSizeLimit = getMaxFileSizeForType(ext);
      if (file.size > fileSizeLimit) {
        const isDocument = isDocumentFormat(ext);
        const limitDisplay = isDocument
          ? `${Math.round(MAX_DOCUMENT_SIZE / (1024 * 1024))}MB`
          : `${Math.round(MAX_MEDIA_SIZE / (1024 * 1024 * 1024))}GB`;
        const fileType = isDocument ? 'documents' : 'media files';
        errors.push(`File ${index + 1}: Too large (${formatFileSize(file.size)}). Maximum for ${fileType}: ${limitDisplay}`);
        return;
      }

      validFiles.push(file);
    });

    return { validFiles, errors };
  }, [acceptedFormats, maxFiles, getMaxFileSizeForType, isDocumentFormat]);

  // Format file size helper
  const formatFileSize = useCallback((bytes: number): string => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  }, []);

  // Get file icon based on extension
  const getFileTypeIcon = useCallback((filename: string) => {
    const ext = filename.toLowerCase().match(/\.[^.]*$/)?.[0];

    if (AUDIO_FORMATS.includes(ext || '')) {
      return <MusicalNoteIcon className="w-8 h-8 text-blue-500" />;
    }
    if (VIDEO_FORMATS.includes(ext || '')) {
      return <VideoCameraIcon className="w-8 h-8 text-green-500" />;
    }
    if (DOCUMENT_FORMATS.includes(ext || '')) {
      return <DocumentTextIcon className="w-8 h-8 text-orange-500" />;
    }
    return <DocumentIcon className="w-8 h-8 text-gray-500" />;
  }, []);

  // Handle drag events
  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragCount(prev => prev + 1);
    if (e.dataTransfer.items && e.dataTransfer.items.length > 0) {
      setDragOver(true);
    }
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragCount(prev => {
      const newCount = prev - 1;
      if (newCount === 0) {
        setDragOver(false);
      }
      return newCount;
    });
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    
    setDragOver(false);
    setDragCount(0);
    
    if (disabled) return;
    
    const files = e.dataTransfer.files;
    if (files.length > 0) {
      const { validFiles, errors } = validateFiles(files);
      
      if (errors.length > 0) {
        // Could show toast notifications here
        console.error('File validation errors:', errors);
        alert('File validation errors:\n' + errors.join('\n'));
        return;
      }
      
      onFilesSelected(validFiles);
    }
  }, [disabled, validateFiles, onFilesSelected]);

  // Handle file input change
  const handleFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      const { validFiles, errors } = validateFiles(files);
      
      if (errors.length > 0) {
        console.error('File validation errors:', errors);
        alert('File validation errors:\n' + errors.join('\n'));
        return;
      }
      
      onFilesSelected(validFiles);
    }
    
    // Reset the input so the same file can be selected again
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }, [validateFiles, onFilesSelected]);

  // Handle click to browse files
  const handleBrowseClick = useCallback(() => {
    if (!disabled && fileInputRef.current) {
      fileInputRef.current.click();
    }
  }, [disabled]);

  return (
    <div className={clsx('relative', className)}>
      {/* Hidden file input */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={acceptedFormats.join(',')}
        onChange={handleFileChange}
        className="hidden"
        disabled={disabled}
      />
      
      {/* Upload zone */}
      <div
        onDragEnter={handleDragEnter}
        onDragLeave={handleDragLeave}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
        className={clsx(
          'relative border-2 border-dashed rounded-lg p-12 text-center transition-colors duration-200 ease-in-out',
          {
            'border-blue-400 bg-blue-50 dark:bg-blue-950/20': dragOver && !disabled,
            'border-gray-300 dark:border-gray-600': !dragOver && !disabled,
            'border-gray-200 bg-gray-50 dark:border-gray-700 dark:bg-gray-800/50 cursor-not-allowed': disabled,
            'hover:border-gray-400 dark:hover:border-gray-500 cursor-pointer': !disabled && !dragOver,
          }
        )}
        role="button"
        tabIndex={disabled ? -1 : 0}
        onClick={handleBrowseClick}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !disabled) {
            e.preventDefault();
            handleBrowseClick();
          }
        }}
      >
        {/* Upload icon and content */}
        <div className="flex flex-col items-center space-y-4">
          <div className={clsx(
            'p-4 rounded-full transition-colors duration-200',
            {
              'bg-blue-100 dark:bg-blue-900/30': dragOver && !disabled,
              'bg-gray-100 dark:bg-gray-800': !dragOver && !disabled,
              'bg-gray-50 dark:bg-gray-700/50': disabled,
            }
          )}>
            <CloudArrowUpIcon className={clsx(
              'w-12 h-12 transition-colors duration-200',
              {
                'text-blue-600 dark:text-blue-400': dragOver && !disabled,
                'text-gray-400 dark:text-gray-500': !dragOver && !disabled,
                'text-gray-300 dark:text-gray-600': disabled,
              }
            )} />
          </div>
          
          <div className="space-y-2">
            <Heading level={3} className={clsx(
              'font-medium transition-colors duration-200',
              {
                'text-blue-700 dark:text-blue-300': dragOver && !disabled,
                'text-gray-900 dark:text-gray-100': !dragOver && !disabled,
                'text-gray-500 dark:text-gray-400': disabled,
              }
            )}>
              {dragOver && !disabled ? 'Drop files here' : 'Upload files for processing'}
            </Heading>

            <Text className={clsx(
              'transition-colors duration-200',
              {
                'text-blue-600 dark:text-blue-400': dragOver && !disabled,
                'text-gray-600 dark:text-gray-400': !dragOver && !disabled,
                'text-gray-400 dark:text-gray-500': disabled,
              }
            )}>
              {!disabled ? (
                <>Drag & drop your audio, video, or document files here, or{' '}
                <span className="font-medium underline">click to browse</span></>
              ) : (
                'Upload disabled'
              )}
            </Text>
          </div>
          
          {!disabled && (
            <Button 
              color="blue" 
              onClick={(e: React.MouseEvent) => {
                e.stopPropagation();
                handleBrowseClick();
              }}
              className="mt-4"
            >
              <CloudArrowUpIcon className="w-5 h-5" />
              Select Files
            </Button>
          )}
        </div>
        
        {/* File format info */}
        {!disabled && (
          <div className="mt-8 pt-6 border-t border-gray-200 dark:border-gray-700">
            <div className="flex flex-wrap justify-center gap-6 text-sm text-gray-500 dark:text-gray-400">
              <div className="flex items-center space-x-2">
                <MusicalNoteIcon className="w-4 h-4 text-blue-500" />
                <span>Audio: MP3, WAV, FLAC, AAC, OGG, M4A, WMA</span>
              </div>
              <div className="flex items-center space-x-2">
                <VideoCameraIcon className="w-4 h-4 text-green-500" />
                <span>Video: MP4, AVI, MOV, MKV, WMV, WEBM, FLV, M4V</span>
              </div>
              <div className="flex items-center space-x-2">
                <DocumentTextIcon className="w-4 h-4 text-orange-500" />
                <span>Documents: PDF, DOCX, TXT</span>
              </div>
            </div>
            <Text className="mt-2 text-xs text-gray-400 dark:text-gray-500">
              Maximum file size: {Math.round(MAX_MEDIA_SIZE / (1024 * 1024 * 1024))}GB for media, {Math.round(MAX_DOCUMENT_SIZE / (1024 * 1024))}MB for documents •
              Up to {maxFiles} files at once
            </Text>
          </div>
        )}
      </div>
    </div>
  );
};

export default UploadZone;