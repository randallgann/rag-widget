#!/bin/bash

# Setup GCP Resources for Document Upload Processing Service
# This script creates the necessary GCP resources for uploading and processing
# documents (PDF, DOCX, TXT) in addition to audio/video files.
#
# Resources created:
# - Cloud Storage bucket: rag-widget-uploads (for storing uploaded files)
# - Pub/Sub topic: upload-processing-requests (for processing queue)
# - Pub/Sub subscription: upload-processing-requests-sub
# - IAM permissions for the service account

set -e  # Exit on any error

# Color codes for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

print_status() {
    echo -e "${BLUE}[INFO]${NC} $1"
}

print_success() {
    echo -e "${GREEN}[SUCCESS]${NC} $1"
}

print_warning() {
    echo -e "${YELLOW}[WARNING]${NC} $1"
}

print_error() {
    echo -e "${RED}[ERROR]${NC} $1"
}

echo -e "${BLUE}🚀 Setting up GCP resources for Document Upload Processing Service...${NC}"
echo ""

# Configuration
PROJECT_ID="${GCP_PROJECT_ID:-rag-widget}"
REGION="${GCP_REGION:-us-central1}"
SERVICE_ACCOUNT_EMAIL="${GCP_SERVICE_ACCOUNT:-pub-sub-publisher@${PROJECT_ID}.iam.gserviceaccount.com}"

# Bucket and topic names
UPLOAD_BUCKET="rag-widget-uploads"
UPLOAD_TOPIC="upload-processing-requests"
UPLOAD_SUBSCRIPTION="upload-processing-requests-sub"

print_status "Configuration:"
echo "  Project ID: $PROJECT_ID"
echo "  Region: $REGION"
echo "  Service Account: $SERVICE_ACCOUNT_EMAIL"
echo "  Upload Bucket: $UPLOAD_BUCKET"
echo "  Upload Topic: $UPLOAD_TOPIC"
echo ""

# Function to check if gcloud command exists
command_exists() {
    command -v "$1" >/dev/null 2>&1
}

# Check required tools
if ! command_exists gcloud; then
    print_error "gcloud CLI is not installed or not in PATH"
    exit 1
fi

# Set project
print_status "Setting GCP project to $PROJECT_ID..."
gcloud config set project $PROJECT_ID

# Enable required APIs
print_status "Enabling required APIs..."
gcloud services enable pubsub.googleapis.com --quiet || true
gcloud services enable storage.googleapis.com --quiet || true
gcloud services enable iam.googleapis.com --quiet || true

echo ""
print_status "Creating Cloud Storage bucket for uploads..."

# Create upload bucket
if gcloud storage buckets describe gs://${UPLOAD_BUCKET} --project=$PROJECT_ID >/dev/null 2>&1; then
    print_warning "Bucket gs://${UPLOAD_BUCKET} already exists"
else
    gcloud storage buckets create gs://${UPLOAD_BUCKET} \
        --project=$PROJECT_ID \
        --location=$REGION \
        --uniform-bucket-level-access
    print_success "Created bucket gs://${UPLOAD_BUCKET}"
fi

# Set lifecycle policy for upload bucket (delete files after 30 days to manage storage costs)
print_status "Setting lifecycle policy for upload bucket..."
cat > /tmp/upload-bucket-lifecycle.json << 'EOF'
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

gcloud storage buckets update gs://${UPLOAD_BUCKET} --lifecycle-file=/tmp/upload-bucket-lifecycle.json
print_success "Lifecycle policy set (files deleted after 30 days)"

# Set CORS policy for upload bucket (needed for browser uploads)
print_status "Setting CORS policy for upload bucket..."
cat > /tmp/upload-bucket-cors.json << 'EOF'
[
  {
    "origin": ["*"],
    "method": ["GET", "HEAD", "PUT", "POST", "DELETE"],
    "responseHeader": ["Content-Type", "Content-Length", "Content-Range"],
    "maxAgeSeconds": 3600
  }
]
EOF

gcloud storage buckets update gs://${UPLOAD_BUCKET} --cors-file=/tmp/upload-bucket-cors.json
print_success "CORS policy set"

echo ""
print_status "Creating Pub/Sub topic for upload processing..."

# Create upload processing topic
if gcloud pubsub topics describe $UPLOAD_TOPIC --project=$PROJECT_ID >/dev/null 2>&1; then
    print_warning "Topic $UPLOAD_TOPIC already exists"
else
    gcloud pubsub topics create $UPLOAD_TOPIC --project=$PROJECT_ID
    print_success "Created topic $UPLOAD_TOPIC"
fi

echo ""
print_status "Creating Pub/Sub subscription..."

# Create subscription for upload processing
if gcloud pubsub subscriptions describe $UPLOAD_SUBSCRIPTION --project=$PROJECT_ID >/dev/null 2>&1; then
    print_warning "Subscription $UPLOAD_SUBSCRIPTION already exists"
else
    gcloud pubsub subscriptions create $UPLOAD_SUBSCRIPTION \
        --topic=$UPLOAD_TOPIC \
        --project=$PROJECT_ID \
        --ack-deadline=600 \
        --message-retention-duration=7d \
        --expiration-period=never
    print_success "Created subscription $UPLOAD_SUBSCRIPTION"
fi

echo ""
print_status "Setting IAM permissions..."

# Grant service account access to the upload bucket
print_status "Granting storage.objectAdmin role on upload bucket..."
gcloud storage buckets add-iam-policy-binding gs://${UPLOAD_BUCKET} \
    --member="serviceAccount:${SERVICE_ACCOUNT_EMAIL}" \
    --role="roles/storage.objectAdmin" \
    --quiet 2>/dev/null || print_warning "IAM binding may already exist"
print_success "Storage permissions granted"

# Grant Pub/Sub permissions if not already granted at project level
print_status "Ensuring Pub/Sub permissions..."
gcloud projects add-iam-policy-binding $PROJECT_ID \
    --member="serviceAccount:${SERVICE_ACCOUNT_EMAIL}" \
    --role="roles/pubsub.publisher" \
    --quiet 2>/dev/null || true

gcloud projects add-iam-policy-binding $PROJECT_ID \
    --member="serviceAccount:${SERVICE_ACCOUNT_EMAIL}" \
    --role="roles/pubsub.subscriber" \
    --quiet 2>/dev/null || true
print_success "Pub/Sub permissions granted"

echo ""
print_status "Verifying setup..."

echo ""
echo -e "${GREEN}✅ Cloud Storage Bucket:${NC}"
gcloud storage buckets describe gs://${UPLOAD_BUCKET} --format="value(name,location)" 2>/dev/null || echo "  (bucket not found)"

echo ""
echo -e "${GREEN}✅ Pub/Sub Topic:${NC}"
gcloud pubsub topics describe $UPLOAD_TOPIC --project=$PROJECT_ID --format="value(name)" 2>/dev/null || echo "  (topic not found)"

echo ""
echo -e "${GREEN}✅ Pub/Sub Subscription:${NC}"
gcloud pubsub subscriptions describe $UPLOAD_SUBSCRIPTION --project=$PROJECT_ID --format="value(name)" 2>/dev/null || echo "  (subscription not found)"

echo ""
echo -e "${GREEN}✅ IAM Bindings for ${SERVICE_ACCOUNT_EMAIL}:${NC}"
gcloud storage buckets get-iam-policy gs://${UPLOAD_BUCKET} --format=json 2>/dev/null | \
    grep -A2 "${SERVICE_ACCOUNT_EMAIL}" | head -5 || echo "  (checking IAM...)"

# Cleanup temp files
rm -f /tmp/upload-bucket-lifecycle.json /tmp/upload-bucket-cors.json

echo ""
echo -e "${GREEN}🎉 Setup complete!${NC}"
echo ""
echo "Resources created/verified:"
echo "  📦 Bucket: gs://${UPLOAD_BUCKET}"
echo "  📢 Topic: ${UPLOAD_TOPIC}"
echo "  📮 Subscription: ${UPLOAD_SUBSCRIPTION}"
echo ""
echo "Environment variables to set in your deployment:"
echo "  GCS_UPLOAD_BUCKET=${UPLOAD_BUCKET}"
echo "  UPLOAD_PROCESSING_TOPIC=${UPLOAD_TOPIC}"
echo "  UPLOAD_PROCESSING_SUBSCRIPTION=${UPLOAD_SUBSCRIPTION}"
echo ""
