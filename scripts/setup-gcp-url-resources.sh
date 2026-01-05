#!/bin/bash

# Setup GCP Resources for URL Content Crawling Service
# This script creates the necessary GCP resources for URL crawling and processing.
#
# Resources created:
# - Pub/Sub topic: url-processing-requests (for processing queue)
# - Pub/Sub subscription: url-processing-requests-sub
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

echo -e "${BLUE}🌐 Setting up GCP resources for URL Content Crawling Service...${NC}"
echo ""

# Configuration
PROJECT_ID="${GCP_PROJECT_ID:-rag-widget}"
REGION="${GCP_REGION:-us-central1}"
SERVICE_ACCOUNT_EMAIL="${GCP_SERVICE_ACCOUNT:-pub-sub-publisher@${PROJECT_ID}.iam.gserviceaccount.com}"

# Topic and subscription names
URL_TOPIC="url-processing-requests"
URL_SUBSCRIPTION="url-processing-requests-sub"

print_status "Configuration:"
echo "  Project ID: $PROJECT_ID"
echo "  Region: $REGION"
echo "  Service Account: $SERVICE_ACCOUNT_EMAIL"
echo "  URL Topic: $URL_TOPIC"
echo "  URL Subscription: $URL_SUBSCRIPTION"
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

echo ""
print_status "Creating Pub/Sub topic for URL processing..."

# Create URL processing topic
if gcloud pubsub topics describe $URL_TOPIC --project=$PROJECT_ID >/dev/null 2>&1; then
    print_warning "Topic $URL_TOPIC already exists"
else
    gcloud pubsub topics create $URL_TOPIC --project=$PROJECT_ID
    print_success "Created topic $URL_TOPIC"
fi

echo ""
print_status "Creating Pub/Sub subscription..."

# Create subscription for URL processing
if gcloud pubsub subscriptions describe $URL_SUBSCRIPTION --project=$PROJECT_ID >/dev/null 2>&1; then
    print_warning "Subscription $URL_SUBSCRIPTION already exists"
else
    gcloud pubsub subscriptions create $URL_SUBSCRIPTION \
        --topic=$URL_TOPIC \
        --project=$PROJECT_ID \
        --ack-deadline=600 \
        --message-retention-duration=7d \
        --expiration-period=never
    print_success "Created subscription $URL_SUBSCRIPTION"
fi

echo ""
print_status "Setting IAM permissions..."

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
echo -e "${GREEN}✅ Pub/Sub Topic:${NC}"
gcloud pubsub topics describe $URL_TOPIC --project=$PROJECT_ID --format="value(name)" 2>/dev/null || echo "  (topic not found)"

echo ""
echo -e "${GREEN}✅ Pub/Sub Subscription:${NC}"
gcloud pubsub subscriptions describe $URL_SUBSCRIPTION --project=$PROJECT_ID --format="value(name)" 2>/dev/null || echo "  (subscription not found)"

echo ""
echo -e "${GREEN}🎉 Setup complete!${NC}"
echo ""
echo "Resources created/verified:"
echo "  📢 Topic: ${URL_TOPIC}"
echo "  📮 Subscription: ${URL_SUBSCRIPTION}"
echo ""
echo "Environment variables to set in your deployment:"
echo "  URL_PROCESSING_TOPIC=${URL_TOPIC}"
echo "  URL_PROCESSING_SUBSCRIPTION=${URL_SUBSCRIPTION}"
echo ""
