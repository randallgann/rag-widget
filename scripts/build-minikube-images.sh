#!/bin/bash

# Color codes for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

echo -e "${BLUE}🏗️  Building Docker Images for Minikube${NC}"
echo ""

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

# Check if TypeScript/webpack build is recent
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

# Build api-service image (consolidated service)
print_status "Building api-service image..."
docker build -t rag-widget-api-service:latest --build-arg PORT=3001 --build-arg APP_TYPE=api-service -f Dockerfile . >/dev/null 2>&1
if [[ $? -eq 0 ]]; then
    print_success "api-service image built successfully"
else
    print_error "Failed to build api-service image"
    exit 1
fi

# Build frontend image if the directory exists
if [ -d "/home/rgann/rag-widget-minikube-cluster/test-landing-page" ]; then
  print_status "Building frontend image..."
  docker build -t rag-widget-frontend:latest -f /home/rgann/rag-widget-minikube-cluster/test-landing-page/Dockerfile /home/rgann/rag-widget-minikube-cluster/test-landing-page >/dev/null 2>&1
  if [[ $? -eq 0 ]]; then
      print_success "frontend image built successfully"
  else
      print_error "Failed to build frontend image"
      exit 1
  fi
else
  print_warning "Frontend directory not found at /home/rgann/rag-widget-minikube-cluster/test-landing-page"
  print_warning "Skipping frontend image build"
fi

# Build postgres image
print_status "Building postgres image..."
docker build -t rag-widget-postgres:latest -f database/Dockerfile database >/dev/null 2>&1
if [[ $? -eq 0 ]]; then
    print_success "postgres image built successfully"
else
    print_error "Failed to build postgres image"
    exit 1
fi

# Build chat-copilot-webapi image if the directory exists
if [ -d "/home/rgann/rag-widget-minikube-cluster/chat-copilot" ]; then
  print_status "Building chat-copilot-webapi image..."
  docker build -t chat-copilot-webapi:latest -f /home/rgann/rag-widget-minikube-cluster/chat-copilot/docker/webapi/Dockerfile /home/rgann/rag-widget-minikube-cluster/chat-copilot >/dev/null 2>&1
  if [[ $? -eq 0 ]]; then
      print_success "chat-copilot-webapi image built successfully"
  else
      print_error "Failed to build chat-copilot-webapi image"
      exit 1
  fi
else
  print_warning "Chat-copilot directory not found at /home/rgann/rag-widget-minikube-cluster/chat-copilot"
  print_warning "Skipping chat-copilot-webapi image build"
fi

# Build youtube-video-transcriptor image if the directory exists
if [ -d "/home/rgann/rag-widget-minikube-cluster/youtube-video-transcriptor" ]; then
  print_status "Building youtube-video-transcriptor image..."
  cd /home/rgann/rag-widget-minikube-cluster/youtube-video-transcriptor
  docker build -t youtube-video-transcriptor:optimized -f Dockerfile.optimized . >/dev/null 2>&1
  cd /home/rgann/rag-widget-minikube-cluster/rag-widget  # Return to main directory
  if [[ $? -eq 0 ]]; then
      print_success "youtube-video-transcriptor image built successfully"
  else
      print_error "Failed to build youtube-video-transcriptor image"
      exit 1
  fi
else
  print_warning "YouTube Video Transcriptor directory not found at /home/rgann/rag-widget-minikube-cluster/youtube-video-transcriptor"
  print_warning "Skipping youtube-video-transcriptor image build"
fi

echo ""
print_success "🎉 All Docker images built successfully!"
echo ""

# Verify images were built
print_status "Images available in Minikube's Docker:"
docker images --format "table {{.Repository}}\t{{.Tag}}\t{{.Size}}" | grep -E "REPOSITORY|rag-widget|chat-copilot|youtube-video"
echo ""
echo "Before deploying, make sure secrets are configured:"
echo "kubectl apply -f kubernetes/dev/secrets-applied.yml"
echo "kubectl apply -f kubernetes/dev/gcp-config.yml"
echo ""
echo "You can now deploy using:"
echo "kubectl apply -f kubernetes/postgres.yml"
echo "kubectl apply -f kubernetes/api-service.yml"
echo "kubectl apply -f kubernetes/frontend.yml"
echo "kubectl apply -f kubernetes/chat-copilot-webapi.yml"
echo "kubectl apply -f kubernetes/qdrant.yml"
echo "kubectl apply -f kubernetes/youtube-video-transcriptor.yml"
echo "kubectl apply -f kubernetes/ingress.yml"