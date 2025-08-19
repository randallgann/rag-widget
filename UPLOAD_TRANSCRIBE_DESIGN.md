# Upload & Transcribe Service - Hybrid Design Document

## Executive Summary

**Enhanced Strategy**: Expand the platform to support BOTH YouTube video processing AND direct file uploads, creating a comprehensive transcription service that serves multiple use cases.

**Key Benefits**:
- ✅ **Dual Source Support**: Process YouTube videos AND uploaded files
- ✅ **Broader Market Appeal**: Serve existing YouTube users while attracting new segments
- ✅ **Risk Mitigation**: Upload feature provides fallback if YouTube access changes
- ✅ **Feature Synergy**: Unified transcription pipeline for all sources
- ✅ **Competitive Advantage**: One platform for all transcription needs
- ✅ **Revenue Diversification**: Multiple service tiers and use cases

---

## Architecture Overview

### Unified Processing Model
```
┌──────────────────────────────────────────────┐
│           Content Sources                      │
├────────────────────┬────────────────────────┤
│  YouTube Videos     │    File Uploads        │
│  - Public videos    │    - Audio files       │
│  - Channel sync     │    - Video files       │
│  - Playlists       │    - Recordings        │
└────────────────────┴────────────────────────┘
            │                    │
            ▼                    ▼
┌──────────────────────────────────────────────┐
│        Unified Processing Pipeline            │
│  - Audio extraction                           │
│  - Format conversion                          │
│  - Chunking & optimization                   │
│  - Whisper API transcription                 │
└──────────────────────────────────────────────┘
            │
            ▼
┌──────────────────────────────────────────────┐
│         Unified Output & Features             │
│  - Transcripts                                │
│  - Vector embeddings                          │
│  - Semantic search                            │
│  - Chat interface                             │
└──────────────────────────────────────────────┘
```

---

## Current State Preservation

### What We Keep (100% of existing functionality)
- ✅ **YouTube Integration**: All current YouTube features remain
  - Channel management and sync
  - Video browsing and selection
  - Playlist support
  - YouTube metadata extraction
- ✅ **Transcription Pipeline**: Replicate Whisper API integration
- ✅ **Database Schema**: Existing tables remain unchanged
- ✅ **API Service**: All current endpoints continue working
- ✅ **Vector Storage**: Qdrant for semantic search
- ✅ **WebSocket Updates**: Real-time progress notifications
- ✅ **Cloud Storage**: GCS buckets for temporary files
- ✅ **Pub/Sub Architecture**: Scalable job processing
- ✅ **Kubernetes Deployment**: Production infrastructure
- ✅ **Chat Copilot**: Semantic kernel integration

### What We Add (New Capabilities)
- 🆕 **File Upload System**: Multi-format audio/video support
- 🆕 **Hybrid UI**: Toggle between YouTube and Upload modes
- 🆕 **Unified Processing**: Single pipeline for both sources
- 🆕 **Enhanced Metadata**: Support for both YouTube and user metadata
- 🆕 **Content Library**: Mixed YouTube and uploaded content
- 🆕 **Source Tracking**: Distinguish between YouTube and uploaded content

---

## Technical Architecture

### 1. Dual-Source File System

#### Content Sources
**YouTube Videos** (Existing):
- All current functionality preserved
- Channel sync, playlists, search
- YouTube API integration

**Uploaded Files** (New):
- **Audio Formats**: MP3, WAV, FLAC, AAC, OGG, M4A
- **Video Formats**: MP4, AVI, MOV, MKV, WMV, WEBM
- **Limits**: 2GB per file, 4 hours duration

#### Unified Processing Flow
```
YouTube URL  ──┐
               ├──► Content Validator ──► Processing Queue ──► Transcription ──► Results
File Upload  ──┘
```

### 2. Enhanced Database Schema

#### New Tables (Added alongside existing)
```sql
-- New table for uploaded files (YouTube videos remain in 'videos' table)
CREATE TABLE uploads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id VARCHAR(255) NOT NULL,
  
  -- File information
  original_filename VARCHAR(500) NOT NULL,
  file_size BIGINT NOT NULL,
  duration_seconds INTEGER,
  format VARCHAR(50) NOT NULL,
  
  -- User metadata
  title VARCHAR(500) NOT NULL,
  description TEXT,
  language VARCHAR(10),
  
  -- Processing (mirrors videos table structure)
  processing_status processing_status_enum NOT NULL DEFAULT 'pending',
  processing_progress INTEGER DEFAULT 0,
  processing_stage VARCHAR(100),
  processing_error TEXT,
  processing_started_at TIMESTAMP,
  processing_completed_at TIMESTAMP,
  
  -- Storage
  file_path VARCHAR(1000), -- GCS path to original file
  transcript_path VARCHAR(1000), -- GCS path to transcript
  
  -- Organization
  folder_id UUID REFERENCES folders(id),
  tags TEXT[], -- Array of tags
  
  -- Timestamps
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Folders for organizing both YouTube and uploaded content
CREATE TABLE folders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id VARCHAR(255) NOT NULL,
  name VARCHAR(255) NOT NULL,
  parent_id UUID REFERENCES folders(id),
  content_type VARCHAR(50), -- 'youtube', 'upload', or 'mixed'
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Enhanced transcripts table (supports both sources)
ALTER TABLE transcripts ADD COLUMN source_type VARCHAR(50) DEFAULT 'youtube';
ALTER TABLE transcripts ADD COLUMN upload_id UUID REFERENCES uploads(id);
-- Keep existing video_id for YouTube content

-- Content library view (unified view of all content)
CREATE VIEW content_library AS
SELECT 
  id,
  user_id,
  title,
  description,
  'youtube' as source_type,
  created_at,
  processing_status,
  duration_seconds
FROM videos
UNION ALL
SELECT 
  id,
  user_id,
  title,
  description,
  'upload' as source_type,
  created_at,
  processing_status,
  duration_seconds
FROM uploads;
```

### 3. Unified Processing Pipeline

#### Enhanced Pub/Sub Topics
```yaml
# Existing topics remain, add new ones for uploads
video-processing-requests:    # YouTube videos (existing)
upload-processing-requests:    # File uploads (new)
unified-processing-progress:   # Combined progress updates
unified-processing-results:    # Combined results

# Message format supports both types
processing_message:
  sourceType: 'youtube' | 'upload'
  sourceId: videoId | uploadId
  metadata: {...}
  processingOptions: {...}
```

#### Processing Service Updates
```python
# Enhanced cloud-vm-processor.py to handle both sources

def process_content(message_data):
    """Process content from YouTube or uploads"""
    
    source_type = message_data['sourceType']
    
    if source_type == 'youtube':
        # Existing YouTube processing logic
        audio_path = download_and_extract_youtube(message_data['videoId'])
    elif source_type == 'upload':
        # New upload processing logic
        audio_path = download_and_process_upload(message_data['uploadId'])
    
    # Unified transcription pipeline (existing)
    transcript = process_audio_chunks(audio_path)
    
    # Store results with source tracking
    save_transcript(transcript, source_type, message_data['sourceId'])
```

### 4. Hybrid UI/UX Design

#### Navigation Structure
```
┌─────────────────────────────────────────────────┐
│ RAG Widget Transcription Platform               │
├─────────────────────────────────────────────────┤
│ [🎬 YouTube] [📤 Upload] [📚 Library] [💬 Chat] │
├─────────────────────────────────────────────────┤
```

#### YouTube Mode (Existing Enhanced)
```
┌─────────────────────────────────────────────────┐
│ YouTube Channels & Videos                       │
├─────────────────────────────────────────────────┤
│ My Channels                  │ Video List       │
│ ┌──────────────────┐        │ ┌──────────────┐ │
│ │ 📺 Tech Channel  │        │ │ 🎥 Video 1   │ │
│ │    15 videos     │        │ │    ✅ Done    │ │
│ └──────────────────┘        │ └──────────────┘ │
│ ┌──────────────────┐        │ ┌──────────────┐ │
│ │ 📺 Tutorial Ch.  │        │ │ 🎥 Video 2   │ │
│ │    8 videos      │        │ │    🔄 75%    │ │
│ └──────────────────┘        │ └──────────────┘ │
│                              │                  │
│ [+ Add Channel]              │ [Process All]   │
└─────────────────────────────────────────────────┘
```

#### Upload Mode (New)
```
┌─────────────────────────────────────────────────┐
│ Upload & Transcribe                             │
├─────────────────────────────────────────────────┤
│                                                 │
│  📤 Drag & Drop Files Here                      │
│     or click to browse                          │
│     Supported: MP3, MP4, WAV, etc.             │
│                                                 │
├─────────────────────────────────────────────────┤
│ Recent Uploads                                  │
│ ┌─────────────────────────────────────────────┐ │
│ │ 🎵 Meeting.mp3              ✅ Complete      │ │
│ │    📝 View  🔍 Search  📋 Export           │ │
│ └─────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────┘
```

#### Unified Library View (New)
```
┌─────────────────────────────────────────────────┐
│ Content Library                                 │
├─────────────────────────────────────────────────┤
│ Filter: [All ▼] [YouTube ▼] [Uploads ▼]        │
│ Search: [_____________________] 🔍              │
├─────────────────────────────────────────────────┤
│ ┌─────────────────────────────────────────────┐ │
│ │ 🎬 YouTube: "React Tutorial"  ✅ Transcribed │ │
│ │    Channel: Tech Explained                   │ │
│ └─────────────────────────────────────────────┘ │
│ ┌─────────────────────────────────────────────┐ │
│ │ 📤 Upload: "Team Meeting.mp3" ✅ Transcribed │ │
│ │    Uploaded: 2 hours ago                     │ │
│ └─────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────┘
```

### 5. API Endpoints

#### Existing Endpoints (Preserved)
```typescript
// All current YouTube endpoints remain unchanged
GET  /api/channels
POST /api/channels
GET  /api/videos
POST /api/videos/process
GET  /api/videos/:id/status
```

#### New Upload Endpoints
```typescript
// New endpoints for upload functionality
POST /api/uploads                    // Upload new file
GET  /api/uploads                    // List uploaded files
GET  /api/uploads/:id                // Get upload details
DELETE /api/uploads/:id              // Delete uploaded file
POST /api/uploads/:id/process        // Start processing
GET  /api/uploads/:id/status         // Get processing status

// Unified endpoints
GET  /api/library                    // Combined YouTube + uploads
GET  /api/transcripts                // All transcripts
GET  /api/search                     // Search across all content
```

---

## Implementation Roadmap

### Phase 1: Foundation (2-3 weeks)

#### Week 1: Database & Backend Setup
- [x] Create new database tables for uploads
- [ ] Add source_type tracking to transcripts
- [ ] Create unified content views
- [ ] Update models and types

#### Week 2-3: Upload Infrastructure
- [ ] Implement file upload API endpoints
- [ ] Add file validation and storage
- [ ] Create upload processing queue
- [ ] Integrate with existing transcription pipeline

### Phase 2: Processing Integration (2-3 weeks)

#### Week 4-5: Unified Pipeline
- [ ] Enhance processor to handle both sources
- [ ] Update Pub/Sub message formats
- [ ] Implement source-aware status tracking
- [ ] Test parallel processing of both types

#### Week 6: Frontend Foundation
- [ ] Add upload UI components
- [ ] Create source toggle navigation
- [ ] Implement drag-and-drop upload
- [ ] Add upload progress tracking

### Phase 3: Feature Parity (2-3 weeks)

#### Week 7-8: Library & Search
- [ ] Build unified content library view
- [ ] Implement cross-source search
- [ ] Add filtering and sorting
- [ ] Create folder organization

#### Week 9: Polish & Testing
- [ ] End-to-end testing both flows
- [ ] Performance optimization
- [ ] Error handling improvements
- [ ] Documentation updates

### Phase 4: Advanced Features (Optional, 2-4 weeks)

#### Weeks 10-11: Enhanced Upload Features
- [ ] Batch upload support
- [ ] Advanced file management
- [ ] Export in multiple formats
- [ ] Custom vocabulary support

#### Weeks 12-13: Business Features
- [ ] Usage tracking per source
- [ ] Tiered pricing for uploads
- [ ] Storage management
- [ ] Analytics dashboard

---

## Migration Strategy

### Zero-Disruption Approach
1. **No Breaking Changes**: All existing YouTube functionality continues working
2. **Feature Addition**: Upload capability added as new feature
3. **Gradual Adoption**: Users can choose when to use upload features
4. **Data Preservation**: All existing YouTube transcripts remain accessible

### Rollout Plan
```
Week 1-3: Backend development (invisible to users)
Week 4-6: Beta testing with limited users
Week 7-8: Gradual rollout with feature flags
Week 9+:  Full availability
```

---

## Business Model

### Pricing Tiers (Enhanced)

#### Free Tier
```
YouTube Processing:
- 10 videos/month
- Public videos only

Upload Processing:
- 30 minutes/month
- Basic accuracy
```

#### Pro Tier ($29/month)
```
YouTube Processing:
- 100 videos/month
- Playlist support
- Channel sync

Upload Processing:
- 500 minutes/month
- High accuracy
- All file formats
```

#### Business Tier ($99/month)
```
YouTube Processing:
- Unlimited videos
- Bulk processing
- Priority queue

Upload Processing:
- 2000 minutes/month
- Premium features
- API access
```

---

## Technical Considerations

### Performance Optimization
- **Shared Processing Pool**: Both YouTube and uploads use same workers
- **Priority Queuing**: Tier-based priority for both sources
- **Resource Allocation**: Dynamic scaling based on total load

### Storage Strategy
```
GCS Buckets:
├── youtube-content/        # Existing YouTube downloads
├── upload-content/         # New uploaded files
├── transcripts/           # Unified transcript storage
│   ├── youtube/
│   └── uploads/
└── temp-processing/       # Shared temporary files
```

### Security Considerations
- **YouTube**: Existing security model unchanged
- **Uploads**: File validation, virus scanning, size limits
- **Access Control**: Source-aware permissions
- **Data Isolation**: User content strictly separated

---

## Success Metrics

### Adoption Metrics
- **Upload Feature Usage**: >30% of users try upload within first month
- **Dual-Source Users**: >20% use both YouTube and upload features
- **Processing Volume**: 60% YouTube, 40% uploads after 6 months

### Technical Metrics
- **Processing Time**: Same SLA for both sources
- **Success Rate**: >99% for both YouTube and uploads
- **System Uptime**: >99.9% availability

### Business Metrics
- **Revenue Growth**: 40% increase from upload tier upgrades
- **User Retention**: 10% improvement with dual features
- **Market Expansion**: 25% new users from upload-only use cases

---

## Risk Mitigation

### Technical Risks
1. **Processing Overload**: Implement source-based rate limiting
2. **Storage Costs**: Tiered retention policies
3. **Complexity**: Maintain clear separation of concerns

### Business Risks
1. **User Confusion**: Clear UI/UX distinction between sources
2. **Support Burden**: Comprehensive documentation and tooltips
3. **Feature Creep**: Phased rollout with feedback loops

---

## Conclusion

This hybrid approach maximizes the value of our existing YouTube infrastructure while expanding into the broader transcription market. By supporting both YouTube videos and file uploads, we create a comprehensive platform that serves multiple user segments without sacrificing any existing functionality.

The implementation can be done incrementally with zero disruption to current users, while opening new revenue streams and reducing platform dependency risks.

**Next Steps**:
1. Review and approve hybrid design
2. Begin Phase 1 backend implementation
3. Create feature flags for gradual rollout
4. Prepare user communication for new features

**Total Timeline**: 8-9 weeks to full implementation
**Investment**: Incremental development on existing infrastructure
**Expected ROI**: 40% revenue increase within 6 months