#!/bin/bash

# Minikube Cleanup Script for RAG Widget Application
# This script removes all deployed resources from Minikube

set -e  # Exit on any error

echo "🧹 Starting Minikube Cleanup..."

# Color codes for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Configuration
NAMESPACE="default"
FORCE=false

# Parse command line arguments
while [[ $# -gt 0 ]]; do
    case $1 in
        --force)
            FORCE=true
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
            echo "  --force      Skip confirmation prompt"
            echo "  --namespace  Use specified namespace (default: default)"
            echo "  --help       Show this help message"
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

# Check if kubectl is connected to Minikube
CURRENT_CONTEXT=$(kubectl config current-context 2>/dev/null || echo "unknown")
if [[ ! "$CURRENT_CONTEXT" =~ "minikube" ]]; then
    print_error "Current kubectl context is not Minikube: $CURRENT_CONTEXT"
    print_error "Please ensure you're connected to Minikube before running cleanup"
    exit 1
fi

print_status "Current kubectl context: $CURRENT_CONTEXT"
print_status "Namespace: $NAMESPACE"

# Show current resources
echo ""
print_status "Current resources in namespace '$NAMESPACE':"
echo ""
kubectl get pods,deployments,services,ingress,secrets,configmaps -l '!kubernetes.io/managed-by' 2>/dev/null || true
echo ""

# Confirmation prompt
if [[ "$FORCE" == false ]]; then
    read -p "$(echo -e ${RED}Are you sure you want to delete ALL RAG Widget resources from Minikube? [y/N]: ${NC})" -n 1 -r
    echo
    if [[ ! $REPLY =~ ^[Yy]$ ]]; then
        print_warning "Cleanup cancelled by user"
        exit 0
    fi
fi

print_status "=== Starting Resource Cleanup ==="

# Delete application services (in reverse deployment order)
resources=(
    "kubernetes/ingress.yml"
    "kubernetes/base/youtube-video-transcriptor.yml"
    "kubernetes/base/qdrant.yml"
    "kubernetes/base/chat-copilot-webapi.yml"
    "kubernetes/base/frontend.yml"
    "kubernetes/base/api-service.yml"
    "kubernetes/base/postgres.yml"
)

for resource in "${resources[@]}"; do
    if [[ -f "$resource" ]]; then
        resource_name=$(basename "$resource" .yml)
        print_status "Deleting $resource_name..."
        kubectl delete -f "$resource" --ignore-not-found=true
        print_success "$resource_name deleted"
    else
        print_warning "Resource file not found: $resource"
    fi
done

# Delete secrets and configuration
print_status "=== Cleaning up Secrets and Configuration ==="

if [[ -f "kubernetes/dev/secrets-applied.yml" ]]; then
    print_status "Deleting development secrets..."
    kubectl delete -f "kubernetes/dev/secrets-applied.yml" --ignore-not-found=true
    print_success "Development secrets deleted"
fi

if [[ -f "kubernetes/dev/gcp-config.yml" ]]; then
    print_status "Deleting GCP configuration..."
    kubectl delete -f "kubernetes/dev/gcp-config.yml" --ignore-not-found=true
    print_success "GCP configuration deleted"
fi

# Clean up any remaining resources by label
print_status "=== Cleaning up remaining resources ==="

# Delete any remaining RAG Widget pods
kubectl delete pods -l app.kubernetes.io/part-of=rag-widget --ignore-not-found=true 2>/dev/null || true

# Delete any remaining services
kubectl delete services -l app.kubernetes.io/part-of=rag-widget --ignore-not-found=true 2>/dev/null || true

# Delete any PVCs (Persistent Volume Claims)
print_status "Checking for persistent volumes..."
if kubectl get pvc 2>/dev/null | grep -E "(postgres|qdrant|redis)" >/dev/null; then
    print_warning "Found persistent volume claims. These contain data."
    read -p "$(echo -e ${YELLOW}Delete persistent volumes (THIS WILL DELETE ALL DATA)? [y/N]: ${NC})" -n 1 -r
    echo
    if [[ $REPLY =~ ^[Yy]$ ]]; then
        kubectl delete pvc --all --ignore-not-found=true
        print_success "Persistent volume claims deleted"
    else
        print_warning "Persistent volume claims preserved"
    fi
fi

# Verification
print_status "=== Cleanup Verification ==="

# Check remaining resources
remaining_pods=$(kubectl get pods --no-headers 2>/dev/null | wc -l)
remaining_services=$(kubectl get services --no-headers 2>/dev/null | grep -v kubernetes | wc -l)
remaining_deployments=$(kubectl get deployments --no-headers 2>/dev/null | wc -l)

echo ""
print_status "Remaining resources:"
echo "  Pods: $remaining_pods"
echo "  Services: $remaining_services (excluding kubernetes service)"
echo "  Deployments: $remaining_deployments"
echo ""

if [[ $remaining_pods -eq 0 ]] && [[ $remaining_services -eq 0 ]] && [[ $remaining_deployments -eq 0 ]]; then
    print_success "All RAG Widget resources have been cleaned up successfully!"
else
    print_warning "Some resources may still exist. Check with:"
    echo "  kubectl get all"
    echo ""
    echo "If there are stuck resources, you can force delete them with:"
    echo "  kubectl delete pod <pod-name> --force --grace-period=0"
    echo "  kubectl delete deployment <deployment-name> --force --grace-period=0"
fi

echo ""
print_status "=== Docker Images Cleanup ==="

# Connect to Minikube Docker to clean up images
eval $(minikube -p minikube docker-env) 2>/dev/null || true

# Show current RAG Widget images
rag_images=$(docker images | grep -E "(rag-widget|chat-copilot|youtube-video-transcriptor)" | wc -l)
if [[ $rag_images -gt 0 ]]; then
    echo ""
    print_status "Found $rag_images RAG Widget Docker images:"
    docker images | grep -E "(rag-widget|chat-copilot|youtube-video-transcriptor)" || true
    echo ""
    
    read -p "$(echo -e ${YELLOW}Delete RAG Widget Docker images? [y/N]: ${NC})" -n 1 -r
    echo
    if [[ $REPLY =~ ^[Yy]$ ]]; then
        print_status "Deleting RAG Widget Docker images..."
        docker images | grep -E "(rag-widget|chat-copilot|youtube-video-transcriptor)" | awk '{print $1":"$2}' | xargs -r docker rmi -f
        print_success "Docker images deleted"
    else
        print_warning "Docker images preserved"
    fi
else
    print_status "No RAG Widget Docker images found"
fi

echo ""
print_success "=== Cleanup Completed! ==="
echo ""
echo "To redeploy the application, run:"
echo "  bash scripts/deploy-minikube.sh"
echo ""
echo "To stop Minikube entirely:"
echo "  minikube stop"
echo "  minikube delete  # (removes the entire cluster)"
echo ""

print_status "Cleanup script completed!"