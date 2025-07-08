# Deploying Transcript to Vector Integration

This guide walks through deploying the complete transcript-to-vector integration that enables YouTube video transcripts to be stored as searchable vectors in Qdrant.

## Prerequisites

- GCP project with appropriate permissions
- Kubernetes cluster running
- All services deployed (API, Chat-Copilot, Qdrant, Transcription)
- `gcloud` CLI installed and authenticated

## Step 1: Create GCP Pub/Sub Infrastructure

Run the setup script to create the `video-processing-results` topic and subscription:

```bash
cd /home/rgann/rag-widget
./scripts/setup-gcp-pubsub-results-topic.sh
```

This script will:
- Create `video-processing-results` topic
- Create `video-processing-results-sub` subscription
- Configure IAM permissions
- Test the setup

## Step 2: Install Dependencies

### API Service Dependencies

```bash
cd /home/rgann/rag-widget
npm install @google-cloud/storage
```

### Build API Service

```bash
npm run build
```

## Step 3: Build and Push Docker Images

### API Service

```bash
# Build the API service image
docker build -t rag-widget-api-service:latest .

# If using a registry, tag and push:
# docker tag rag-widget-api-service:latest gcr.io/rag-widget/api-service:latest
# docker push gcr.io/rag-widget/api-service:latest
```

### Transcription Service

```bash
cd /home/rgann/youtube-video-transcriptor
docker build -t youtube-video-transcriptor:optimized .

# If using a registry:
# docker tag youtube-video-transcriptor:optimized gcr.io/rag-widget/youtube-video-transcriptor:latest
# docker push gcr.io/rag-widget/youtube-video-transcriptor:latest
```

### Chat-Copilot (if modified)

```bash
cd /home/rgann/chat-copilot
# Follow chat-copilot build instructions
```

## Step 4: Deploy Updated Services

### Apply Kubernetes Configurations

```bash
cd /home/rgann/rag-widget

# Apply updated ConfigMap (already has TRANSCRIPTION_RESULTS_TOPIC)
kubectl apply -f kubernetes/gcp-config-transcription.yml

# Deploy updated API service
kubectl apply -f kubernetes/api-service.yml

# Deploy updated transcription service
kubectl apply -f kubernetes/youtube-video-transcriptor.yml
```

### Deploy Chat-Copilot Updates

```bash
cd /home/rgann/chat-copilot
# Apply chat-copilot deployment with new endpoint
kubectl apply -f deployment/chat-copilot.yaml
```

## Step 5: Verify Deployments

### Check Pod Status

```bash
# Check all pods are running
kubectl get pods

# Check specific services
kubectl get pods -l app=api-service
kubectl get pods -l app=youtube-video-transcriptor
kubectl get pods -l app=chat-copilot-webapi
```

### Check Logs

```bash
# API Service logs - should see "Transcript memory service started"
kubectl logs -l app=api-service --tail=50

# Transcription service logs - should see "Results publishing enabled"
kubectl logs -l app=youtube-video-transcriptor --tail=50

# Chat-Copilot logs
kubectl logs -l app=chat-copilot-webapi --tail=50
```

## Step 6: Test the Integration

### 1. Process a Test Video

Use the dashboard to select and process a video. Monitor the logs:

```bash
# Watch transcription service progress
kubectl logs -f -l app=youtube-video-transcriptor

# In another terminal, watch API service for memory import
kubectl logs -f -l app=api-service | grep -E "(transcript|memory|import)"
```

### 2. Verify Pub/Sub Messages

```bash
# Check if messages are being published to results topic
gcloud pubsub subscriptions pull video-processing-results-sub --limit=1 --auto-ack
```

### 3. Check Qdrant Collection

Access Qdrant dashboard and verify:
- Collection exists: `cc-{userId}-{channelId}-default`
- Vectors are being added (point count > 0)
- Metadata includes video information

### 4. Test Chat Integration

Use the chat interface to ask questions about the processed video content.

## Configuration Reference

### Environment Variables

**API Service:**
- `GCP_PUBSUB_RESULTS_TOPIC`: Set via ConfigMap to `video-processing-results`
- `KERNEL_API_URL`: Internal URL to chat-copilot (e.g., `http://chat-copilot-webapi:3080`)

**Transcription Service:**
- `RESULTS_TOPIC_ID`: Set via ConfigMap to `video-processing-results`
- `PROGRESS_TOPIC_ID`: Existing progress topic

**Chat-Copilot:**
- No new environment variables needed (uses existing configuration)

## Troubleshooting

### Issue: "Results publishing disabled"
**Solution:** Ensure `RESULTS_TOPIC_ID` is set in transcription service deployment

### Issue: "Failed to download transcript from GCS"
**Solution:** Check service account has Storage Object Viewer permission on bucket

### Issue: "Chat-copilot API error: 404"
**Solution:** Verify chat-copilot has the new `/api/memory/import-transcript` endpoint

### Issue: "No vectors in Qdrant collection"
**Solution:** 
1. Check API service logs for import errors
2. Verify chat-copilot can connect to Qdrant
3. Check collection name format matches

### Issue: WebSocket not showing progress 90-100%
**Solution:** Verify transcript memory service events are being broadcast

## Monitoring

### Key Metrics to Monitor

1. **Pub/Sub Metrics:**
   - Messages published to `video-processing-results`
   - Subscription acknowledgment rate
   - Message backlog

2. **API Service Metrics:**
   - Transcript downloads from GCS
   - Chat-copilot API call success rate
   - Memory import duration

3. **Qdrant Metrics:**
   - Collection point count growth
   - Query performance

### Log Patterns to Watch

```bash
# Successful flow
"Published completion result to video-processing-results"
"Processing transcript for video"
"Importing N transcript segments to chat-copilot"
"Successfully imported transcript for video"
"Broadcasting transcript import success"
```

## Rollback Plan

If issues occur:

1. **Revert Transcription Service:**
   ```bash
   # Remove RESULTS_TOPIC_ID to disable completion publishing
   kubectl set env deployment/youtube-video-transcriptor RESULTS_TOPIC_ID-
   ```

2. **Stop Memory Service:**
   ```bash
   # Scale down API service temporarily
   kubectl scale deployment/api-service --replicas=0
   # Fix issues
   # Scale back up
   kubectl scale deployment/api-service --replicas=1
   ```

3. **Restore Previous Images:**
   ```bash
   # If using versioned images
   kubectl set image deployment/api-service api-service=rag-widget-api-service:previous
   kubectl set image deployment/youtube-video-transcriptor youtube-video-transcriptor=youtube-video-transcriptor:previous
   ```

## Success Indicators

✅ Transcription completes at 90% progress  
✅ Completion messages published to results topic  
✅ API service downloads transcripts from GCS  
✅ Chat-copilot import endpoint returns success  
✅ Vectors appear in Qdrant collection  
✅ Progress updates from 90% to 100% via WebSocket  
✅ Chat can answer questions about video content  

## Next Steps

After successful deployment:

1. Monitor system for 24-48 hours
2. Check vector quality by testing chat responses
3. Set up alerts for failed imports
4. Document average import times for capacity planning
5. Consider batch processing optimizations