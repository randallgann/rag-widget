#!/bin/bash

# Minikube Deployment Script for RAG Widget Application
# This script handles the complete deployment process to Minikube for local development
# Including: pre-checks, secrets setup, image building, and service deployment

set -e  # Exit on any error

echo "🚀 Starting Minikube Deployment..."

# Color codes for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Configuration
NAMESPACE="default"  # Minikube typically uses default namespace
SKIP_SECRETS=false
TUNNEL_PID=""

# Parse command line arguments
while [[ $# -gt 0 ]]; do
    case $1 in
        --skip-secrets)
            SKIP_SECRETS=true
            shift
            ;;
        --namespace)
            NAMESPACE="$2"
            shift 2
            ;;
        --help)
            echo "Usage: $0 [OPTIONS]"
            echo ""
            echo "Options:"
            echo "  --skip-secrets   Skip secrets deployment (use existing secrets)"
            echo "  --namespace NAME Use specified namespace (default: default)"
            echo "  --help          Show this help message"
            echo ""
            echo "Note: Image building is handled separately by build-minikube-images.sh"
            echo "Run './scripts/build-minikube-images.sh' before this deployment script."
            exit 0
            ;;
        *)
            echo "Unknown option: $1"
            echo "Use --help for usage information"
            exit 1
            ;;
    esac
done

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

# Function to check if a command exists
command_exists() {
    command -v "$1" >/dev/null 2>&1
}

# Function to wait for pod to be ready
wait_for_pod() {
    local label=$1
    local timeout=${2:-300}
    print_status "Waiting for pod with label $label to be ready..."
    kubectl wait --for=condition=ready pod -l $label --timeout=${timeout}s 2>/dev/null || {
        print_warning "Pod with label $label not ready after ${timeout}s"
        return 1
    }
}

# Function to check if deployment exists and is ready
check_deployment() {
    local deployment=$1
    if kubectl get deployment $deployment >/dev/null 2>&1; then
        local ready=$(kubectl get deployment $deployment -o jsonpath='{.status.readyReplicas}')
        local desired=$(kubectl get deployment $deployment -o jsonpath='{.spec.replicas}')
        if [[ "$ready" == "$desired" ]] && [[ "$ready" != "0" ]]; then
            return 0
        fi
    fi
    return 1
}

# Cleanup function
cleanup() {
    if [[ -n "$TUNNEL_PID" ]]; then
        print_status "Stopping Minikube tunnel (PID: $TUNNEL_PID)..."
        kill $TUNNEL_PID 2>/dev/null || true
    fi
}

# Set up trap for cleanup
trap cleanup EXIT

# Pre-flight checks
print_status "=== Pre-flight Checks ==="

# Check required tools
print_status "Checking required tools..."
for cmd in kubectl docker minikube; do
    if ! command_exists $cmd; then
        print_error "$cmd is not installed or not in PATH"
        exit 1
    fi
done
print_success "All required tools are installed"

# Check Minikube status
print_status "Checking Minikube status..."
if ! minikube status >/dev/null 2>&1; then
    print_error "Minikube is not running. Please start it with: minikube start"
    exit 1
fi
print_success "Minikube is running"

# Check if kubectl is connected to Minikube
CURRENT_CONTEXT=$(kubectl config current-context)
if [[ ! "$CURRENT_CONTEXT" =~ "minikube" ]]; then
    print_warning "Current kubectl context is not Minikube: $CURRENT_CONTEXT"
    read -p "$(echo -e ${YELLOW}Switch to Minikube context? [Y/n]: ${NC})" -n 1 -r
    echo
    if [[ ! $REPLY =~ ^[Nn]$ ]]; then
        kubectl config use-context minikube
        print_success "Switched to Minikube context"
    else
        print_error "Deployment cancelled - not connected to Minikube"
        exit 1
    fi
fi

# Enable required addons
print_status "Enabling required Minikube addons..."
minikube addons enable ingress >/dev/null 2>&1
print_success "Ingress addon enabled"

# Secrets deployment
if [[ "$SKIP_SECRETS" == false ]]; then
    print_status "=== Deploying Secrets and Configuration ==="
    
    # Check if secrets files exist
    if [[ ! -f "kubernetes/dev/secrets-applied.yml" ]]; then
        print_warning "kubernetes/dev/secrets-applied.yml not found"
        if [[ -f "kubernetes/dev/secrets-template.yml" ]]; then
            print_status "Template file exists at kubernetes/dev/secrets-template.yml"
            print_error "Please copy and configure the template:"
            echo "  cp kubernetes/dev/secrets-template.yml kubernetes/dev/secrets-applied.yml"
            echo "  # Edit kubernetes/dev/secrets-applied.yml and replace placeholder values"
            exit 1
        else
            print_error "No secrets template found. Please ensure kubernetes/dev/ directory exists"
            exit 1
        fi
    fi
    
    # Apply secrets and configuration
    print_status "Applying secrets..."
    kubectl apply -f kubernetes/dev/secrets-applied.yml
    
    if [[ -f "kubernetes/dev/gcp-config.yml" ]]; then
        print_status "Applying GCP configuration..."
        kubectl apply -f kubernetes/dev/gcp-config.yml
    fi
    
    print_success "Secrets and configuration deployed"
else
    print_warning "Skipping secrets deployment (--skip-secrets flag)"
fi

# Check Docker images (building is now handled by build-minikube-images.sh)
print_status "=== Checking Docker Images ==="

# Connect to Minikube's Docker daemon
print_status "Connecting to Minikube's Docker daemon..."
eval $(minikube -p minikube docker-env)

# Check for required images
required_images=("rag-widget-api-service:latest" "rag-widget-postgres:latest")
missing_images=()

for image in "${required_images[@]}"; do
    if ! docker images --format "{{.Repository}}:{{.Tag}}" | grep -q "^$image$"; then
        missing_images+=("$image")
    fi
done

if [[ ${#missing_images[@]} -gt 0 ]]; then
    print_error "Missing required Docker images:"
    for image in "${missing_images[@]}"; do
        echo "  - $image"
    done
    echo ""
    print_error "Please run the image build script first:"
    echo "  ./scripts/build-minikube-images.sh"
    echo ""
    print_error "Then run this deployment script again."
    exit 1
fi

print_success "All required Docker images are available"

# Show available images
print_status "Available images in Minikube:"
docker images --format "table {{.Repository}}\t{{.Tag}}\t{{.Size}}" | grep -E "REPOSITORY|rag-widget|chat-copilot|youtube-video" | head -10

# Deploy services
print_status "=== Deploying Kubernetes Services ==="

# Deploy PostgreSQL
print_status "Deploying PostgreSQL..."
kubectl apply -f kubernetes/postgres.yml
wait_for_pod "app=postgres" 60
print_success "PostgreSQL deployed"

# Deploy API Service
print_status "Deploying API Service..."
kubectl apply -f kubernetes/api-service.yml
wait_for_pod "app=api-service" 120
print_success "API Service deployed"

# Deploy Frontend if manifest exists
if [[ -f "kubernetes/frontend.yml" ]]; then
    print_status "Deploying Frontend..."
    kubectl apply -f kubernetes/frontend.yml
    wait_for_pod "app=frontend" 60
    print_success "Frontend deployed"
else
    print_warning "Frontend manifest not found, skipping"
fi

# Deploy Chat Copilot WebAPI if manifest exists
if [[ -f "kubernetes/chat-copilot-webapi.yml" ]]; then
    print_status "Deploying Chat Copilot WebAPI..."
    kubectl apply -f kubernetes/chat-copilot-webapi.yml
    wait_for_pod "app=chat-copilot-webapi" 120
    print_success "Chat Copilot WebAPI deployed"
else
    print_warning "Chat Copilot WebAPI manifest not found, skipping"
fi

# Deploy Qdrant if manifest exists
if [[ -f "kubernetes/qdrant.yml" ]]; then
    print_status "Deploying Qdrant..."
    kubectl apply -f kubernetes/qdrant.yml
    wait_for_pod "app=qdrant" 60
    print_success "Qdrant deployed"
else
    print_warning "Qdrant manifest not found, skipping"
fi

# Deploy YouTube Video Transcriptor if manifest exists
if [[ -f "kubernetes/youtube-video-transcriptor.yml" ]]; then
    print_status "Deploying YouTube Video Transcriptor..."
    kubectl apply -f kubernetes/youtube-video-transcriptor.yml
    # Transcriptor may take longer to start
    wait_for_pod "app=youtube-video-transcriptor" 180 || print_warning "Transcriptor may still be starting up"
    print_success "YouTube Video Transcriptor deployed"
else
    print_warning "YouTube Video Transcriptor manifest not found, skipping"
fi

# Deploy Ingress
print_status "Deploying Ingress..."
kubectl apply -f kubernetes/ingress.yml
print_success "Ingress deployed"

# Verification
print_status "=== Deployment Verification ==="

# Check all deployments
print_status "Checking deployment status..."
echo ""
kubectl get deployments
echo ""
kubectl get pods
echo ""
kubectl get services
echo ""

# Get Minikube IP
MINIKUBE_IP=$(minikube ip)
print_status "Minikube IP: $MINIKUBE_IP"

# Check if all critical services are running
CRITICAL_SERVICES=("postgres" "api-service")
ALL_HEALTHY=true

for service in "${CRITICAL_SERVICES[@]}"; do
    if check_deployment $service; then
        print_success "$service is healthy"
    else
        print_error "$service is not healthy"
        ALL_HEALTHY=false
    fi
done

# Setup access information
print_status "=== Access Information ==="

echo ""
echo "To access the application, you have several options:"
echo ""
echo "Option 1: Using Minikube tunnel (recommended):"
echo "  1. Run in a separate terminal: minikube tunnel"
echo "  2. Add to /etc/hosts: 127.0.0.1 rag-widget.local"
echo "  3. Access: http://rag-widget.local"
echo ""
echo "Option 2: Direct service access via port-forward:"
echo "  API Service: kubectl port-forward service/api-service 3001:3001"
echo "  Frontend: kubectl port-forward service/frontend 3003:3003"
echo "  Qdrant: kubectl port-forward service/qdrant 6333:6333"
echo ""
echo "Option 3: Using NodePort (if configured):"
echo "  Access via: http://$MINIKUBE_IP:<NodePort>"
echo ""

# Optional: Start tunnel automatically
read -p "$(echo -e ${YELLOW}Would you like to start Minikube tunnel now? [Y/n]: ${NC})" -n 1 -r
echo
if [[ ! $REPLY =~ ^[Nn]$ ]]; then
    print_status "Starting Minikube tunnel (requires sudo)..."
    print_warning "Keep this terminal open or run tunnel in background"
    sudo minikube tunnel
fi

# Summary
echo ""
if [[ "$ALL_HEALTHY" == true ]]; then
    print_success "=== Deployment Completed Successfully! ==="
    echo ""
    echo "Dashboard URL: http://rag-widget.local (after setting up tunnel and hosts file)"
    echo "API Health Check: http://rag-widget.local/api/health"
    echo ""
    echo "To view logs:"
    echo "  kubectl logs -l app=api-service"
    echo "  kubectl logs -l app=youtube-video-transcriptor"
    echo ""
    echo "To cleanup deployment:"
    echo "  kubectl delete -f kubernetes/"
    echo ""
else
    print_warning "=== Deployment completed with some issues ==="
    echo ""
    echo "Some services may not be healthy. Check logs for details:"
    echo "  kubectl logs -l app=<service-name>"
    echo ""
fi

print_status "Deployment script completed!"