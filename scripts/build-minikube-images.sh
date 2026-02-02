#!/bin/bash

# Color codes for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Function to print colored output
print_status() {
    echo -e "${BLUE}[INFO]${NC} $1"
}

print_warning() {
    echo -e "${YELLOW}[WARNING]${NC} $1"
}

print_error() {
    echo -e "${RED}[ERROR]${NC} $1"
}

print_success() {
    echo -e "${GREEN}[SUCCESS]${NC} $1"
}

# Available images
AVAILABLE_IMAGES="api-service frontend postgres chat-copilot transcriptor"

# Usage function
usage() {
    echo -e "${BLUE}🏗️  Build Docker Images for Minikube${NC}"
    echo ""
    echo "Usage: $0 [OPTIONS] [IMAGE...]"
    echo ""
    echo "Options:"
    echo "  -h, --help       Show this help message"
    echo "  -l, --list       List available images"
    echo "  -s, --skip-npm   Skip npm build step"
    echo "  -t, --tag TAG    Use custom tag instead of 'latest' (e.g., feature-name)"
    echo ""
    echo "Images:"
    echo "  api-service    Main API service (rag-widget-api-service)"
    echo "  frontend       Landing page (rag-widget-frontend)"
    echo "  postgres       PostgreSQL database (rag-widget-postgres)"
    echo "  chat-copilot   Semantic Kernel service (chat-copilot-webapi)"
    echo "  transcriptor   YouTube transcription service (youtube-video-transcriptor)"
    echo ""
    echo "Examples:"
    echo "  $0                           # Build all images with :latest tag"
    echo "  $0 api-service               # Build only api-service"
    echo "  $0 -t unified-sidebar api-service  # Build api-service with custom tag"
    echo "  $0 -s api-service            # Build api-service, skip npm build"
    echo ""
    exit 0
}

# Parse arguments
SKIP_NPM=false
IMAGE_TAG="latest"
IMAGES_TO_BUILD=()

while [[ $# -gt 0 ]]; do
    case $1 in
        -h|--help)
            usage
            ;;
        -l|--list)
            echo "Available images: $AVAILABLE_IMAGES"
            exit 0
            ;;
        -s|--skip-npm)
            SKIP_NPM=true
            shift
            ;;
        -t|--tag)
            IMAGE_TAG="$2"
            shift 2
            ;;
        api-service|frontend|postgres|chat-copilot|transcriptor)
            IMAGES_TO_BUILD+=("$1")
            shift
            ;;
        *)
            print_error "Unknown option or image: $1"
            echo "Use -h for help"
            exit 1
            ;;
    esac
done

# If no specific images requested, build all
if [[ ${#IMAGES_TO_BUILD[@]} -eq 0 ]]; then
    IMAGES_TO_BUILD=(api-service frontend postgres chat-copilot transcriptor)
fi

echo -e "${BLUE}🏗️  Building Docker Images for Minikube${NC}"
echo ""
print_status "Images to build: ${IMAGES_TO_BUILD[*]}"
print_status "Image tag: ${IMAGE_TAG}"
echo ""

# Check if we need npm build (only for api-service)
should_run_npm() {
    for img in "${IMAGES_TO_BUILD[@]}"; do
        if [[ "$img" == "api-service" ]]; then
            return 0
        fi
    done
    return 1
}

# Check if TypeScript/webpack build is recent (only if building api-service)
if should_run_npm && [[ "$SKIP_NPM" == "false" ]]; then
    if [[ ! -f "dist/app.js" ]] || [[ ! -f "public/js/bundle.js" ]]; then
        print_warning "TypeScript/webpack build files not found or outdated"
        print_status "Running npm run build first..."
        npm run build
        if [[ $? -ne 0 ]]; then
            print_error "npm build failed"
            exit 1
        fi
        print_success "Build completed"
    fi
fi

# Connect to Minikube's Docker daemon
print_status "Connecting to Minikube's Docker daemon..."
eval $(minikube -p minikube docker-env)

# Check if we're connected to Minikube's Docker
if ! docker info > /dev/null 2>&1; then
  print_error "Cannot connect to Minikube's Docker daemon"
  print_error "Make sure Minikube is running: minikube status"
  exit 1
fi

print_success "Connected to Minikube's Docker daemon"
echo ""

# Function to check if image should be built
should_build() {
    local image=$1
    for img in "${IMAGES_TO_BUILD[@]}"; do
        if [[ "$img" == "$image" ]]; then
            return 0
        fi
    done
    return 1
}

# Build api-service image
if should_build "api-service"; then
    print_status "Building api-service image (tag: ${IMAGE_TAG})..."
    docker build -t rag-widget-api-service:${IMAGE_TAG} --build-arg PORT=3001 --build-arg APP_TYPE=api-service -f Dockerfile . >/dev/null 2>&1
    if [[ $? -eq 0 ]]; then
        print_success "api-service image built successfully (rag-widget-api-service:${IMAGE_TAG})"
    else
        print_error "Failed to build api-service image"
        exit 1
    fi
fi

# Build frontend image
if should_build "frontend"; then
    if [ -d "/home/rgann/rag-widget-minikube-cluster/electric-landing-page-template" ]; then
      print_status "Building frontend image (tag: ${IMAGE_TAG})..."
      docker build -t rag-widget-frontend:${IMAGE_TAG} -f /home/rgann/rag-widget-minikube-cluster/electric-landing-page-template/Dockerfile /home/rgann/rag-widget-minikube-cluster/electric-landing-page-template >/dev/null 2>&1
      if [[ $? -eq 0 ]]; then
          print_success "frontend image built successfully (rag-widget-frontend:${IMAGE_TAG})"
      else
          print_error "Failed to build frontend image"
          exit 1
      fi
    else
      print_warning "Frontend directory not found at /home/rgann/rag-widget-minikube-cluster/electric-landing-page-template"
      print_warning "Skipping frontend image build"
    fi
fi

# Build postgres image
if should_build "postgres"; then
    print_status "Building postgres image (tag: ${IMAGE_TAG})..."
    docker build -t rag-widget-postgres:${IMAGE_TAG} -f database/Dockerfile database >/dev/null 2>&1
    if [[ $? -eq 0 ]]; then
        print_success "postgres image built successfully (rag-widget-postgres:${IMAGE_TAG})"
    else
        print_error "Failed to build postgres image"
        exit 1
    fi
fi

# Build chat-copilot-webapi image
if should_build "chat-copilot"; then
    if [ -d "/home/rgann/rag-widget-minikube-cluster/chat-copilot" ]; then
      print_status "Building chat-copilot-webapi image (tag: ${IMAGE_TAG})..."
      docker build -t chat-copilot-webapi:${IMAGE_TAG} -f /home/rgann/rag-widget-minikube-cluster/chat-copilot/docker/webapi/Dockerfile /home/rgann/rag-widget-minikube-cluster/chat-copilot >/dev/null 2>&1
      if [[ $? -eq 0 ]]; then
          print_success "chat-copilot-webapi image built successfully (chat-copilot-webapi:${IMAGE_TAG})"
      else
          print_error "Failed to build chat-copilot-webapi image"
          exit 1
      fi
    else
      print_warning "Chat-copilot directory not found at /home/rgann/rag-widget-minikube-cluster/chat-copilot"
      print_warning "Skipping chat-copilot-webapi image build"
    fi
fi

# Build youtube-video-transcriptor image
if should_build "transcriptor"; then
    if [ -d "/home/rgann/rag-widget-minikube-cluster/youtube-video-transcriptor" ]; then
      # Transcriptor uses 'optimized' as base, append custom tag if not 'latest'
      if [[ "$IMAGE_TAG" == "latest" ]]; then
          TRANSCRIPTOR_TAG="optimized"
      else
          TRANSCRIPTOR_TAG="${IMAGE_TAG}"
      fi
      print_status "Building youtube-video-transcriptor image (tag: ${TRANSCRIPTOR_TAG})..."
      cd /home/rgann/rag-widget-minikube-cluster/youtube-video-transcriptor
      docker build -t youtube-video-transcriptor:${TRANSCRIPTOR_TAG} -f Dockerfile.optimized . >/dev/null 2>&1
      build_result=$?
      cd /home/rgann/rag-widget-minikube-cluster/rag-widget  # Return to main directory
      if [[ $build_result -eq 0 ]]; then
          print_success "youtube-video-transcriptor image built successfully (youtube-video-transcriptor:${TRANSCRIPTOR_TAG})"
      else
          print_error "Failed to build youtube-video-transcriptor image"
          exit 1
      fi
    else
      print_warning "YouTube Video Transcriptor directory not found at /home/rgann/rag-widget-minikube-cluster/youtube-video-transcriptor"
      print_warning "Skipping youtube-video-transcriptor image build"
    fi
fi

echo ""
print_success "🎉 Docker image(s) built successfully!"
echo ""

# Verify images were built
print_status "Images available in Minikube's Docker:"
docker images --format "table {{.Repository}}\t{{.Tag}}\t{{.Size}}" | grep -E "REPOSITORY|rag-widget|chat-copilot|youtube-video"
echo ""

if [[ "$IMAGE_TAG" != "latest" ]]; then
    echo -e "${YELLOW}📦 Custom tag '${IMAGE_TAG}' was used.${NC}"
    echo ""
    echo "To deploy with this tag, update your kubernetes deployment:"
    echo "  kubectl set image deployment/api-service api-service=rag-widget-api-service:${IMAGE_TAG}"
    echo ""
    echo "Or edit the deployment directly:"
    echo "  kubectl edit deployment/api-service"
    echo "  # Change image: rag-widget-api-service:latest to rag-widget-api-service:${IMAGE_TAG}"
    echo ""
    echo "To revert to latest:"
    echo "  kubectl set image deployment/api-service api-service=rag-widget-api-service:latest"
else
    echo "To restart a deployment with the new image:"
    echo "  kubectl rollout restart deployment/<deployment-name>"
    echo ""
    echo "Quick restart commands:"
    echo "  kubectl rollout restart deployment/api-service"
    echo "  kubectl rollout restart deployment/frontend"
    echo "  kubectl rollout restart deployment/chat-copilot-webapi"
fi
echo ""
