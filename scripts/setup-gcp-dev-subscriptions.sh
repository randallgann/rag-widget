#!/bin/bash

# Setup GCP Pub/Sub Topics and Subscriptions for Development Environment
# This script creates COMPLETELY SEPARATE topics and subscriptions for dev
# to ensure complete isolation from production.
#
# Video Processing:
#   Dev topics: video-processing-requests-dev, video-processing-progress-dev, video-processing-results-dev
#   Dev subscriptions: video-processing-requests-dev-sub, video-processing-progress-dev-sub, video-processing-results-dev-sub
#
# Document Upload Processing:
#   Dev topics: upload-processing-requests-dev
#   Dev subscriptions: upload-processing-requests-dev-sub
#
# URL Content Crawling:
#   Dev topics: url-processing-requests-dev
#   Dev subscriptions: url-processing-requests-dev-sub
#
# This ensures that messages published in dev ONLY go to dev, and vice versa for production.

set -e  # Exit on any error

echo "=============================================="
echo "Setting up GCP Pub/Sub for DEVELOPMENT environment"
echo "=============================================="
echo ""
echo "This will create SEPARATE topics and subscriptions for dev."
echo "Dev and production will be completely isolated."
echo ""

# Configuration
PROJECT_ID="rag-widget"

# Function to check if gcloud command exists
command_exists() {
    command -v "$1" >/dev/null 2>&1
}

# Check required tools
if ! command_exists gcloud; then
    echo "ERROR: gcloud CLI is not installed or not in PATH"
    exit 1
fi

# Set project
echo "Setting GCP project to $PROJECT_ID..."
gcloud config set project $PROJECT_ID

echo ""
echo "Step 1: Creating DEVELOPMENT Pub/Sub topics..."
echo "------------------------------------------------"

# Create dev topics (separate from production)
echo "Creating video-processing-requests-dev topic..."
gcloud pubsub topics create video-processing-requests-dev \
    --labels=environment=dev 2>/dev/null || echo "  Topic already exists"

echo "Creating video-processing-progress-dev topic..."
gcloud pubsub topics create video-processing-progress-dev \
    --labels=environment=dev 2>/dev/null || echo "  Topic already exists"

echo "Creating video-processing-results-dev topic..."
gcloud pubsub topics create video-processing-results-dev \
    --labels=environment=dev 2>/dev/null || echo "  Topic already exists"

echo ""
echo "Step 2: Creating DEVELOPMENT Pub/Sub subscriptions..."
echo "------------------------------------------------------"

# Create dev subscription for video processing requests
# This is the main subscription that the transcriptor listens to
echo "Creating video-processing-requests-dev-sub..."
gcloud pubsub subscriptions create video-processing-requests-dev-sub \
    --topic=video-processing-requests-dev \
    --ack-deadline=600 \
    --message-retention-duration=7d \
    --expiration-period=never \
    --labels=environment=dev 2>/dev/null || echo "  Subscription already exists"

# Create dev subscription for progress updates
# This is used by the API service to receive progress updates
echo "Creating video-processing-progress-dev-sub..."
gcloud pubsub subscriptions create video-processing-progress-dev-sub \
    --topic=video-processing-progress-dev \
    --ack-deadline=60 \
    --message-retention-duration=1d \
    --expiration-period=never \
    --labels=environment=dev 2>/dev/null || echo "  Subscription already exists"

# Create dev subscription for results
# This is used by the API service to receive completion notifications
echo "Creating video-processing-results-dev-sub..."
gcloud pubsub subscriptions create video-processing-results-dev-sub \
    --topic=video-processing-results-dev \
    --ack-deadline=60 \
    --message-retention-duration=1d \
    --expiration-period=never \
    --labels=environment=dev 2>/dev/null || echo "  Subscription already exists"

echo ""
echo "Step 3: Creating DEVELOPMENT Upload Processing resources..."
echo "------------------------------------------------------------"

# Create dev topic for upload/document processing requests
echo "Creating upload-processing-requests-dev topic..."
gcloud pubsub topics create upload-processing-requests-dev \
    --labels=environment=dev 2>/dev/null || echo "  Topic already exists"

# Create dev subscription for upload processing
# This is used by the document processor to receive upload processing requests
echo "Creating upload-processing-requests-dev-sub..."
gcloud pubsub subscriptions create upload-processing-requests-dev-sub \
    --topic=upload-processing-requests-dev \
    --ack-deadline=600 \
    --message-retention-duration=7d \
    --expiration-period=never \
    --labels=environment=dev 2>/dev/null || echo "  Subscription already exists"

echo ""
echo "Step 4: Creating DEVELOPMENT URL Content Crawling resources..."
echo "--------------------------------------------------------------"

# Create dev topic for URL content crawling requests
echo "Creating url-processing-requests-dev topic..."
gcloud pubsub topics create url-processing-requests-dev \
    --labels=environment=dev 2>/dev/null || echo "  Topic already exists"

# Create dev subscription for URL processing
# This is used by the URL content processor to receive URL crawling requests
echo "Creating url-processing-requests-dev-sub..."
gcloud pubsub subscriptions create url-processing-requests-dev-sub \
    --topic=url-processing-requests-dev \
    --ack-deadline=600 \
    --message-retention-duration=7d \
    --expiration-period=never \
    --labels=environment=dev 2>/dev/null || echo "  Subscription already exists"

echo ""
echo "Step 5: Verifying setup..."
echo "--------------------------"
echo ""
echo "Development topics:"
gcloud pubsub topics list --filter="labels.environment=dev" --format="table(name)"

echo ""
echo "Development subscriptions:"
gcloud pubsub subscriptions list --filter="labels.environment=dev" --format="table(name,topic)"

echo ""
echo "=============================================="
echo "Setup complete!"
echo "=============================================="
echo ""
echo "Dev environment is now COMPLETELY ISOLATED from production:"
echo ""
echo "  Video Processing:"
echo "  DEV Topics:                              PROD Topics:"
echo "  - video-processing-requests-dev          - video-processing-requests"
echo "  - video-processing-progress-dev          - video-processing-progress"
echo "  - video-processing-results-dev           - video-processing-results"
echo ""
echo "  Document Upload Processing:"
echo "  DEV Topics:                              PROD Topics:"
echo "  - upload-processing-requests-dev         - upload-processing-requests"
echo ""
echo "  URL Content Crawling:"
echo "  DEV Topics:                              PROD Topics:"
echo "  - url-processing-requests-dev            - url-processing-requests"
echo ""
echo "Messages published in dev will ONLY be received by dev services."
echo "Messages published in prod will ONLY be received by prod services."
echo ""
echo "Next steps:"
echo "1. The kubernetes/dev/gcp-config.yml has already been updated with dev topic/subscription names"
echo ""
echo "2. Apply the config and restart services in Minikube:"
echo "   kubectl apply -f kubernetes/gcp-config-transcription.yml"
echo "   kubectl rollout restart deployment youtube-video-transcriptor"
echo "   kubectl rollout restart deployment api-service"
