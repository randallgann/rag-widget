#!/bin/bash

# Setup GCP Resources for YouTube Video Transcription Service
# This script creates the necessary GCP resources for the transcription service

set -e  # Exit on any error

echo "🚀 Setting up GCP resources for YouTube Video Transcription Service..."

# Configuration
PROJECT_ID="rag-widget"
REGION="us-central1"

# Function to check if gcloud command exists
command_exists() {
    command -v "$1" >/dev/null 2>&1
}

# Check required tools
if ! command_exists gcloud; then
    echo "❌ gcloud CLI is not installed or not in PATH"
    exit 1
fi

# Authenticate and set project
echo "🔐 Setting up GCP authentication..."
gcloud config set project $PROJECT_ID

echo "📋 Enabling required APIs..."
gcloud services enable pubsub.googleapis.com
gcloud services enable storage.googleapis.com
gcloud services enable iam.googleapis.com
gcloud services enable cloudresourcemanager.googleapis.com

echo "📢 Creating Pub/Sub topics..."

# Create topics for video processing
gcloud pubsub topics create video-processing-requests || echo "Topic video-processing-requests already exists"
gcloud pubsub topics create video-processing-progress || echo "Topic video-processing-progress already exists"  
gcloud pubsub topics create video-processing-results || echo "Topic video-processing-results already exists"

echo "📮 Creating Pub/Sub subscriptions..."

# Create subscriptions for video processing
gcloud pubsub subscriptions create video-processing-requests-sub \
    --topic=video-processing-requests \
    --ack-deadline=600 \
    --message-retention-duration=7d \
    --expiration-period=never || echo "Subscription video-processing-requests-sub already exists"

gcloud pubsub subscriptions create video-processing-progress-sub \
    --topic=video-processing-progress \
    --ack-deadline=60 \
    --message-retention-duration=1d \
    --expiration-period=never || echo "Subscription video-processing-progress-sub already exists"

gcloud pubsub subscriptions create video-processing-results-sub \
    --topic=video-processing-results \
    --ack-deadline=60 \
    --message-retention-duration=1d \
    --expiration-period=never || echo "Subscription video-processing-results-sub already exists"

echo "🪣 Creating Cloud Storage buckets..."

# Create buckets for transcription service
gsutil mb -p $PROJECT_ID -c STANDARD -l $REGION gs://rag-widget-transcription-outputs/ || echo "Bucket rag-widget-transcription-outputs already exists"
gsutil mb -p $PROJECT_ID -c STANDARD -l $REGION gs://rag-widget-video-processing-temp/ || echo "Bucket rag-widget-video-processing-temp already exists"
gsutil mb -p $PROJECT_ID -c STANDARD -l $REGION gs://rag-widget-processing-logs/ || echo "Bucket rag-widget-processing-logs already exists"

echo "🗂️ Setting up bucket lifecycle policies..."

# Create lifecycle policy for temp bucket (delete files after 7 days)
cat > /tmp/temp-bucket-lifecycle.json << 'EOF'
{
  "lifecycle": {
    "rule": [
      {
        "action": {"type": "Delete"},
        "condition": {
          "age": 7,
          "matchesStorageClass": ["STANDARD"]
        }
      }
    ]
  }
}
EOF

gsutil lifecycle set /tmp/temp-bucket-lifecycle.json gs://rag-widget-video-processing-temp/

# Create lifecycle policy for logs bucket (delete files after 30 days)
cat > /tmp/logs-bucket-lifecycle.json << 'EOF'
{
  "lifecycle": {
    "rule": [
      {
        "action": {"type": "Delete"},
        "condition": {
          "age": 30,
          "matchesStorageClass": ["STANDARD"]
        }
      }
    ]
  }
}
EOF

gsutil lifecycle set /tmp/logs-bucket-lifecycle.json gs://rag-widget-processing-logs/

echo "👤 Creating service account for transcription service..."

# Create service account for transcription service
gcloud iam service-accounts create transcription-service \
    --display-name="YouTube Video Transcription Service" \
    --description="Service account for processing YouTube video transcriptions" || echo "Service account transcription-service already exists"

SERVICE_ACCOUNT_EMAIL="transcription-service@${PROJECT_ID}.iam.gserviceaccount.com"

echo "🔑 Assigning IAM roles..."

# Assign necessary roles to service account
gcloud projects add-iam-policy-binding $PROJECT_ID \
    --member="serviceAccount:${SERVICE_ACCOUNT_EMAIL}" \
    --role="roles/pubsub.subscriber"

gcloud projects add-iam-policy-binding $PROJECT_ID \
    --member="serviceAccount:${SERVICE_ACCOUNT_EMAIL}" \
    --role="roles/pubsub.publisher"

gcloud projects add-iam-policy-binding $PROJECT_ID \
    --member="serviceAccount:${SERVICE_ACCOUNT_EMAIL}" \
    --role="roles/storage.objectCreator"

gcloud projects add-iam-policy-binding $PROJECT_ID \
    --member="serviceAccount:${SERVICE_ACCOUNT_EMAIL}" \
    --role="roles/storage.objectViewer"

gcloud projects add-iam-policy-binding $PROJECT_ID \
    --member="serviceAccount:${SERVICE_ACCOUNT_EMAIL}" \
    --role="roles/storage.objectDeleter"

echo "🗝️ Creating service account key..."

# Create and download service account key
gcloud iam service-accounts keys create transcription-sa-key.json \
    --iam-account=$SERVICE_ACCOUNT_EMAIL

echo "📊 Verifying setup..."

echo "✅ Pub/Sub Topics:"
gcloud pubsub topics list --filter="name:video-processing"

echo "✅ Pub/Sub Subscriptions:"
gcloud pubsub subscriptions list --filter="name:video-processing"

echo "✅ Cloud Storage Buckets:"
gsutil ls | grep "rag-widget.*processing\|rag-widget.*transcription"

echo "✅ Service Account:"
gcloud iam service-accounts list --filter="email:transcription-service@"

echo ""
echo "🎯 Setup complete! Next steps:"
echo "1. Upload transcription-sa-key.json to Kubernetes secrets"
echo "2. Update gcp-secrets.yml with the new service account key"
echo "3. Deploy the youtube-video-transcriptor service"
echo ""
echo "📁 Service account key saved as: transcription-sa-key.json"
echo "🔒 Remember to keep this file secure and delete it after uploading to Kubernetes"