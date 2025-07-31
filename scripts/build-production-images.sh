#!/bin/bash

# Build and Push Production Docker Images
# This script builds all Docker images for production deployment

set -e  # Exit on any error

echo "🐳 Building Production Docker Images..."

# Configuration
REGISTRY="registry.llmexpert.io"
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
    -t $REGISTRY/rag-widget/api-service:$VERSION \
    -t $REGISTRY/rag-widget/api-service:latest \
    -f Dockerfile .

# Build PostgreSQL with pgvector
print_status "Building PostgreSQL with pgvector..."
docker build \
    --platform linux/amd64 \
    -t $REGISTRY/rag-widget/postgres:$VERSION \
    -t $REGISTRY/rag-widget/postgres:latest \
    -f database/Dockerfile ./database

# Build Frontend (if landing page repo is available)
if [ -d "/home/rgann/test-landing-page" ]; then
    print_status "Building Frontend..."
    docker build \
        --platform linux/amd64 \
        -t $REGISTRY/rag-widget/frontend:$VERSION \
        -t $REGISTRY/rag-widget/frontend:latest \
        /home/rgann/test-landing-page
else
    print_error "Frontend source not found at /home/rgann/test-landing-page"
    print_error "Please ensure the landing page repository is available"
    exit 1
fi

# Build Chat Copilot WebAPI (if available)
if [ -d "/home/rgann/chat-copilot" ]; then
    print_status "Building Chat Copilot WebAPI..."
    docker build \
        --platform linux/amd64 \
        -t $REGISTRY/rag-widget/chat-copilot-webapi:$VERSION \
        -t $REGISTRY/rag-widget/chat-copilot-webapi:latest \
        -f /home/rgann/chat-copilot/docker/webapi/Dockerfile \
        /home/rgann/chat-copilot
else
    print_error "Chat Copilot source not found at /home/rgann/chat-copilot"
    print_error "Please ensure the chat-copilot repository is available"
    exit 1
fi

# Build YouTube Video Transcriptor (if available)
# Note: This would need the transcriptor repository/code
print_status "YouTube Video Transcriptor build skipped - please build manually if available"
print_status "Expected image: $REGISTRY/rag-widget/youtube-video-transcriptor:$VERSION"

# Push all images
print_status "Pushing images to registry..."

IMAGES=(
    "$REGISTRY/rag-widget/api-service:$VERSION"
    "$REGISTRY/rag-widget/api-service:latest"
    "$REGISTRY/rag-widget/postgres:$VERSION"
    "$REGISTRY/rag-widget/postgres:latest"
    "$REGISTRY/rag-widget/frontend:$VERSION"
    "$REGISTRY/rag-widget/frontend:latest"
    "$REGISTRY/rag-widget/chat-copilot-webapi:$VERSION"
    "$REGISTRY/rag-widget/chat-copilot-webapi:latest"
)

for image in "${IMAGES[@]}"; do
    print_status "Pushing $image..."
    docker push "$image"
done

# Create multi-arch manifest (optional, for better compatibility)
print_status "Creating multi-architecture manifests..."
for service in api-service postgres frontend chat-copilot-webapi; do
    print_status "Creating manifest for $service..."
    docker manifest create \
        $REGISTRY/rag-widget/$service:$VERSION \
        $REGISTRY/rag-widget/$service:$VERSION || true
    docker manifest push $REGISTRY/rag-widget/$service:$VERSION || true
done

print_success "All images built and pushed successfully!"

echo ""
print_status "📋 Built Images:"
echo "   • $REGISTRY/rag-widget/api-service:$VERSION"
echo "   • $REGISTRY/rag-widget/postgres:$VERSION"
echo "   • $REGISTRY/rag-widget/frontend:$VERSION"
echo "   • $REGISTRY/rag-widget/chat-copilot-webapi:$VERSION"
echo "   • $REGISTRY/rag-widget/youtube-video-transcriptor:$VERSION (manual build required)"

echo ""
print_status "🚀 Next Steps:"
echo "   1. Ensure all secrets are configured in kubernetes/production/secrets.yml"
echo "   2. Run ./scripts/production-deploy.sh to deploy to production"
echo "   3. Update DNS records to point llmexpert.io to the load balancer IP"

print_success "Build completed! 🎉"