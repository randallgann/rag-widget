# YouTube Video Transcription Service Deployment Guide

This guide documents how to deploy the YouTube Video Transcription service into the existing RAG Widget Kubernetes cluster.

## Architecture Overview

The integration adds a 6th microservice to the existing 5-service architecture:

**Existing Services:**
1. Frontend Service (port 3003)
2. API Service (port 3001)
3. Chat Copilot WebAPI (port 3080)
4. PostgreSQL (port 5432)
5. Qdrant (port 6333)

**New Service:**
6. **YouTube Video Transcriptor** - Processes YouTube videos and generates transcripts

## How It Works

1. **Triggering**: Video processing requests are sent to the `video-processing-requests` Pub/Sub topic
2. **Processing**: The transcriptor service listens to the subscription and processes videos
3. **Updates**: Progress updates are published to `video-processing-progress` topic
4. **UI Updates**: Existing `videoProcStatusSubscriber` in API service receives updates and pushes to dashboard via WebSocket
5. **Output**: Transcripts are saved to GCS bucket `rag-widget-transcription-outputs`

## Prerequisites

Before deploying, ensure you have:

1. **GCP Resources** (run the setup script):
   ```bash
   ./scripts/setup-gcp-transcription-resources.sh
   ```

2. **Service Account Key**: After running the script, you'll have a `transcription-sa-key.json` file

3. **Replicate API Token**: Get from https://replicate.com/account

## Deployment Steps

### 1. Update Secrets

First, create the transcription secrets:

```bash
# Base64 encode the service account key
cat transcription-sa-key.json | base64 -w 0 > transcription-sa-key.b64

# Create the secrets file
cat > kubernetes/transcription-secrets.yml << EOF
apiVersion: v1
kind: Secret
metadata:
  name: transcription-secrets
type: Opaque
data:
  transcription-sa-key.json: $(cat transcription-sa-key.b64)
  replicate-api-token: $(echo -n "YOUR_REPLICATE_TOKEN" | base64)
EOF

# Apply the secrets
kubectl apply -f kubernetes/transcription-secrets.yml

# Clean up sensitive files
rm transcription-sa-key.json transcription-sa-key.b64
```

### 2. Build the Docker Image

Build the transcription service image in Minikube:

```bash
# Use Minikube's Docker daemon
eval $(minikube docker-env)

# Build the image
cd /home/rgann/youtube-video-transcriptor
docker build -t youtube-video-transcriptor:latest .
```

### 3. Deploy to Kubernetes

Use the enhanced deployment script:

```bash
cd /home/rgann/rag-widget
./scripts/deploy-minikube-with-transcription.sh
```

Or deploy individually:

```bash
# Apply configurations
kubectl apply -f kubernetes/gcp-config-transcription.yml
kubectl apply -f kubernetes/youtube-video-transcriptor.yml
kubectl apply -f kubernetes/transcriptor-hpa.yml
kubectl apply -f kubernetes/transcriptor-monitoring.yml
kubectl apply -f kubernetes/transcriptor-ingress.yml
```

### 4. Verify Deployment

Check that everything is running:

```bash
# Check pods
kubectl get pods -l app=youtube-video-transcriptor

# Check service
kubectl get service youtube-video-transcriptor

# Check HPA
kubectl get hpa transcriptor-hpa

# Check logs
kubectl logs -l app=youtube-video-transcriptor --follow
```

## Testing the Integration

### 1. Send a Test Video Request

Use the existing send-video-request script:

```bash
cd /home/rgann/youtube-video-transcriptor
python send-video-request.py --project rag-widget --video "https://www.youtube.com/watch?v=YOUR_VIDEO_ID"
```

### 2. Monitor Progress

The dashboard will automatically show progress updates via the existing WebSocket connection.

### 3. Check Results

Transcripts will be uploaded to GCS:
```bash
gsutil ls gs://rag-widget-transcription-outputs/
```

## Configuration Options

### Environment Variables (in kubernetes/gcp-config-transcription.yml):

- `MAX_CONCURRENT_JOBS`: Number of videos to process simultaneously (default: 3)
- `PROCESSING_TIMEOUT`: Max time per video in seconds (default: 3600)
- `DEFAULT_MODEL_TYPE`: Either "openai" or "fast" (default: openai)
- `USE_WAV_FORMAT`: Convert to WAV before processing (default: true)

### Auto-scaling Configuration

The HPA is configured to:
- Scale from 0 to 10 pods
- Scale up when queue depth > 5 messages per pod
- Scale down after 5 minutes of low activity

## Monitoring

### Health Check
```bash
curl -k https://rag-widget.local/transcriptor/health
```

### Metrics (if Prometheus is installed)
```bash
curl -k https://rag-widget.local/transcriptor/metrics
```

### Dashboard
The Grafana dashboard (if configured) will show:
- Jobs processed per second
- Processing duration
- Queue depth
- Error rates
- Resource usage

## Troubleshooting

### Common Issues

1. **Pods not starting**
   - Check secrets: `kubectl describe secret transcription-secrets`
   - Check logs: `kubectl logs -l app=youtube-video-transcriptor`

2. **No messages being processed**
   - Verify subscription exists: `gcloud pubsub subscriptions list`
   - Check service account permissions

3. **High memory usage**
   - Adjust resource limits in deployment
   - Check if audio files are being cleaned up

4. **Slow processing**
   - Check Replicate API quotas
   - Consider using "fast" model type
   - Increase MAX_CONCURRENT_JOBS

## Integration Points

The transcription service integrates with your existing system through:

1. **Pub/Sub Topics**:
   - Receives: `video-processing-requests`
   - Publishes: `video-processing-progress`

2. **Cloud Storage**:
   - Outputs: `rag-widget-transcription-outputs`
   - Temp: `rag-widget-video-processing-temp`

3. **Existing Services**:
   - No direct API integration needed
   - Progress updates flow through existing `videoProcStatusSubscriber`
   - Dashboard updates via existing WebSocket infrastructure

## Cost Considerations

- **Compute**: ~$0.12/hour per pod (with preemptible nodes)
- **Replicate API**: ~$0.0023/second of audio
- **Storage**: Minimal (temp files auto-delete after 7 days)
- **Estimated**: ~$0.25 per video processed

## Next Steps

1. Consider implementing transcript storage in your database
2. Add transcript search functionality to the dashboard
3. Integrate transcripts with the Chat Copilot service for Q&A
4. Set up production deployment with proper domain and TLS