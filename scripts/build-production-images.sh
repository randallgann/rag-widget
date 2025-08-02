#!/bin/bash

# Build and Push Production Docker Images
# This script builds all Docker images for production deployment

set -e  # Exit on any error

echo "🐳 Building Production Docker Images..."

# Configuration
REGISTRY="ganntek/llmexpert.io"
VERSION="${1:-latest}"  # Use provided version or default to 'latest'
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Color codes
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

print_status() {
    echo -e "${BLUE}[INFO]${NC} $1"
}

print_error() {
    echo -e "${RED}[ERROR]${NC} $1"
}

print_success() {
    echo -e "${GREEN}[SUCCESS]${NC} $1"
}

# Check if Docker is running
if ! docker info >/dev/null 2>&1; then
    print_error "Docker is not running or not accessible"
    exit 1
fi

# Login to registry (if not already logged in)
print_status "Checking registry authentication..."
if ! docker info | grep -q "Username:"; then
    print_status "Please login to your registry:"
    docker login $REGISTRY
fi

cd "$PROJECT_ROOT"

# Build API Service
print_status "Building API Service..."
docker build \
    --platform linux/amd64 \
    --build-arg NODE_ENV=production \
    -t $REGISTRY:api-service-$VERSION \
    -t $REGISTRY:api-service-latest \
    -f Dockerfile .

# Build PostgreSQL with pgvector
print_status "Building PostgreSQL with pgvector..."
docker build \
    --platform linux/amd64 \
    -t $REGISTRY:postgres-$VERSION \
    -t $REGISTRY:postgres-latest \
    -f database/Dockerfile ./database

# Get user home directory
USER_HOME=$(eval echo ~$USER)

# Build Frontend (if landing page repo is available)
# Check multiple possible locations
LANDING_PAGE_DIR=""
if [ -d "$USER_HOME/landing-page" ]; then
    LANDING_PAGE_DIR="$USER_HOME/landing-page"
elif [ -d "$USER_HOME/test-landing-page" ]; then
    LANDING_PAGE_DIR="$USER_HOME/test-landing-page"
elif [ -d "$USER_HOME/rag-widget-landing-page" ]; then
    LANDING_PAGE_DIR="$USER_HOME/rag-widget-landing-page"
fi

if [ -n "$LANDING_PAGE_DIR" ]; then
    print_status "Building Frontend from $LANDING_PAGE_DIR..."
    docker build \
        --platform linux/amd64 \
        -t $REGISTRY:frontend-$VERSION \
        -t $REGISTRY:frontend-latest \
        "$LANDING_PAGE_DIR"
else
    print_error "Frontend source not found in $USER_HOME"
    print_error "Please ensure the landing page repository is available at one of:"
    print_error "  - $USER_HOME/landing-page"
    print_error "  - $USER_HOME/test-landing-page"
    print_error "  - $USER_HOME/rag-widget-landing-page"
    exit 1
fi

# Build Chat Copilot WebAPI (if available)
# Check multiple possible locations
CHAT_COPILOT_DIR=""
if [ -d "$USER_HOME/chat-copilot" ]; then
    CHAT_COPILOT_DIR="$USER_HOME/chat-copilot"
elif [ -d "$USER_HOME/rag-widget-chat-copilot" ]; then
    CHAT_COPILOT_DIR="$USER_HOME/rag-widget-chat-copilot"
fi

if [ -n "$CHAT_COPILOT_DIR" ]; then
    print_status "Building Chat Copilot WebAPI from $CHAT_COPILOT_DIR..."
    docker build \
        --platform linux/amd64 \
        -t $REGISTRY:chat-copilot-webapi-$VERSION \
        -t $REGISTRY:chat-copilot-webapi-latest \
        -f "$CHAT_COPILOT_DIR/docker/webapi/Dockerfile" \
        "$CHAT_COPILOT_DIR"
else
    print_error "Chat Copilot source not found in $USER_HOME"
    print_error "Please ensure the chat-copilot repository is available at one of:"
    print_error "  - $USER_HOME/chat-copilot"
    print_error "  - $USER_HOME/rag-widget-chat-copilot"
    exit 1
fi

# Build YouTube Video Transcriptor
VIDEO_PROCESSING_DIR=""
if [ -d "$USER_HOME/video-processing-service" ]; then
    VIDEO_PROCESSING_DIR="$USER_HOME/video-processing-service"
elif [ -d "$USER_HOME/youtube-video-transcriptor" ]; then
    VIDEO_PROCESSING_DIR="$USER_HOME/youtube-video-transcriptor"
fi

if [ -n "$VIDEO_PROCESSING_DIR" ]; then
    print_status "Building YouTube Video Transcriptor from $VIDEO_PROCESSING_DIR..."
    docker build \
        --platform linux/amd64 \
        -t $REGISTRY:youtube-video-transcriptor-$VERSION \
        -t $REGISTRY:youtube-video-transcriptor-latest \
        -f "$VIDEO_PROCESSING_DIR/Dockerfile.optimized" \
        "$VIDEO_PROCESSING_DIR"
else
    print_error "Video processing service not found in $USER_HOME"
    print_error "Please clone the video processing service repository:"
    print_error "  cd $USER_HOME"
    print_error "  git clone <video-processing-service-repo-url> video-processing-service"
    exit 1
fi

# Push all images
print_status "Pushing images to registry..."

IMAGES=(
    "$REGISTRY:api-service-$VERSION"
    "$REGISTRY:api-service-latest"
    "$REGISTRY:postgres-$VERSION"
    "$REGISTRY:postgres-latest"
    "$REGISTRY:frontend-$VERSION"
    "$REGISTRY:frontend-latest"
    "$REGISTRY:chat-copilot-webapi-$VERSION"
    "$REGISTRY:chat-copilot-webapi-latest"
    "$REGISTRY:youtube-video-transcriptor-$VERSION"
    "$REGISTRY:youtube-video-transcriptor-latest"
)

for image in "${IMAGES[@]}"; do
    print_status "Pushing $image..."
    docker push "$image"
done

# Create multi-arch manifest (optional, for better compatibility)
print_status "Creating multi-architecture manifests..."
for service in api-service postgres frontend chat-copilot-webapi youtube-video-transcriptor; do
    print_status "Creating manifest for $service..."
    docker manifest create \
        $REGISTRY:$service-$VERSION \
        $REGISTRY:$service-$VERSION || true
    docker manifest push $REGISTRY:$service-$VERSION || true
done

print_success "All images built and pushed successfully!"

echo ""
print_status "📋 Built Images:"
echo "   • $REGISTRY:api-service-$VERSION"
echo "   • $REGISTRY:postgres-$VERSION"
echo "   • $REGISTRY:frontend-$VERSION"
echo "   • $REGISTRY:chat-copilot-webapi-$VERSION"
echo "   • $REGISTRY:youtube-video-transcriptor-$VERSION"

echo ""
print_status "🚀 Next Steps:"
echo "   1. Ensure all secrets are configured in kubernetes/production/secrets.yml"
echo "   2. Run ./scripts/production-deploy.sh to deploy to production"
echo "   3. Update DNS records to point llmexpert.io to the load balancer IP"

print_success "Build completed! 🎉"