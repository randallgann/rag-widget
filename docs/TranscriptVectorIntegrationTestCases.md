# Transcript to Vector Integration - Test Cases

This document provides specific test cases to validate the transcript-to-vector integration functionality.

## Test Environment Setup

### Prerequisites
- [ ] All services deployed and running
- [ ] GCP Pub/Sub infrastructure created
- [ ] Test YouTube videos identified (short ones for faster testing)
- [ ] Qdrant dashboard accessible
- [ ] Chat interface accessible

### Test Data
Use these test videos for consistent testing:

**Short Video (2-3 minutes)**:
- Good for initial testing and debugging
- Should complete full pipeline in 5-10 minutes

**Medium Video (5-10 minutes)**:
- Good for testing chunking and concurrent processing
- Should complete in 15-20 minutes

**Long Video (20+ minutes)**:
- Good for performance and stress testing
- Should complete in 30-45 minutes

## Test Cases

### TC01: Basic Integration Flow
**Objective**: Verify the complete transcript-to-vector pipeline works end-to-end

**Steps**:
1. Select a short test video (2-3 minutes)
2. Click "Process Video" in dashboard
3. Monitor progress indicators
4. Verify completion

**Expected Results**:
- [ ] Progress goes from 0% to 90% (transcription phase)
- [ ] Progress pauses briefly at 90%
- [ ] Progress continues from 90% to 100% (memory import phase)
- [ ] Final status shows "completed"
- [ ] No errors in logs

**Monitoring Commands**:
```bash
# Terminal 1 - Watch transcription progress
kubectl logs -f -l app=youtube-video-transcriptor | grep -E '(progress|%|stage)'

# Terminal 2 - Watch memory import
kubectl logs -f -l app=api-service | grep -i 'memory\|import\|transcript'
```

### TC02: Pub/Sub Message Flow
**Objective**: Verify completion messages are published and consumed correctly

**Steps**:
1. Start monitoring Pub/Sub messages before processing
2. Process a test video
3. Capture and analyze completion message

**Expected Results**:
- [ ] Completion message published to `video-processing-results` topic
- [ ] Message contains required fields:
  - [ ] `message_id` (long integer)
  - [ ] `video_id` (YouTube video ID)
  - [ ] `status: "completed"`
  - [ ] `transcript_location` (GCS path)
  - [ ] `timestamp`
- [ ] API service consumes message and starts import

**Monitoring Commands**:
```bash
# Monitor Pub/Sub messages
gcloud pubsub subscriptions pull video-processing-results-sub --auto-ack --limit=1 --format="value(message.data)" | base64 -d | jq .
```

### TC03: GCS Transcript Download
**Objective**: Verify API service can download transcripts from GCS

**Steps**:
1. After transcription completes, verify transcript exists in GCS
2. Monitor API service logs during import
3. Check for successful download

**Expected Results**:
- [ ] Transcript file exists at expected GCS path: `gs://rag-widget-transcription-outputs/{message_id}/results/transcript_{video_id}.json`
- [ ] API service successfully downloads transcript
- [ ] Transcript format is valid JSON with segments

**Verification Commands**:
```bash
# Check GCS files
gsutil ls gs://rag-widget-transcription-outputs/*/results/

# Check API service logs
kubectl logs -l app=api-service | grep -i 'download\|gcs\|transcript'
```

### TC04: Chat-Copilot Import
**Objective**: Verify chat-copilot successfully imports transcript segments

**Steps**:
1. Monitor chat-copilot logs during import
2. Verify import endpoint receives data
3. Check for successful processing

**Expected Results**:
- [ ] Chat-copilot receives POST request to `/api/memory/import-transcript`
- [ ] Request contains valid transcript data
- [ ] Import returns success response
- [ ] KernelMemory processes segments

**Monitoring Commands**:
```bash
# Chat-copilot logs
kubectl logs -f -l app=chat-copilot-webapi | grep -i 'import\|transcript\|memory'
```

### TC05: Qdrant Vector Storage
**Objective**: Verify vectors are correctly stored in Qdrant with proper metadata

**Steps**:
1. Run Qdrant validation script after processing
2. Check collection creation and vector count
3. Verify metadata structure

**Expected Results**:
- [ ] Collection created with name: `cc-{userId}-{channelId}-default`
- [ ] Vector count matches number of transcript segments
- [ ] Vector size is 1536 (text-embedding-ada-002)
- [ ] Distance metric is Cosine
- [ ] Metadata includes all required fields

**Validation Commands**:
```bash
# Run validation script
./scripts/validate-qdrant-vectors.sh

# Manual check via Qdrant dashboard
# Access at http://localhost:6333 or cluster IP
```

### TC06: Chat Functionality
**Objective**: Verify chat can answer questions using the imported transcript vectors

**Steps**:
1. Access chat interface for the processed video's channel
2. Ask specific questions about the video content
3. Verify responses are relevant and accurate

**Expected Results**:
- [ ] Chat responds to questions about video content
- [ ] Responses contain information from the transcript
- [ ] Source citations reference the video
- [ ] Response quality is reasonable

**Test Questions** (adjust based on your test video):
- "What was discussed in the video?"
- "Can you summarize the main points?"
- "What did they say about [specific topic]?"

### TC07: Error Handling
**Objective**: Verify system handles failures gracefully

**Test Scenarios**:

**TC07a: Transcription Failure**
1. Process a video that will fail (private video, deleted video, etc.)
2. Verify error handling

Expected Results:
- [ ] Failure status published to results topic
- [ ] API service receives failure message
- [ ] No memory import attempted
- [ ] Error displayed in dashboard

**TC07b: Memory Import Failure**
1. Temporarily make chat-copilot unavailable
2. Process a video through transcription
3. Verify import failure handling

Expected Results:
- [ ] API service detects chat-copilot unavailability
- [ ] Video status updated to "failed" at 90%
- [ ] Error message broadcast via WebSocket
- [ ] System remains stable

### TC08: Concurrent Processing
**Objective**: Verify system handles multiple videos processing simultaneously

**Steps**:
1. Start processing 2-3 videos at the same time
2. Monitor resource usage and progress
3. Verify all complete successfully

**Expected Results**:
- [ ] All videos process to completion
- [ ] No resource conflicts or deadlocks
- [ ] Progress tracking works for all videos
- [ ] Vectors stored correctly for all videos

### TC09: Large Video Processing
**Objective**: Verify system handles longer videos efficiently

**Steps**:
1. Process a 20+ minute video
2. Monitor memory usage and performance
3. Verify scaling behavior

**Expected Results**:
- [ ] Video processes successfully
- [ ] Memory usage remains reasonable
- [ ] Progress tracking is accurate
- [ ] Vector count scales with video length
- [ ] Chat performance remains good with large vector sets

### TC10: System Recovery
**Objective**: Verify system recovers properly after restarts

**Steps**:
1. Start processing a video
2. Restart API service during memory import phase
3. Verify recovery behavior

**Expected Results**:
- [ ] System restarts cleanly
- [ ] In-progress videos are handled appropriately
- [ ] New videos can be processed normally
- [ ] No data corruption or inconsistencies

## Performance Benchmarks

### Expected Processing Times
- **Short Video (2-3 min)**: Total ~5-10 minutes
  - Transcription: ~4-8 minutes (to 90%)
  - Memory Import: ~1-2 minutes (90-100%)
- **Medium Video (5-10 min)**: Total ~15-20 minutes
- **Long Video (20+ min)**: Total ~30-45 minutes

### Resource Usage
- **API Service**: ~200-500MB RAM during import
- **Transcription Service**: ~1-2GB RAM during processing
- **Chat-Copilot**: ~500MB-1GB RAM during embedding generation

## Success Criteria

### Functional Requirements
- [ ] ✅ All test cases pass
- [ ] ✅ End-to-end processing completes successfully
- [ ] ✅ Vectors stored with correct metadata
- [ ] ✅ Chat can answer questions about processed videos
- [ ] ✅ Error handling works properly

### Performance Requirements
- [ ] ✅ Processing time within expected ranges
- [ ] ✅ Memory usage within acceptable limits
- [ ] ✅ System handles concurrent processing
- [ ] ✅ Chat response time < 5 seconds

### Quality Requirements
- [ ] ✅ Chat responses are relevant and accurate
- [ ] ✅ Vector search returns appropriate results
- [ ] ✅ Progress tracking is accurate and real-time
- [ ] ✅ Error messages are helpful and actionable

## Troubleshooting Guide

### Common Issues and Solutions

**Issue**: Progress stuck at 90%
- **Check**: API service logs for memory import errors
- **Solution**: Verify chat-copilot connectivity and configuration

**Issue**: No vectors in Qdrant
- **Check**: Chat-copilot logs for import failures
- **Solution**: Verify Qdrant configuration and permissions

**Issue**: Chat doesn't find video content
- **Check**: Collection naming and metadata format
- **Solution**: Verify collection name pattern and search parameters

**Issue**: Slow processing
- **Check**: Resource usage and concurrent job limits
- **Solution**: Adjust replica counts and resource limits

## Test Execution Checklist

### Pre-Test Setup
- [ ] All services running and healthy
- [ ] Test data prepared (video URLs)
- [ ] Monitoring tools ready
- [ ] Dashboard accessible

### During Testing
- [ ] Monitor logs in real-time
- [ ] Capture screenshots of progress
- [ ] Document any errors or anomalies
- [ ] Measure performance metrics

### Post-Test Validation
- [ ] Run validation scripts
- [ ] Check Qdrant collections
- [ ] Test chat functionality
- [ ] Document results and issues

### Test Report
- [ ] Document test execution results
- [ ] List any failed test cases
- [ ] Provide recommendations for fixes
- [ ] Sign off on integration readiness