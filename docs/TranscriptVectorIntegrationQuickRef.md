# Transcript to Vector Integration - Quick Reference

## Architecture Overview

```
Video Processing Pipeline:
YouTube Video → Transcription (0-90%) → Vector Storage (90-100%) → Chat-Ready

Services Involved:
1. Transcription Service: Downloads video, transcribes, saves to GCS
2. API Service: Monitors completion, downloads transcript, sends to chat-copilot  
3. Chat-Copilot: Generates embeddings, stores in Qdrant
4. Qdrant: Stores vectors for semantic search
```

## Message Flow

```
transcription-service
    ↓ (publishes completion at 90%)
video-processing-results (Pub/Sub topic)
    ↓ (subscription)
api-service (TranscriptMemoryService)
    ↓ (downloads from GCS)
    ↓ (HTTP POST)
chat-copilot (/api/memory/import-transcript)
    ↓ (KernelMemory pipeline)
qdrant (cc-userId-channelId-default collection)
```

## Key Components

### 1. Transcription Service Changes
- **File**: `cloud-vm-processor.py`
- **New Function**: `publish_completion_result()`
- **Progress**: Stops at 90% instead of 100%
- **Environment**: `RESULTS_TOPIC_ID=video-processing-results`

### 2. API Service Components
- **New Service**: `TranscriptMemoryService`
- **Location**: `src/services/transcription/transcriptMemoryService.ts`
- **Dependencies**: `@google-cloud/storage`
- **Environment**: `GCP_PUBSUB_RESULTS_TOPIC=video-processing-results`

### 3. Chat-Copilot Endpoint
- **New Controller**: `TranscriptImportController`
- **Endpoint**: `POST /api/memory/import-transcript`
- **Auth**: Standard authorization required
- **Collection**: Uses existing QdrantCollectionManager

## Environment Variables

### API Service
```bash
GCP_PUBSUB_RESULTS_TOPIC=video-processing-results
KERNEL_API_URL=http://chat-copilot-webapi:3080
```

### Transcription Service
```bash
RESULTS_TOPIC_ID=video-processing-results
PROGRESS_TOPIC_ID=video-processing-progress
```

## GCS Paths

**Transcript Location Format:**
```
gs://rag-widget-transcription-outputs/{message_id}/results/transcript_{video_id}.json
```

**Example:**
```
gs://rag-widget-transcription-outputs/1234567890123456789/results/transcript_dQw4w9WgXcQ.json
```

## Quick Commands

### Create Pub/Sub Infrastructure
```bash
./scripts/setup-gcp-pubsub-results-topic.sh
```

### Check Service Logs
```bash
# Transcription service
kubectl logs -l app=youtube-video-transcriptor --tail=100

# API service (memory imports)
kubectl logs -l app=api-service --tail=100 | grep -i memory

# Chat-copilot
kubectl logs -l app=chat-copilot-webapi --tail=100
```

### Test Pub/Sub
```bash
# Publish test message
echo '{"video_id":"test","status":"completed"}' | gcloud pubsub topics publish video-processing-results --message=-

# Pull messages
gcloud pubsub subscriptions pull video-processing-results-sub --auto-ack --limit=5
```

### Monitor Progress
```bash
# Watch for completion messages
kubectl logs -f -l app=youtube-video-transcriptor | grep -E "(90%|completed|results)"

# Watch for import activity
kubectl logs -f -l app=api-service | grep -E "(transcript|memory|import|qdrant)"
```

## Status Progression

1. **0-90%**: Transcription Service
   - Download (0-10%)
   - Chunking (10-20%)
   - Uploading chunks (20-30%)
   - Transcription (30-95%)
   - Finalizing (95-97%)
   - Cleanup (97-90%)

2. **90-100%**: Memory Import (API Service)
   - Memory import starting (90%)
   - Generating embeddings (95%)
   - Storing vectors (97%)
   - Completed (100%)

## Error Handling

### Transcription Failures
- Published to results topic with `status: "failed"`
- API service skips import
- Video remains at failed status

### Import Failures
- Video status updated to "failed" at 90%
- Error broadcast via WebSocket
- Manual retry possible

## WebSocket Events

### From TranscriptMemoryService
```javascript
// Progress updates
{
  type: 'memory_import',
  databaseId: 'uuid',
  processingStatus: 'processing',
  processingProgress: 95,
  processingStage: 'generating_embeddings'
}

// Success
{
  type: 'transcript_imported',
  videoId: 'youtube_id',
  collectionName: 'cc-userId-channelId-default',
  segmentsImported: 42
}

// Error
{
  type: 'transcript_import_error',
  videoId: 'youtube_id',
  error: 'Failed to connect to chat-copilot'
}
```

## Troubleshooting Checklist

- [ ] Pub/Sub topic exists: `video-processing-results`
- [ ] Service account has Pub/Sub Publisher/Subscriber roles
- [ ] Service account has Storage Object Viewer on transcripts bucket
- [ ] RESULTS_TOPIC_ID set in transcription service
- [ ] GCP_PUBSUB_RESULTS_TOPIC set in API service
- [ ] Chat-copilot endpoint accessible from API service
- [ ] Qdrant accessible from chat-copilot
- [ ] Collection naming matches pattern: `cc-{userId}-{channelId}-default`