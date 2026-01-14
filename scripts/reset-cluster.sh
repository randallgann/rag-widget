#!/bin/bash

# Production Cluster Reset Script
# This script completely destroys and recreates the Kubernetes cluster deployment
# Including manual SSL certificate setup to bypass ISP port 80 blocking

set -e

# Color codes for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Function to print colored output
log_info() { echo -e "${BLUE}[INFO]${NC} $1"; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $1"; }
log_warning() { echo -e "${YELLOW}[WARNING]${NC} $1"; }
log_error() { echo -e "${RED}[ERROR]${NC} $1"; }

# Function to confirm action
confirm() {
    read -p "⚠️  WARNING: This will DESTROY all data and pods. Are you sure? (yes/no): " -r
    echo
    if [[ ! $REPLY =~ ^[Yy]es$ ]]; then
        log_error "Operation cancelled"
        exit 1
    fi
}

# Script header
echo "================================================"
echo "🔄 Kubernetes Cluster Reset Script"
echo "================================================"
echo ""
log_warning "This script will:"
echo "  1. Delete all pods, services, and deployments"
echo "  2. Delete all persistent volumes and data"
echo "  3. Delete all secrets and configmaps"
echo "  4. Recreate everything from scratch"
echo "  5. Apply manual SSL certificate"
echo ""

# Confirm destruction
confirm

# Phase 1: Complete Destruction
echo ""
echo "================================================"
echo "📦 Phase 1: Destroying Existing Resources"
echo "================================================"
echo ""

log_info "Deleting all resources in rag-widget namespace..."

# Delete all workload resources
log_info "Deleting workloads..."
kubectl delete all --all -n rag-widget --timeout=120s 2>/dev/null || true

# Delete persistent volume claims
log_info "Deleting persistent volume claims..."
kubectl delete pvc --all -n rag-widget --timeout=60s 2>/dev/null || true

# Delete configmaps and secrets
log_info "Deleting configmaps and secrets..."
kubectl delete configmap --all -n rag-widget --timeout=30s 2>/dev/null || true
kubectl delete secret --all -n rag-widget --timeout=30s 2>/dev/null || true

# Delete ingress resources
log_info "Deleting ingress resources..."
kubectl delete ingress --all -n rag-widget --timeout=30s 2>/dev/null || true

# Delete network policies
log_info "Deleting network policies..."
kubectl delete networkpolicy --all -n rag-widget --timeout=30s 2>/dev/null || true

# Force delete any terminating pods
log_info "Force deleting any stuck pods..."
kubectl delete pod --all -n rag-widget --force --grace-period=0 2>/dev/null || true

# Delete any cert-manager resources
log_info "Cleaning up cert-manager resources..."
kubectl delete certificate --all -n rag-widget 2>/dev/null || true
kubectl delete certificaterequest --all -n rag-widget 2>/dev/null || true
kubectl delete order --all -n rag-widget 2>/dev/null || true
kubectl delete challenge --all -n rag-widget 2>/dev/null || true

# Clean up any ACME solver resources
kubectl delete all -l acme.cert-manager.io/http01-solver=true -n rag-widget 2>/dev/null || true

# Wait for cleanup to complete
log_info "Waiting for cleanup to complete..."
sleep 10

# Verify cleanup
REMAINING_PODS=$(kubectl get pods -n rag-widget 2>/dev/null | grep -v "No resources" | wc -l)
if [ "$REMAINING_PODS" -gt 1 ]; then
    log_warning "Some pods still exist. Force cleaning..."
    kubectl delete pod --all -n rag-widget --force --grace-period=0 2>/dev/null || true
    sleep 5
fi

log_success "Destruction complete!"

# Phase 2: Recreate Infrastructure
echo ""
echo "================================================"
echo "📦 Phase 2: Recreating Infrastructure"
echo "================================================"
echo ""

# Ensure namespace exists
log_info "Creating namespace if needed..."
kubectl create namespace rag-widget 2>/dev/null || true

# Apply secrets first
log_info "Applying secrets and configurations..."
kubectl apply -f kubernetes/production/secrets.yml -n rag-widget

# Check if youtube-cookies.yml exists and apply it
if [ -f "kubernetes/production/youtube-cookies.yml" ]; then
    log_info "Applying YouTube cookies secret..."
    kubectl apply -f kubernetes/production/youtube-cookies.yml -n rag-widget
else
    log_warning "YouTube cookies file not found. Skipping..."
fi

# Run the production deployment script
log_info "Running production deployment..."
./scripts/production-deploy.sh

# Wait for initial deployment
log_info "Waiting for services to start..."
sleep 30

# Phase 3: Fix SSL Certificate
echo ""
echo "================================================"
echo "📦 Phase 3: Applying SSL Certificate Fix"
echo "================================================"
echo ""

log_info "Applying manual SSL certificate to bypass ISP port 80 blocking..."

# Check if acme.sh certificate exists
CERT_PATH="$HOME/.acme.sh/llmexpert.io_ecc"
if [ ! -f "$CERT_PATH/fullchain.cer" ] || [ ! -f "$CERT_PATH/llmexpert.io.key" ]; then
    log_error "Certificate files not found at $CERT_PATH"
    log_warning "You need to generate the certificate first using:"
    echo "  ~/.acme.sh/acme.sh --issue --dns dns_manual -d llmexpert.io -d www.llmexpert.io"
    echo "  Then add the TXT records to your DNS provider and verify with:"
    echo "  ~/.acme.sh/acme.sh --renew -d llmexpert.io -d www.llmexpert.io --yes-I-know-dns-manual-mode-enough-go-ahead-please"
    exit 1
fi

# Delete any existing cert-manager certificate resources
log_info "Removing cert-manager certificate resources..."
kubectl delete certificate llmexpert-tls -n rag-widget 2>/dev/null || true

# Delete old TLS secret if it exists
kubectl delete secret llmexpert-tls -n rag-widget 2>/dev/null || true

# Create new TLS secret with manual certificate
log_info "Creating TLS secret with manual certificate..."
kubectl create secret tls llmexpert-tls \
    --cert="$CERT_PATH/fullchain.cer" \
    --key="$CERT_PATH/llmexpert.io.key" \
    -n rag-widget

# Remove cert-manager annotations from ingresses
log_info "Removing cert-manager annotations from ingresses..."
kubectl annotate ingress rag-widget-ingress -n rag-widget cert-manager.io/cluster-issuer- 2>/dev/null || true
kubectl annotate ingress chat-copilot-ingress -n rag-widget cert-manager.io/cluster-issuer- 2>/dev/null || true

# Clean up any ACME solver resources that might have been created
log_info "Cleaning up ACME solver resources..."
kubectl delete all -l acme.cert-manager.io/http01-solver=true -n rag-widget 2>/dev/null || true
kubectl delete ingress -l acme.cert-manager.io/http01-solver=true -n rag-widget 2>/dev/null || true
kubectl delete service -l acme.cert-manager.io/http01-solver=true -n rag-widget 2>/dev/null || true

# Restart nginx controller to pick up certificate
log_info "Restarting NGINX controller..."
kubectl rollout restart deployment/ingress-nginx-controller -n ingress-nginx

# Wait for nginx to restart
log_info "Waiting for NGINX to restart..."
kubectl rollout status deployment/ingress-nginx-controller -n ingress-nginx --timeout=60s

# Phase 4: Verification
echo ""
echo "================================================"
echo "📦 Phase 4: Verifying Deployment"
echo "================================================"
echo ""

# Check pod status
log_info "Checking pod status..."
kubectl get pods -n rag-widget

# Check services
log_info "Checking services..."
kubectl get services -n rag-widget

# Check ingress
log_info "Checking ingress..."
kubectl get ingress -n rag-widget

# Check HPA status
log_info "Checking HPA status..."
kubectl get hpa -n rag-widget

# Verify certificate secret exists
log_info "Verifying TLS secret..."
kubectl get secret llmexpert-tls -n rag-widget -o jsonpath='{.type}' | grep -q "kubernetes.io/tls" && \
    log_success "TLS secret configured correctly" || \
    log_error "TLS secret not found or incorrect type"

# Final cleanup of any lingering cert-manager resources
log_info "Final cleanup of cert-manager resources..."
kubectl delete certificate --all -n rag-widget 2>/dev/null || true
kubectl delete all -l acme.cert-manager.io/http01-solver=true -n rag-widget 2>/dev/null || true

echo ""
echo "================================================"
echo "✅ Cluster Reset Complete!"
echo "================================================"
echo ""
log_success "All services have been recreated with:"
echo "  • Single replica configuration (no Pub/Sub race conditions)"
echo "  • Correct GCS bucket configuration (rag-widget-audio-chunks)"
echo "  • Manual SSL certificate (bypassing ISP port 80 block)"
echo ""
log_info "Your application should be accessible at:"
echo "  🌐 https://llmexpert.io"
echo ""
log_warning "Note: It may take a few minutes for all services to fully start"
echo ""

# Optional: Show logs of api-service to verify startup
log_info "Recent API service logs:"
kubectl logs -l app=api-service -n rag-widget --tail=10 2>/dev/null || echo "Service still starting..."

echo ""
log_success "Reset script completed successfully!"