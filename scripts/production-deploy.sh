#!/bin/bash

# Production Deployment Script for Vultr Cloud
# This script deploys the RAG Widget application to a production Kubernetes cluster

set -e  # Exit on any error

echo "🚀 Starting Production Deployment to Vultr Cloud..."

# Color codes for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Configuration
NAMESPACE="rag-widget"
REGISTRY="registry.llmexpert.io"
DOMAIN="llmexpert.io"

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

# Check required tools
print_status "Checking required tools..."
for cmd in kubectl docker helm; do
    if ! command_exists $cmd; then
        print_error "$cmd is not installed or not in PATH"
        exit 1
    fi
done

# Check if kubectl is connected to the right cluster
print_status "Verifying cluster connection..."
CURRENT_CONTEXT=$(kubectl config current-context)
print_status "Current kubectl context: $CURRENT_CONTEXT"

if [[ "$CURRENT_CONTEXT" =~ "minikube" ]] || [[ "$CURRENT_CONTEXT" =~ "docker-desktop" ]]; then
    print_error "You appear to be connected to a local development cluster ($CURRENT_CONTEXT)"
    print_error "Please ensure you're connected to your production Vultr cluster"
    exit 1
fi

read -p "$(echo -e ${YELLOW}Continue with deployment to production cluster: $CURRENT_CONTEXT? [y/N]: ${NC})" -n 1 -r
echo
if [[ ! $REPLY =~ ^[Yy]$ ]]; then
    print_warning "Deployment cancelled by user"
    exit 1
fi

# Create namespace
print_status "Creating namespace: $NAMESPACE"
kubectl apply -f kubernetes/production/namespace.yml

# Install cert-manager if not present
if ! kubectl get namespace cert-manager >/dev/null 2>&1; then
    print_status "Installing cert-manager..."
    kubectl apply -f https://github.com/cert-manager/cert-manager/releases/download/v1.13.3/cert-manager.yaml
    
    print_status "Waiting for cert-manager to be ready..."
    kubectl wait --for=condition=Available --timeout=300s deployment/cert-manager -n cert-manager
    kubectl wait --for=condition=Available --timeout=300s deployment/cert-manager-webhook -n cert-manager
    kubectl wait --for=condition=Available --timeout=300s deployment/cert-manager-cainjector -n cert-manager
else
    print_status "cert-manager already installed"
fi

# Create Let's Encrypt ClusterIssuer
print_status "Creating Let's Encrypt ClusterIssuer..."
cat <<EOF | kubectl apply -f -
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: letsencrypt-prod
spec:
  acme:
    server: https://acme-v02.api.letsencrypt.org/directory
    email: admin@llmexpert.io  # Replace with your email
    privateKeySecretRef:
      name: letsencrypt-prod
    solvers:
    - http01:
        ingress:
          class: nginx
EOF

# Install NGINX Ingress Controller if not present
if ! kubectl get namespace ingress-nginx >/dev/null 2>&1; then
    print_status "Installing NGINX Ingress Controller..."
    kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/controller-v1.8.2/deploy/static/provider/cloud/deploy.yaml
    
    print_status "Waiting for NGINX Ingress Controller to be ready..."
    kubectl wait --namespace ingress-nginx \
      --for=condition=ready pod \
      --selector=app.kubernetes.io/component=controller \
      --timeout=300s
else
    print_status "NGINX Ingress Controller already installed"
fi

# Install metrics-server if not present (required for HPA)
if ! kubectl get deployment metrics-server -n kube-system >/dev/null 2>&1; then
    print_status "Installing metrics-server..."
    kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml
    
    # Patch for insecure TLS (common in development/test environments)
    kubectl patch deployment metrics-server -n kube-system --type='json' \
      -p='[{"op": "add", "path": "/spec/template/spec/containers/0/args/-", "value": "--kubelet-insecure-tls"}]'
    
    print_status "Waiting for metrics-server to be ready..."
    kubectl wait --for=condition=Available --timeout=300s deployment/metrics-server -n kube-system
else
    print_status "metrics-server already installed"
fi

# Verify secrets are configured
print_status "Checking if secrets are configured..."
if ! kubectl get secret auth0-secret -n $NAMESPACE >/dev/null 2>&1; then
    print_error "Secrets not found! Please configure secrets first:"
    print_error "1. Copy kubernetes/production/secrets-template.yml to secrets.yml"
    print_error "2. Replace all placeholder values with actual base64-encoded secrets"
    print_error "3. Run: kubectl apply -f secrets.yml"
    exit 1
fi

# Deploy infrastructure components
print_status "Deploying infrastructure components..."

print_status "  → Deploying PostgreSQL..."
kubectl apply -f kubernetes/production/postgres-prod.yml

print_status "  → Deploying Qdrant..."
kubectl apply -f kubernetes/production/qdrant-prod.yml

# Wait for databases to be ready
print_status "Waiting for databases to be ready..."
kubectl wait --for=condition=Available --timeout=300s deployment/postgres -n $NAMESPACE
kubectl wait --for=condition=Available --timeout=300s deployment/qdrant -n $NAMESPACE

# Deploy application services
print_status "Deploying application services..."

print_status "  → Deploying API Service..."
kubectl apply -f kubernetes/production/api-service-prod.yml

print_status "  → Deploying Chat Copilot..."
kubectl apply -f kubernetes/production/chat-copilot-prod.yml

print_status "  → Deploying Frontend..."
kubectl apply -f kubernetes/production/frontend-prod.yml

print_status "  → Deploying YouTube Transcriptor..."
kubectl apply -f kubernetes/production/youtube-transcriptor-prod.yml

# Deploy ingress
print_status "Deploying ingress configuration..."
kubectl apply -f kubernetes/production/ingress-prod.yml

# Wait for all deployments to be ready
print_status "Waiting for all deployments to be ready..."

DEPLOYMENTS=("api-service" "chat-copilot-webapi" "frontend" "youtube-video-transcriptor")
for deployment in "${DEPLOYMENTS[@]}"; do
    print_status "  → Waiting for $deployment..."
    kubectl wait --for=condition=Available --timeout=600s deployment/$deployment -n $NAMESPACE
done

# Check pod status
print_status "Checking pod status..."
kubectl get pods -n $NAMESPACE

# Check services
print_status "Checking services..."
kubectl get services -n $NAMESPACE

# Check ingress
print_status "Checking ingress..."
kubectl get ingress -n $NAMESPACE

# Check HPA status
print_status "Checking HPA status..."
kubectl get hpa -n $NAMESPACE || print_warning "HPA not ready yet (normal during initial deployment)"

# Get external IP
print_status "Getting external IP address..."
EXTERNAL_IP=""
while [ -z $EXTERNAL_IP ]; do
    print_status "Waiting for external IP..."
    EXTERNAL_IP=$(kubectl get svc ingress-nginx-controller -n ingress-nginx --template="{{range .status.loadBalancer.ingress}}{{.ip}}{{end}}")
    [ -z "$EXTERNAL_IP" ] && sleep 10
done

print_success "External IP: $EXTERNAL_IP"

# Final deployment summary
echo ""
print_success "🎉 Production deployment completed successfully!"
echo ""
print_status "📋 Deployment Summary:"
print_status "   Namespace: $NAMESPACE"
print_status "   Domain: $DOMAIN"
print_status "   External IP: $EXTERNAL_IP"
echo ""
print_status "🌐 Application URLs:"
print_status "   Frontend: https://$DOMAIN"
print_status "   Dashboard: https://$DOMAIN/dashboard"
print_status "   API: https://$DOMAIN/api"
echo ""
print_status "🔧 Post-Deployment Tasks:"
print_status "   1. Update DNS records to point $DOMAIN to $EXTERNAL_IP"
print_status "   2. Wait for Let's Encrypt certificate to be issued (may take a few minutes)"
print_status "   3. Update Auth0 configuration with production URLs"
print_status "   4. Test all functionality end-to-end"
print_status "   5. Configure monitoring and alerting"
echo ""
print_status "📊 Monitoring Commands:"
print_status "   kubectl get pods -n $NAMESPACE --watch"
print_status "   kubectl logs -f deployment/api-service -n $NAMESPACE"
print_status "   kubectl top pods -n $NAMESPACE"
print_status "   kubectl get events -n $NAMESPACE --sort-by=.metadata.creationTimestamp"
echo ""
print_status "🔍 Troubleshooting:"
print_status "   kubectl describe pod <pod-name> -n $NAMESPACE"
print_status "   kubectl logs <pod-name> -n $NAMESPACE"
print_status "   kubectl get certificate -n $NAMESPACE"

print_success "Deployment completed! 🚀"