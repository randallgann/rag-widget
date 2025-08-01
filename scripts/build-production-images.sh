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

# Build Frontend (if landing page repo is available)
if [ -d "/root/rag-widget-landing-page" ]; then
    print_status "Building Frontend..."
    docker build \
        --platform linux/amd64 \
        -t $REGISTRY:frontend-$VERSION \
        -t $REGISTRY:frontend-latest \
        /root/rag-widget-landing-page
else
    print_error "Frontend source not found at /home/rgann/test-landing-page"
    print_error "Please ensure the landing page repository is available"
    exit 1
fi

# Build Chat Copilot WebAPI (if available)
if [ -d "/root/rag-widget-chat-copilot" ]; then
    print_status "Building Chat Copilot WebAPI..."
    docker build \
        --platform linux/amd64 \
        -t $REGISTRY:chat-copilot-webapi-$VERSION \
        -t $REGISTRY:chat-copilot-webapi-latest \
        -f /root/rag-widget-chat-copilot/docker/webapi/Dockerfile \
        /root/rag-widget-chat-copilot
else
    print_error "Chat Copilot source not found at /root/rag-widget-chat-copilot"
    print_error "Please ensure the chat-copilot repository is available"
    exit 1
fi

# Build YouTube Video Transcriptor
if [ -d "/root/video-processing-service" ]; then
    print_status "Building YouTube Video Transcriptor..."
    docker build \
        --platform linux/amd64 \
        -t $REGISTRY:youtube-video-transcriptor-$VERSION \
        -t $REGISTRY:youtube-video-transcriptor-latest \
        -f /root/video-processing-service/Dockerfile.optimized \
        /root/video-processing-service
else
    print_error "Video processing service not found at /root/video-processing-service"
    print_error "Please clone the video processing service repository:"
    print_error "  cd /root"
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