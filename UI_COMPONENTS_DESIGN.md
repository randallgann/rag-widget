# Upload & Transcribe UI Components - Frontend Design Document

## Table of Contents
1. [Overview](#overview)
2. [API Integration Guide](#api-integration-guide)
3. [Component Architecture](#component-architecture)
4. [Component Specifications](#component-specifications)
5. [Navigation & Routing](#navigation--routing)
6. [State Management](#state-management)
7. [Styling Guidelines](#styling-guidelines)
8. [Error Handling](#error-handling)
9. [Testing Requirements](#testing-requirements)
10. [Implementation Timeline](#implementation-timeline)

---

## Overview

This document provides comprehensive specifications for implementing the Upload & Transcribe UI components that work alongside the existing YouTube functionality. The goal is to create a seamless dual-source experience where users can process both YouTube videos and uploaded files through a unified interface.

### Key Principles
- **Dual Source Support**: Maintain existing YouTube functionality while adding upload capabilities
- **Unified Experience**: Consistent UI patterns between YouTube and upload features
- **Progressive Enhancement**: Upload features enhance rather than replace existing functionality
- **Responsive Design**: Mobile-friendly upload interface with touch support

---

## API Integration Guide

### Base URLs and Authentication

```typescript
// All API calls require authentication
const apiBase = '/api';
const authHeaders = {
  'Authorization': `Bearer ${userToken}`, // Auth0 token
  'Content-Type': 'application/json'
};

// For file uploads, use FormData (don't set Content-Type header)
const uploadHeaders = {
  'Authorization': `Bearer ${userToken}`
  // Content-Type will be set automatically by browser for FormData
};
```

### Core API Endpoints

#### 1. Upload API (`/api/uploads`)

```typescript
interface Upload {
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
  processingProgress: number; // 0-100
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

// Upload a file
POST /api/uploads
Content-Type: multipart/form-data
Body: FormData {
  file: File,
  title?: string,
  description?: string,
  language?: string,
  folderId?: string,
  tags?: string (comma-separated)
}
Response: { success: boolean, data: Upload, message: string }

// Get user uploads (with pagination and filtering)
GET /api/uploads?folderId={id}&status={status}&limit={50}&offset={0}
Response: { success: boolean, data: Upload[], total: number, message: string }

// Get single upload
GET /api/uploads/{id}
Response: { success: boolean, data: Upload, message: string }

// Delete upload
DELETE /api/uploads/{id}
Response: { success: boolean, message: string }

// Start processing
POST /api/uploads/{id}/process
Body: {
  modelType?: 'fast' | 'accurate',
  speakerDiarization?: boolean,
  customVocabulary?: string[]
}
Response: { success: boolean, data: Upload, message: string }

// Get processing status
GET /api/uploads/{id}/status
Response: { 
  success: boolean, 
  data: {
    id: string,
    processingStatus: string,
    processingProgress: number,
    processingStage: string,
    processingError?: string,
    processingStartedAt?: Date,
    processingCompletedAt?: Date
  },
  message: string 
}

// Search uploads
GET /api/uploads/search?q={query}
Response: { success: boolean, data: Upload[], message: string }

// Get upload statistics
GET /api/uploads/stats
Response: { 
  success: boolean, 
  data: {
    total: number,
    pending: number,
    processing: number,
    completed: number,
    failed: number,
    totalDuration: number
  },
  message: string 
}
```

#### 2. Folder API (`/api/folders`)

```typescript
interface Folder {
  id: string;
  userId: string;
  name: string;
  parentId?: string;
  contentType: 'youtube' | 'upload' | 'mixed';
  createdAt: Date;
  updatedAt: Date;
  children?: Folder[];
  parent?: Folder;
}

// Create folder
POST /api/folders
Body: { name: string, parentId?: string, contentType?: string }
Response: { success: boolean, data: Folder, message: string }

// Get folders
GET /api/folders?parentId={id}  // Omit parentId for root folders
Response: { success: boolean, data: Folder[], message: string }

// Get folder tree
GET /api/folders/tree
Response: { success: boolean, data: Folder[], message: string }

// Get single folder
GET /api/folders/{id}
Response: { success: boolean, data: Folder, message: string }

// Update folder
PUT /api/folders/{id}
Body: { name?: string, parentId?: string, contentType?: string }
Response: { success: boolean, data: Folder, message: string }

// Delete folder
DELETE /api/folders/{id}
Response: { success: boolean, message: string }
```

#### 3. Unified Library API (`/api/library`)

```typescript
interface ContentItem {
  id: string;
  title: string;
  description?: string;
  source_type: 'youtube' | 'upload';
  created_at: Date;
  updated_at: Date;
  processing_status: 'pending' | 'processing' | 'completed' | 'failed';
  duration_seconds?: number;
  folder_id?: string;
  tags?: string[];
  user_id?: string;
  parent_id?: string; // Channel ID for YouTube content
}

// Get unified content library
GET /api/library?sourceType={all|youtube|upload}&folderId={id}&status={status}&search={query}&limit={50}&offset={0}&sortBy={createdAt}&sortOrder={DESC}
Response: { 
  success: boolean, 
  data: {
    content: ContentItem[],
    pagination: {
      total: number,
      limit: number,
      offset: number,
      pages: number
    }
  },
  message: string 
}

// Get content statistics
GET /api/library/stats
Response: { 
  success: boolean, 
  data: {
    youtube: { pending: number, processing: number, completed: number, failed: number, totalDuration: number },
    upload: { pending: number, processing: number, completed: number, failed: number, totalDuration: number },
    total: { pending: number, processing: number, completed: number, failed: number, totalDuration: number }
  },
  message: string 
}

// Search all content
GET /api/library/search?q={query}&sourceType={all|youtube|upload}
Response: { success: boolean, data: ContentItem[], message: string }
```

### File Upload Requirements

```typescript
// Supported file formats
const SUPPORTED_AUDIO_FORMATS = ['.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a', '.wma'];
const SUPPORTED_VIDEO_FORMATS = ['.mp4', '.avi', '.mov', '.mkv', '.wmv', '.webm', '.flv', '.m4v'];

// File size limits
const MAX_FILE_SIZE = 2 * 1024 * 1024 * 1024; // 2GB
const MAX_DURATION = 4 * 60 * 60; // 4 hours

// File validation function
function validateFile(file: File): { valid: boolean; error?: string } {
  const ext = file.name.toLowerCase().match(/\.[^.]*$/)?.[0];
  
  if (!ext || ![...SUPPORTED_AUDIO_FORMATS, ...SUPPORTED_VIDEO_FORMATS].includes(ext)) {
    return { valid: false, error: 'Unsupported file format' };
  }
  
  if (file.size > MAX_FILE_SIZE) {
    return { valid: false, error: 'File size exceeds 2GB limit' };
  }
  
  return { valid: true };
}
```

---

## Component Architecture

### Application Structure

```
src/views/
├── components/
│   ├── upload/
│   │   ├── UploadZone.tsx           # Drag & drop upload area
│   │   ├── FileUploadForm.tsx       # Upload form with metadata
│   │   ├── UploadProgress.tsx       # Upload progress indicator
│   │   ├── UploadList.tsx          # List of user uploads
│   │   ├── UploadItem.tsx          # Individual upload item
│   │   └── ProcessingStatus.tsx    # Processing status display
│   ├── folders/
│   │   ├── FolderManager.tsx       # Folder management interface
│   │   ├── FolderTree.tsx          # Hierarchical folder display
│   │   ├── FolderBreadcrumb.tsx    # Navigation breadcrumb
│   │   └── CreateFolderModal.tsx   # Folder creation dialog
│   ├── library/
│   │   ├── UnifiedLibrary.tsx      # Combined YouTube + uploads view
│   │   ├── ContentGrid.tsx         # Grid view of content
│   │   ├── ContentList.tsx         # List view of content
│   │   ├── ContentItem.tsx         # Individual content item
│   │   ├── SearchBar.tsx           # Search across all content
│   │   └── FilterPanel.tsx         # Filtering options
│   └── navigation/
│       ├── MainNavigation.tsx      # Updated main navigation
│       ├── TabNavigation.tsx       # YouTube/Upload/Library tabs
│       └── SourceToggle.tsx        # Source type switcher
├── pages/
│   ├── UploadPage.tsx              # Main upload interface
│   ├── LibraryPage.tsx             # Unified library page
│   └── Dashboard.tsx               # Updated dashboard (existing)
└── hooks/
    ├── useFileUpload.tsx           # File upload hook
    ├── useProcessingStatus.tsx     # Processing status polling
    ├── useFolders.tsx              # Folder management hook
    └── useUnifiedContent.tsx       # Combined content hook
```

---

## Component Specifications

### 1. Main Navigation Update

#### MainNavigation.tsx
```typescript
interface NavigationItem {
  key: 'youtube' | 'upload' | 'library' | 'chat';
  label: string;
  icon: React.ComponentType;
  path: string;
  badge?: number;
}

const navigationItems: NavigationItem[] = [
  { key: 'youtube', label: 'YouTube', icon: YoutubeIcon, path: '/youtube' },
  { key: 'upload', label: 'Upload', icon: UploadIcon, path: '/upload' },
  { key: 'library', label: 'Library', icon: LibraryIcon, path: '/library' },
  { key: 'chat', label: 'Chat', icon: ChatIcon, path: '/chat' }
];
```

**Visual Design:**
```
┌─────────────────────────────────────────────────────┐
│ RAG Widget Transcription Platform                   │
├─────────────────────────────────────────────────────┤
│ [🎬 YouTube] [📤 Upload] [📚 Library] [💬 Chat]     │
├─────────────────────────────────────────────────────┤
```

**Implementation Notes:**
- Add active state styling for current page
- Include notification badges for processing status
- Responsive design: collapse to hamburger menu on mobile
- Use consistent iconography with existing design system

### 2. Upload Interface Components

#### UploadZone.tsx
```typescript
interface UploadZoneProps {
  onFilesSelected: (files: File[]) => void;
  disabled?: boolean;
  maxFiles?: number;
  accept?: string;
}

interface UploadZoneState {
  isDragOver: boolean;
  isUploading: boolean;
}
```

**Visual Design:**
```
┌─────────────────────────────────────────────────────┐
│                     Upload Files                     │
├─────────────────────────────────────────────────────┤
│                                                     │
│    📤  Drag & Drop Files Here                      │
│         or click to browse                          │
│                                                     │
│    Supported: MP3, MP4, WAV, AVI, etc.             │
│    Max: 2GB per file, 4 hours duration             │
│                                                     │
│    [Browse Files]                                   │
│                                                     │
├─────────────────────────────────────────────────────┤
│ 📁 Upload to folder: [Select Folder ▼]             │
└─────────────────────────────────────────────────────┘
```

**Features:**
- Drag and drop support with visual feedback
- Click to browse file picker
- File validation with immediate feedback
- Folder selection dropdown
- Progress indication during upload
- Multiple file support (process individually)

**Implementation Details:**
```typescript
// Drag and drop handlers
const handleDragOver = (e: DragEvent) => {
  e.preventDefault();
  setIsDragOver(true);
};

const handleDrop = (e: DragEvent) => {
  e.preventDefault();
  setIsDragOver(false);
  const files = Array.from(e.dataTransfer.files);
  onFilesSelected(files);
};

// File validation
const validateFiles = (files: File[]) => {
  return files.map(file => ({
    file,
    valid: validateFile(file).valid,
    error: validateFile(file).error
  }));
};
```

#### FileUploadForm.tsx
```typescript
interface FileUploadFormProps {
  file: File;
  onSubmit: (metadata: UploadMetadata) => void;
  onCancel: () => void;
  folderId?: string;
}

interface UploadMetadata {
  title: string;
  description?: string;
  language?: string;
  folderId?: string;
  tags?: string[];
  modelType?: 'fast' | 'accurate';
  speakerDiarization?: boolean;
  customVocabulary?: string[];
}
```

**Visual Design:**
```
┌─────────────────────────────────────────────────────┐
│ Upload: meeting-recording.mp3 (15.2 MB)             │
├─────────────────────────────────────────────────────┤
│                                                     │
│ Title: [Meeting Recording - Jan 15, 2024        ]  │
│                                                     │
│ Description:                                        │
│ [Optional description of the content...          ] │
│ [                                                 ] │
│                                                     │
│ Language: [Auto-detect ▼]                          │
│ Folder:   [Team Meetings ▼]                        │
│ Tags:     [meeting, team, planning            ]     │
│                                                     │
│ ┌─ Processing Options ──────────────────────────┐   │
│ │ Model: ◉ Fast  ◯ Accurate                     │   │
│ │ ☐ Speaker Diarization                         │   │
│ │ Custom Vocabulary: [                        ] │   │
│ └───────────────────────────────────────────────┘   │
│                                                     │
│ [Cancel] [Upload & Process]                         │
│                                                     │
└─────────────────────────────────────────────────────┘
```

**Form Validation:**
- Title is required (auto-filled with filename)
- Language dropdown with auto-detect option
- Tags as comma-separated input
- Processing options with tooltips explaining differences
- Real-time character counts for text fields

#### UploadProgress.tsx
```typescript
interface UploadProgressProps {
  uploads: UploadJob[];
  onCancel: (uploadId: string) => void;
  onRetry: (uploadId: string) => void;
}

interface UploadJob {
  id: string;
  filename: string;
  progress: number; // 0-100
  status: 'uploading' | 'processing' | 'completed' | 'failed';
  stage?: string;
  error?: string;
  startTime: Date;
  estimatedCompletion?: Date;
}
```

**Visual Design:**
```
┌─────────────────────────────────────────────────────┐
│ Upload Progress                                  [×] │
├─────────────────────────────────────────────────────┤
│                                                     │
│ 🎵 meeting-recording.mp3                            │
│ ████████████░░░░░░░░ 65% - Processing audio chunks  │
│ Started: 2:34 PM • Est. completion: 2:41 PM        │
│                                           [Cancel]  │
│                                                     │
│ 🎥 interview.mp4                                    │
│ ████████████████████ 100% - Completed ✅           │
│ Processed in 3:15 • View transcript                │
│                                    [View] [Download] │
│                                                     │
│ 🎵 podcast-episode.mp3                              │
│ ████░░░░░░░░░░░░░░░░ 20% - Failed ❌                 │
│ Error: File format not supported                    │
│                                      [Retry] [Remove] │
│                                                     │
└─────────────────────────────────────────────────────┘
```

**Features:**
- Real-time progress updates via WebSocket
- Stage-specific progress indicators
- Error handling with retry options
- Estimated completion times
- Batch operation controls
- Expandable details view

### 3. Content Management Components

#### UploadList.tsx
```typescript
interface UploadListProps {
  uploads: Upload[];
  view: 'grid' | 'list';
  onViewChange: (view: 'grid' | 'list') => void;
  onSelect: (upload: Upload) => void;
  onDelete: (uploadId: string) => void;
  onProcess: (uploadId: string) => void;
  sortBy: string;
  sortOrder: 'asc' | 'desc';
  onSort: (field: string) => void;
}
```

**Visual Design (List View):**
```
┌─────────────────────────────────────────────────────┐
│ My Uploads (247)                     [⚏] [☰] [+]   │
├─────────────────────────────────────────────────────┤
│ Sort: [Date ▼] [Status] [Duration]   🔍 [Search...] │
├─────────────────────────────────────────────────────┤
│                                                     │
│ ┌─ Today ──────────────────────────────────────────┐ │
│ │ 🎵 team-meeting.mp3          ✅ Transcribed      │ │
│ │    📝 View  🔍 Search  📋 Export    2:34 PM      │ │
│ │                                                 │ │
│ │ 🎥 client-call.mp4           🔄 75% Processing   │ │
│ │    ⏳ Est. 4 min remaining        1:15 PM        │ │
│ └─────────────────────────────────────────────────┘ │
│                                                     │
│ ┌─ Yesterday ──────────────────────────────────────┐ │
│ │ 🎵 podcast-draft.mp3         ❌ Failed           │ │
│ │    🔄 Retry  🗑️ Delete         Yesterday 4:22 PM │ │
│ └─────────────────────────────────────────────────┘ │
│                                                     │
│ [Load More...]                                      │
└─────────────────────────────────────────────────────┘
```

**Visual Design (Grid View):**
```
┌─────────────────────────────────────────────────────┐
│ My Uploads (247)                     [⚏] [☰] [+]   │
├─────────────────────────────────────────────────────┤
│ ┌─────────────┐ ┌─────────────┐ ┌─────────────┐     │
│ │ 🎵          │ │ 🎥          │ │ 🎵          │     │
│ │ Meeting     │ │ Client      │ │ Podcast     │     │
│ │ Recording   │ │ Call        │ │ Draft       │     │
│ │             │ │             │ │             │     │
│ │ ✅ Done     │ │ 🔄 75%      │ │ ❌ Failed   │     │
│ │ 45:32       │ │ 1:23:15     │ │ 2:15:30     │     │
│ └─────────────┘ └─────────────┘ └─────────────┘     │
│                                                     │
│ ┌─────────────┐ ┌─────────────┐ ┌─────────────┐     │
│ │ 🎥          │ │ 🎵          │ │     +       │     │
│ │ Interview   │ │ Lecture     │ │ Upload New  │     │
│ │ Sarah       │ │ Notes       │ │    File     │     │
│ │             │ │             │ │             │     │
│ │ ⏳ Pending  │ │ ✅ Done     │ │             │     │
│ │ 0:32:45     │ │ 1:15:20     │ │             │     │
│ └─────────────┘ └─────────────┘ └─────────────┘     │
└─────────────────────────────────────────────────────┘
```

**Features:**
- Toggle between grid and list views
- Grouped by date (Today, Yesterday, This Week, etc.)
- Status indicators with color coding
- Bulk selection and operations
- Search and filtering
- Infinite scroll or pagination
- Quick action buttons (View, Process, Delete)

#### UnifiedLibrary.tsx
```typescript
interface UnifiedLibraryProps {
  sourceFilter: 'all' | 'youtube' | 'upload';
  onSourceFilterChange: (filter: 'all' | 'youtube' | 'upload') => void;
  view: 'grid' | 'list';
  folderId?: string;
}

interface ContentLibraryState {
  content: ContentItem[];
  loading: boolean;
  pagination: PaginationInfo;
  filters: FilterState;
}
```

**Visual Design:**
```
┌─────────────────────────────────────────────────────┐
│ Content Library                                     │
├─────────────────────────────────────────────────────┤
│ [All ▼] [YouTube ▼] [Uploads ▼]     🔍 [Search...]  │
│ Sort: [Date ▼]   Filter: [Status ▼] [Folder ▼]     │
├─────────────────────────────────────────────────────┤
│                                                     │
│ ┌───────────────────────────────────────────────────┐ │
│ │ 🎬 YouTube: "React Best Practices"  ✅ Complete  │ │
│ │    Channel: Tech Explained • 45:32 • 2 days ago │ │
│ │    📝 View  🔍 Search  📋 Export                 │ │
│ └───────────────────────────────────────────────────┘ │
│                                                     │
│ ┌───────────────────────────────────────────────────┐ │
│ │ 📤 Upload: "Team Meeting Notes"     🔄 Processing │ │
│ │    Uploaded: 1 hour ago • 32:15 • 78% complete  │ │
│ │    ⏳ Processing... (Est. 3 min remaining)       │ │
│ └───────────────────────────────────────────────────┘ │
│                                                     │
│ ┌───────────────────────────────────────────────────┐ │
│ │ 🎬 YouTube: "Database Design Tips"  ✅ Complete  │ │
│ │    Channel: Dev Academy • 1:23:45 • 1 week ago  │ │
│ │    📝 View  🔍 Search  📋 Export                 │ │
│ └───────────────────────────────────────────────────┘ │
│                                                     │
│ [Load More...]                                      │
└─────────────────────────────────────────────────────┘
```

**Features:**
- Source type filtering (All, YouTube, Uploads)
- Unified search across both content types
- Consistent action buttons regardless of source
- Visual indicators for content source
- Advanced filtering options
- Export functionality for transcripts
- Folder-based organization

### 4. Folder Management Components

#### FolderManager.tsx
```typescript
interface FolderManagerProps {
  currentFolderId?: string;
  onFolderSelect: (folderId: string | null) => void;
  allowCreation?: boolean;
  contentType?: 'youtube' | 'upload' | 'mixed';
}
```

**Visual Design:**
```
┌─────────────────────────────────────────────────────┐
│ Folders                                     [+ New] │
├─────────────────────────────────────────────────────┤
│                                                     │
│ 📁 All Content                                      │
│ │                                                   │
│ ├─ 📁 Work Projects                                 │
│ │  ├─ 📁 Client Meetings (12)                      │
│ │  ├─ 📁 Team Calls (8)                            │
│ │  └─ 📁 Presentations (4)                         │
│ │                                                   │
│ ├─ 📁 Personal Learning                             │
│ │  ├─ 📁 Tutorials (25)                            │
│ │  ├─ 📁 Podcasts (18)                             │
│ │  └─ 📁 Lectures (7)                              │
│ │                                                   │
│ └─ 📁 Archive (45)                                  │
│                                                     │
└─────────────────────────────────────────────────────┘
```

**Features:**
- Hierarchical folder tree
- Drag and drop to move content
- Content count indicators
- Context menu for folder operations
- Keyboard navigation support
- Search within folder structure

#### CreateFolderModal.tsx
```typescript
interface CreateFolderModalProps {
  isOpen: boolean;
  onClose: () => void;
  parentFolderId?: string;
  onSuccess: (folder: Folder) => void;
}
```

**Visual Design:**
```
┌─────────────────────────────────────────────────────┐
│ Create New Folder                               [×] │
├─────────────────────────────────────────────────────┤
│                                                     │
│ Folder Name:                                        │
│ [Client Presentations                          ]    │
│                                                     │
│ Parent Folder:                                      │
│ [📁 Work Projects ▼                           ]    │
│                                                     │
│ Content Type:                                       │
│ ◉ Mixed (YouTube + Uploads)                         │
│ ◯ YouTube Only                                      │
│ ◯ Uploads Only                                      │
│                                                     │
│ Description (Optional):                             │
│ [Folder for storing client presentation         ]   │
│ [recordings and related materials               ]   │
│                                                     │
│                           [Cancel] [Create Folder] │
└─────────────────────────────────────────────────────┘
```

### 5. Processing Status Components

#### ProcessingStatus.tsx
```typescript
interface ProcessingStatusProps {
  upload: Upload;
  detailed?: boolean;
  onRetry?: () => void;
  onCancel?: () => void;
}
```

**Visual Design (Detailed View):**
```
┌─────────────────────────────────────────────────────┐
│ Processing Status: client-meeting.mp4               │
├─────────────────────────────────────────────────────┤
│                                                     │
│ Status: Processing ⏳                               │
│ Progress: 67% (15:30 / 23:10 processed)            │
│                                                     │
│ ████████████████████░░░░░░░░░ 67%                   │
│                                                     │
│ Current Stage: Transcribing audio chunks           │
│ Started: 3:45 PM                                    │
│ Estimated Completion: 4:12 PM                       │
│ Model: Accurate (Whisper Large)                     │
│                                                     │
│ ┌─ Processing Timeline ─────────────────────────┐   │
│ │ ✅ File uploaded (3:45 PM)                    │   │
│ │ ✅ Audio extracted (3:47 PM)                  │   │
│ │ ✅ Audio chunked (3:49 PM)                    │   │
│ │ 🔄 Transcribing chunks (3:50 PM - current)    │   │
│ │ ⏳ Combining results (pending)                │   │
│ │ ⏳ Generating embeddings (pending)            │   │
│ └───────────────────────────────────────────────┘   │
│                                                     │
│                              [Cancel] [View Logs]  │
└─────────────────────────────────────────────────────┘
```

**Visual Design (Compact View):**
```
🔄 Processing (67%) - Transcribing audio chunks • Est. 5 min
```

### 6. Search and Filter Components

#### SearchBar.tsx
```typescript
interface SearchBarProps {
  onSearch: (query: string, filters: SearchFilters) => void;
  placeholder?: string;
  showFilters?: boolean;
  scope?: 'uploads' | 'youtube' | 'all';
}

interface SearchFilters {
  sourceType?: 'youtube' | 'upload' | 'all';
  status?: string;
  folderId?: string;
  dateRange?: { start: Date; end: Date };
  tags?: string[];
}
```

**Visual Design:**
```
┌─────────────────────────────────────────────────────┐
│ 🔍 [Search content, transcripts, and descriptions...] │
│     [Advanced Filters ▼]                    [Search] │
├─────────────────────────────────────────────────────┤
│                                                     │
│ ┌─ Filters ──────────────────────────────────────┐   │
│ │ Source: [All ▼] Status: [Any ▼]                │   │
│ │ Folder: [Any ▼] Date: [Anytime ▼]             │   │
│ │ Tags: [meeting, client, presentation]          │   │
│ │                              [Clear] [Apply]   │   │
│ └────────────────────────────────────────────────┘   │
│                                                     │
│ Recent Searches:                                    │
│ • "team meeting notes"                              │
│ • "client presentation"                             │
│ • "january recordings"                              │
└─────────────────────────────────────────────────────┘
```

---

## State Management

### Upload State Management

```typescript
// Upload Context
interface UploadContextState {
  uploads: Upload[];
  activeUploads: UploadJob[];
  folders: Folder[];
  processingStatus: Record<string, ProcessingStatus>;
  
  // Actions
  uploadFiles: (files: File[], metadata: UploadMetadata) => Promise<void>;
  cancelUpload: (uploadId: string) => void;
  retryUpload: (uploadId: string) => void;
  deleteUpload: (uploadId: string) => void;
  updateProcessingStatus: (uploadId: string, status: ProcessingStatus) => void;
  
  // Folder actions
  createFolder: (name: string, parentId?: string) => Promise<Folder>;
  moveToFolder: (itemId: string, folderId: string | null) => Promise<void>;
  deleteFolder: (folderId: string) => Promise<void>;
}

// Processing Status Polling
const useProcessingStatus = (uploadIds: string[]) => {
  useEffect(() => {
    const interval = setInterval(() => {
      uploadIds.forEach(id => {
        fetch(`/api/uploads/${id}/status`)
          .then(res => res.json())
          .then(data => updateProcessingStatus(id, data.data));
      });
    }, 5000); // Poll every 5 seconds
    
    return () => clearInterval(interval);
  }, [uploadIds]);
};
```

### WebSocket Integration

```typescript
// Real-time processing updates
const useProcessingWebSocket = () => {
  useEffect(() => {
    const ws = new WebSocket('/ws/processing-updates');
    
    ws.onmessage = (event) => {
      const update = JSON.parse(event.data);
      if (update.type === 'upload_progress') {
        updateProcessingStatus(update.uploadId, update.status);
      }
    };
    
    return () => ws.close();
  }, []);
};
```

---

## Styling Guidelines

### Design System Integration

```typescript
// Color Palette (extends existing system)
const colors = {
  upload: {
    primary: '#3B82F6',      // Blue for upload actions
    success: '#10B981',      // Green for completed uploads
    processing: '#F59E0B',   // Amber for processing
    error: '#EF4444',        // Red for failed uploads
    dropzone: '#F3F4F6',     // Light gray for drop zone
  },
  status: {
    pending: '#6B7280',
    processing: '#F59E0B',
    completed: '#10B981',
    failed: '#EF4444',
  }
};

// Typography
const typography = {
  uploadTitle: 'text-lg font-semibold text-gray-900',
  uploadMeta: 'text-sm text-gray-500',
  processingStage: 'text-sm font-medium text-blue-600',
  errorMessage: 'text-sm text-red-600',
};
```

### Component Styling Standards

```scss
// Upload components use consistent spacing
.upload-component {
  @apply p-6 bg-white rounded-lg border border-gray-200 shadow-sm;
}

// Processing status with color-coded borders
.processing-status {
  &--pending { @apply border-l-4 border-gray-400; }
  &--processing { @apply border-l-4 border-amber-400; }
  &--completed { @apply border-l-4 border-green-400; }
  &--failed { @apply border-l-4 border-red-400; }
}

// Drag and drop states
.dropzone {
  &--active { @apply border-2 border-blue-400 border-dashed bg-blue-50; }
  &--hover { @apply border-blue-600 bg-blue-100; }
  &--error { @apply border-red-400 bg-red-50; }
}
```

### Responsive Design

```typescript
// Mobile-first responsive breakpoints
const breakpoints = {
  sm: '640px',   // Small devices
  md: '768px',   // Medium devices (tablets)
  lg: '1024px',  // Large devices (desktops)
  xl: '1280px',  // Extra large devices
};

// Upload interface adaptations
// Mobile: Stack upload form fields vertically
// Tablet: Show grid view with 2-3 columns
// Desktop: Full grid view with sidebar
```

---

## Error Handling

### Error Types and Messaging

```typescript
interface UploadError {
  type: 'validation' | 'upload' | 'processing' | 'network' | 'quota';
  code: string;
  message: string;
  details?: any;
  retryable: boolean;
  action?: 'retry' | 'contact_support' | 'upgrade_plan';
}

// Error message mapping
const errorMessages = {
  FILE_TOO_LARGE: 'File size exceeds the 2GB limit. Please compress or split the file.',
  UNSUPPORTED_FORMAT: 'File format not supported. Please use MP3, MP4, WAV, or other supported formats.',
  NETWORK_ERROR: 'Upload failed due to network issues. Please check your connection and try again.',
  QUOTA_EXCEEDED: 'You have reached your upload quota. Please upgrade your plan or wait for quota reset.',
  PROCESSING_FAILED: 'Processing failed due to audio quality issues. Please try with a clearer recording.',
};
```

### Error UI Components

```typescript
// Error display component
const ErrorMessage = ({ error, onRetry, onDismiss }) => (
  <div className="error-banner error-banner--{error.type}">
    <div className="error-content">
      <Icon name={error.retryable ? 'alert-circle' : 'x-circle'} />
      <div>
        <h4>{error.message}</h4>
        {error.details && <p>{error.details}</p>}
      </div>
    </div>
    <div className="error-actions">
      {error.retryable && <Button onClick={onRetry}>Retry</Button>}
      <Button variant="ghost" onClick={onDismiss}>Dismiss</Button>
    </div>
  </div>
);
```

---

## Testing Requirements

### Unit Tests

```typescript
describe('UploadZone', () => {
  test('accepts valid file formats', () => {
    const validFile = new File(['content'], 'test.mp3', { type: 'audio/mpeg' });
    const result = validateFile(validFile);
    expect(result.valid).toBe(true);
  });
  
  test('rejects files exceeding size limit', () => {
    const largeFile = new File(['x'.repeat(3 * 1024 * 1024 * 1024)], 'large.mp3');
    const result = validateFile(largeFile);
    expect(result.valid).toBe(false);
    expect(result.error).toContain('size exceeds');
  });
  
  test('handles drag and drop events', () => {
    const onFilesSelected = jest.fn();
    render(<UploadZone onFilesSelected={onFilesSelected} />);
    
    const dropEvent = new DragEvent('drop', {
      dataTransfer: { files: [new File(['content'], 'test.mp3')] }
    });
    
    fireEvent.drop(screen.getByTestId('upload-zone'), dropEvent);
    expect(onFilesSelected).toHaveBeenCalledWith([expect.any(File)]);
  });
});
```

### Integration Tests

```typescript
describe('Upload Flow', () => {
  test('completes file upload and processing', async () => {
    const mockFile = new File(['audio data'], 'test.mp3', { type: 'audio/mpeg' });
    
    render(<UploadPage />);
    
    // Upload file
    const dropzone = screen.getByTestId('upload-zone');
    fireEvent.drop(dropzone, { dataTransfer: { files: [mockFile] } });
    
    // Fill form
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Test Upload' } });
    fireEvent.click(screen.getByText('Upload & Process'));
    
    // Verify upload initiated
    await waitFor(() => {
      expect(screen.getByText('Uploading...')).toBeInTheDocument();
    });
    
    // Mock processing completion
    mockProcessingComplete('upload-id-123');
    
    await waitFor(() => {
      expect(screen.getByText('Completed')).toBeInTheDocument();
    });
  });
});
```

### E2E Tests

```typescript
describe('Upload Feature', () => {
  test('user can upload and process a file', async () => {
    await page.goto('/upload');
    
    // Upload file
    const fileInput = await page.$('input[type="file"]');
    await fileInput.setInputFiles('./test-files/sample.mp3');
    
    // Fill metadata
    await page.fill('[data-testid="title-input"]', 'Sample Audio');
    await page.selectOption('[data-testid="folder-select"]', 'personal');
    
    // Start processing
    await page.click('[data-testid="upload-button"]');
    
    // Wait for processing
    await page.waitForSelector('[data-testid="processing-complete"]', { timeout: 60000 });
    
    // Verify results
    await expect(page.locator('[data-testid="transcript-view"]')).toBeVisible();
  });
});
```

---

## Implementation Timeline

### Phase 1: Core Upload (Week 1-2)
- [ ] UploadZone component with drag & drop
- [ ] FileUploadForm with validation
- [ ] Basic upload progress tracking
- [ ] File upload API integration
- [ ] Error handling for upload failures

### Phase 2: Content Management (Week 3-4)  
- [ ] UploadList with grid/list views
- [ ] Processing status display
- [ ] Basic folder management
- [ ] Search functionality
- [ ] Content filtering

### Phase 3: Integration & Polish (Week 5-6)
- [ ] UnifiedLibrary combining YouTube + uploads
- [ ] Advanced folder operations
- [ ] Real-time status updates via WebSocket
- [ ] Mobile responsive design
- [ ] Comprehensive error handling

### Phase 4: Advanced Features (Week 7-8)
- [ ] Batch operations
- [ ] Advanced search with filters
- [ ] Export functionality
- [ ] Performance optimizations
- [ ] Accessibility improvements

---

## Development Notes

### Performance Considerations
- Implement virtual scrolling for large content lists
- Use React.memo() for upload item components
- Debounce search input to avoid excessive API calls
- Lazy load folder contents on expansion
- Optimize file upload with chunking for large files

### Accessibility Requirements
- Keyboard navigation for all upload interfaces
- Screen reader support for progress indicators
- High contrast mode compatibility
- Focus management during modal operations
- ARIA labels for complex UI components

### Browser Compatibility
- File drag & drop: Chrome 4+, Firefox 3.6+, Safari 6+
- FormData upload: All modern browsers
- WebSocket updates: Chrome 4+, Firefox 4+, Safari 5+
- Progressive enhancement for older browsers

### Security Considerations
- Client-side file validation (complementing server-side)
- CSRF protection for upload endpoints
- File type validation using both extension and MIME type
- Size limits to prevent DoS attacks
- Secure file upload with virus scanning

---

This comprehensive design document provides all the specifications needed for the frontend team to implement the upload and transcribe UI components. The components will integrate seamlessly with the existing YouTube functionality while providing a modern, intuitive interface for file uploads and content management.

The API integration guide ensures proper backend communication, while the detailed component specifications provide clear implementation requirements. The testing guidelines ensure quality and reliability, while the timeline provides realistic milestones for development.