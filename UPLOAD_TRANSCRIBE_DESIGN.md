# Upload & Transcribe Service - Design Document

## Executive Summary

**Pivot Strategy**: Transform from YouTube video processing to a direct upload & transcribe service, eliminating legal risks while maintaining the core transcription infrastructure.

**Key Benefits**:
- ✅ Legally compliant and commercially viable
- ✅ No platform dependency or ToS violations  
- ✅ Faster processing (no YouTube download bottlenecks)
- ✅ Better user experience and reliability
- ✅ Higher quality input (user controls source quality)
- ✅ Broader market appeal (podcasts, meetings, interviews, etc.)

---

## Current State Analysis

### What We Keep (85% of infrastructure)
- ✅ **Transcription Pipeline**: Replicate Whisper API integration
- ✅ **Audio Processing**: Chunking, format conversion
- ✅ **Database Schema**: User management, processing status
- ✅ **API Service**: Authentication, status tracking
- ✅ **Vector Storage**: Qdrant for semantic search
- ✅ **WebSocket Updates**: Real-time progress notifications
- ✅ **Cloud Storage**: GCS buckets for temporary files
- ✅ **Pub/Sub Architecture**: Scalable job processing
- ✅ **Kubernetes Deployment**: Production infrastructure

### What We Replace
- ❌ **YouTube Integration**: yt-dlp, channel management
- ❌ **YouTube-specific UI**: Channel lists, video browsing
- ❌ **YouTube Metadata**: Video titles, descriptions from YT API

### What We Add
- 🆕 **File Upload System**: Multi-format audio/video support
- 🆕 **Upload Management**: Progress, validation, storage
- 🆕 **File Processing**: Format detection, conversion pipeline
- 🆕 **Enhanced Metadata**: User-provided titles, descriptions
- 🆕 **File Organization**: Folders, tags, collections

---

## Technical Architecture

### 1. File Upload System

#### Supported Formats
**Audio Formats** (Primary):
- MP3, WAV, FLAC, AAC, OGG, M4A
- Maximum: 500MB per file, 4 hours duration

**Video Formats** (Audio Extraction):
- MP4, AVI, MOV, MKV, WMV, WEBM
- Maximum: 2GB per file, 4 hours duration

#### Upload Flow
```
User Upload → Validation → Temporary Storage → Queue Processing → Transcription → Results
```

#### Implementation Details
```typescript
// New upload endpoint
POST /api/uploads
Content-Type: multipart/form-data

{
  file: File,
  title?: string,
  description?: string,
  language?: string, // Auto-detect if not provided
  model?: 'fast' | 'accurate' // Whisper model selection
}

Response: {
  uploadId: string,
  status: 'uploading' | 'processing' | 'completed' | 'failed',
  estimatedDuration: number
}
```

### 2. Enhanced Database Schema

#### New Tables
```sql
-- Replace 'videos' table with 'uploads'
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
  
  -- Processing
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

-- New table for organization
CREATE TABLE folders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id VARCHAR(255) NOT NULL,
  name VARCHAR(255) NOT NULL,
  parent_id UUID REFERENCES folders(id),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Enhanced transcripts table
CREATE TABLE transcripts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  upload_id UUID NOT NULL REFERENCES uploads(id) ON DELETE CASCADE,
  
  -- Transcript content
  full_text TEXT NOT NULL,
  segments JSONB, -- Timestamped segments
  
  -- Processing info
  model_used VARCHAR(100),
  confidence_score FLOAT,
  language_detected VARCHAR(10),
  
  -- Vector embeddings (existing)
  embedding_status VARCHAR(50) DEFAULT 'pending',
  
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
```

### 3. File Processing Pipeline

#### Updated Pub/Sub Topics
```yaml
# Replace YouTube-specific topics
audio-processing-requests:  # Instead of video-processing-requests
  - uploadId
  - filePath
  - metadata
  - processingOptions

audio-processing-progress:  # Instead of video-processing-progress
  - uploadId
  - status
  - progress
  - currentStage

audio-processing-results:   # Instead of video-processing-results
  - uploadId
  - transcriptPath
  - metadata
  - statistics
```

#### Processing Service Updates
```python
# Updated cloud-audio-processor.py (instead of cloud-vm-processor.py)

def process_uploaded_file(upload_data):
    """Process uploaded audio/video file"""
    
    # 1. Download from GCS
    file_path = download_from_gcs(upload_data['filePath'])
    
    # 2. Format detection and validation
    file_info = analyze_file(file_path)
    
    # 3. Audio extraction (if video) or conversion
    audio_path = extract_or_convert_audio(file_path, file_info)
    
    # 4. Existing chunking and transcription logic
    transcript = process_audio_chunks(audio_path)
    
    # 5. Upload results and cleanup
    upload_transcript(transcript)
    cleanup_temp_files()
```

### 4. Updated UI/UX Design

#### New Dashboard Layout
```
┌─────────────────────────────────────────────────┐
│ Upload & Transcribe Dashboard                   │
├─────────────────────────────────────────────────┤
│ [📁 New Upload] [📂 Folders] [🏷️ Tags] [⚙️ Settings] │
├─────────────────────────────────────────────────┤
│                                                 │
│  📤 Drag & Drop Upload Area                     │
│     or click to browse                          │
│     Supported: MP3, MP4, WAV, etc.             │
│     Max: 2GB, 4 hours                          │
│                                                 │
├─────────────────────────────────────────────────┤
│ Recent Uploads                                  │
│ ┌─────────────────────────────────────────────┐ │
│ │ 🎵 Meeting Recording.mp3        ✅ Complete │ │
│ │    📝 View Transcript  🔍 Search  📋 Export │ │
│ │ ⏱️  45:32  |  📅 2 hours ago                │ │
│ └─────────────────────────────────────────────┘ │
│ ┌─────────────────────────────────────────────┐ │
│ │ 🎥 Interview.mp4                🔄 75%      │ │
│ │    ⏳ Processing... (Est. 5 min remaining)  │ │
│ │ ⏱️  32:15  |  📅 15 minutes ago             │ │
│ └─────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────┘
```

#### Upload Process Flow
1. **File Selection**: Drag & drop or file picker
2. **Metadata Input**: Title, description, language selection
3. **Upload Progress**: Real-time progress bar
4. **Processing Status**: Live updates via WebSocket
5. **Results**: Transcript view, search, export options

### 5. Enhanced Features

#### Advanced Upload Options
```typescript
interface UploadOptions {
  // Quality settings
  model: 'fast' | 'accurate' | 'premium';
  
  // Language settings
  sourceLanguage?: string; // Auto-detect if not provided
  translateTo?: string[];   // Translation options
  
  // Processing options
  speakerDiarization: boolean; // Identify different speakers
  customVocabulary?: string[]; // Industry-specific terms
  
  // Output formats
  outputFormats: ('text' | 'srt' | 'vtt' | 'json')[];
  
  // Organization
  folderId?: string;
  tags?: string[];
}
```

#### File Management Features
- **📁 Folder Organization**: Hierarchical folder structure
- **🏷️ Tagging System**: Custom tags for categorization
- **🔍 Search & Filter**: Full-text search across transcripts
- **📊 Analytics**: Processing time, accuracy metrics
- **📋 Bulk Operations**: Batch processing, export
- **🔗 Sharing**: Secure links for transcript sharing

---

## Business Model & Pricing

### Target Market Segments

1. **Content Creators** ($15-50/month)
   - Podcasters, YouTubers, course creators
   - Batch processing, high volume

2. **Business Users** ($25-100/month)
   - Meeting transcription, interviews
   - Team collaboration features

3. **Researchers & Students** ($10-30/month)
   - Academic interviews, lectures
   - Citation and reference tools

4. **Enterprise** ($200-1000/month)
   - Custom integrations, API access
   - Advanced security, compliance

### Pricing Structure

#### Freemium Model
```
🆓 Free Tier:
- 60 minutes/month transcription
- Basic accuracy model
- Standard text output
- 7-day transcript retention

💎 Pro ($29/month):
- 1000 minutes/month
- High accuracy model + fast option
- All output formats (SRT, VTT, JSON)
- Unlimited transcript retention
- Folder organization
- Basic API access

🏢 Business ($99/month):
- 5000 minutes/month
- Premium accuracy model
- Speaker diarization
- Custom vocabulary
- Team collaboration
- Priority processing
- Advanced API access

🏭 Enterprise (Custom):
- Unlimited processing
- On-premise deployment options
- Custom integrations
- SLA guarantees
- Dedicated support
```

#### Pay-Per-Use Option
```
📊 Usage-Based Pricing:
- $0.10 per minute (fast model)
- $0.25 per minute (accurate model)
- $0.50 per minute (premium + diarization)

Bulk Discounts:
- 10+ hours: 20% discount
- 50+ hours: 35% discount
- 100+ hours: 50% discount
```

---

## Implementation Roadmap

### Phase 1: Core Upload System (4-6 weeks)

#### Week 1-2: Backend Infrastructure
- [ ] **File Upload API**: Multipart upload, validation
- [ ] **Database Migration**: New schema, data migration tools
- [ ] **Storage Setup**: GCS buckets, file organization
- [ ] **Processing Updates**: Remove YouTube dependencies

#### Week 3-4: Audio Processing Pipeline
- [ ] **Format Detection**: Audio/video file analysis
- [ ] **Audio Extraction**: Video → audio conversion
- [ ] **Enhanced Validation**: Duration, size, format checks
- [ ] **Error Handling**: Better error messages and recovery

#### Week 5-6: Basic UI Implementation
- [ ] **Upload Interface**: Drag & drop, file picker
- [ ] **Progress Tracking**: Upload and processing status
- [ ] **File Management**: Basic list view, delete functionality
- [ ] **Transcript Viewing**: Display results, basic export

### Phase 2: Enhanced Features (4-6 weeks)

#### Week 7-8: Organization Features
- [ ] **Folder System**: Create, organize, move files
- [ ] **Tagging System**: Add, filter by tags
- [ ] **Search Functionality**: Full-text search across transcripts
- [ ] **Batch Operations**: Select multiple, bulk actions

#### Week 9-10: Advanced Processing
- [ ] **Model Selection**: Fast vs accurate options
- [ ] **Language Detection**: Auto-detect, manual override
- [ ] **Speaker Diarization**: Identify multiple speakers
- [ ] **Custom Vocabulary**: User-defined word lists

#### Week 11-12: User Experience
- [ ] **Dashboard Analytics**: Usage stats, processing history
- [ ] **Export Options**: Multiple formats (SRT, VTT, JSON)
- [ ] **Sharing Features**: Secure transcript links
- [ ] **Mobile Responsive**: Touch-friendly upload interface

### Phase 3: Business Features (4-6 weeks)

#### Week 13-14: Subscription System
- [ ] **Payment Integration**: Stripe/payment processing
- [ ] **Usage Tracking**: Minutes used, billing cycles
- [ ] **Plan Management**: Upgrade, downgrade, cancellation
- [ ] **Usage Limits**: Enforce tier restrictions

#### Week 15-16: API & Integrations
- [ ] **REST API**: Upload, status, results endpoints
- [ ] **API Authentication**: Keys, rate limiting
- [ ] **Webhooks**: Processing completion notifications
- [ ] **Documentation**: API docs, code examples

#### Week 17-18: Enterprise Features
- [ ] **Team Management**: Multi-user accounts
- [ ] **Access Controls**: Permissions, sharing settings
- [ ] **Compliance**: Data retention, privacy controls
- [ ] **Custom Branding**: White-label options

---

## Technical Migration Plan

### 1. Database Migration Strategy

#### Step 1: Schema Evolution
```sql
-- Create new tables alongside existing ones
CREATE TABLE uploads (...);
CREATE TABLE folders (...);

-- Migrate existing video data to uploads format
INSERT INTO uploads (
  id, user_id, title, description, 
  processing_status, created_at, ...
)
SELECT 
  id, user_id, title, description,
  processing_status, created_at, ...
FROM videos
WHERE processing_status = 'completed'; -- Only migrate successful ones
```

#### Step 2: Gradual Cutover
- Deploy new upload system alongside YouTube system
- Feature flag to control which UI users see
- Migrate users in batches
- Retire YouTube features after 100% migration

### 2. Code Migration Strategy

#### Components to Update
```typescript
// Frontend components to modify
- Dashboard.tsx → Add upload interface
- ChannelList.tsx → Replace with FileList.tsx
- VideoProcessor.tsx → Replace with FileUploader.tsx
- VideoStatus.tsx → Rename to UploadStatus.tsx

// Backend services to update
- channelController.ts → uploadController.ts
- videoService.ts → fileProcessingService.ts
- youtubePubSub.ts → audioPubSub.ts

// Keep unchanged (95% reusable)
- Auth system
- WebSocket notifications  
- Transcript processing
- Vector embeddings
- Search functionality
```

#### Migration Steps
1. **Parallel Development**: Build upload system alongside YouTube
2. **Feature Flags**: Control which features are visible
3. **Data Migration**: Convert existing successful transcripts
4. **User Migration**: Gradually move users to new system
5. **Cleanup**: Remove YouTube dependencies

### 3. Infrastructure Updates

#### Kubernetes Changes
```yaml
# Remove YouTube-specific services
# kubernetes/production/youtube-transcriptor-prod.yml → audio-processor-prod.yml

# Add file upload handling
- Upload service for large file handling
- Enhanced storage for original files
- CDN integration for file downloads
```

#### Storage Architecture
```
GCS Bucket Structure:
uploads/
  ├── user-{userId}/
  │   ├── original-files/     # Original uploaded files
  │   ├── processed-audio/    # Extracted/converted audio
  │   ├── transcripts/        # Final transcript files
  │   └── temp/              # Temporary processing files
  └── shared/
      └── export-cache/      # Cached export files
```

---

## Risk Analysis & Mitigation

### Technical Risks

#### 1. Large File Upload Challenges
**Risk**: Users uploading very large files (2GB+)
**Mitigation**: 
- Implement resumable uploads
- Client-side validation before upload
- Progressive upload with chunking
- Clear size/duration limits

#### 2. Processing Queue Overload
**Risk**: High volume of simultaneous uploads
**Mitigation**:
- Queue prioritization by subscription tier
- Auto-scaling for processing pods
- Processing time estimation
- Queue depth monitoring

#### 3. Storage Costs
**Risk**: Storing large volumes of original files
**Mitigation**:
- Automatic cleanup of temp files
- Tiered storage (delete originals after processing)
- Compression of audio files
- User storage limits by tier

### Business Risks

#### 1. Market Competition
**Risk**: Existing transcription services (Rev, Otter.ai)
**Mitigation**:
- Focus on developer-friendly features
- Competitive pricing
- Superior accuracy with latest models
- Open API for integrations

#### 2. User Migration
**Risk**: Existing users leaving during pivot
**Mitigation**:
- Gradual migration, not sudden cutoff
- Migrate existing transcripts to new system
- Clear communication about benefits
- Special pricing for existing users

---

## Success Metrics

### Technical KPIs
- **Upload Success Rate**: >99%
- **Processing Time**: <10% of audio duration
- **Uptime**: >99.9%
- **Accuracy**: >95% (measured against human transcription)

### Business KPIs
- **User Conversion**: >5% free → paid
- **Monthly Churn**: <10%
- **Revenue Growth**: 20% month-over-month
- **Customer Acquisition Cost**: <3x monthly subscription value

### User Experience KPIs
- **Upload Completion Rate**: >95%
- **Time to First Transcript**: <5 minutes (average)
- **User Satisfaction**: >4.5/5 rating
- **Support Ticket Volume**: <2% of users/month

---

## Conclusion

This pivot to an upload & transcribe service addresses all the legal and business concerns with the YouTube approach while leveraging 85% of the existing technical infrastructure. The result is a more sustainable, legally compliant, and user-friendly service that can be confidently offered as a commercial product.

The implementation can be done gradually, allowing for user migration and system validation at each step. The business model is proven (similar to existing services like Rev and Otter.ai) but with competitive advantages in pricing, accuracy, and developer-friendly features.

**Next Steps**:
1. Validate design with stakeholders
2. Begin Phase 1 implementation
3. Set up user feedback channels
4. Prepare migration communication plan

**Total Timeline**: 12-18 weeks to full implementation
**Investment Required**: Primarily development time, minimal new infrastructure costs
**ROI Potential**: High - eliminates legal risks while opening larger market opportunity