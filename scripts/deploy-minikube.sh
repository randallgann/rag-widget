#!/bin/bash

# Deploy to Minikube - Apply all Kubernetes manifests and restart deployments
# This script should be run after build-minikube-images.sh

set -e  # Exit on any error

echo "🚀 Starting Minikube deployment..."

# Function to check if a command exists
command_exists() {
    command -v "$1" >/dev/null 2>&1
}

# Check required tools
if ! command_exists kubectl; then
    echo "❌ kubectl is not installed or not in PATH"
    exit 1
fi

# Check if we're connected to minikube
if ! kubectl config current-context | grep -q minikube; then
    echo "⚠️  Warning: Current kubectl context is not minikube"
    echo "Current context: $(kubectl config current-context)"
    read -p "Continue anyway? (y/N): " -n 1 -r
    echo
    if [[ ! $REPLY =~ ^[Yy]$ ]]; then
        exit 1
    fi
fi

echo "📁 Applying Kubernetes manifests..."

# Apply all manifests in order
echo "  → Applying secrets and configmaps..."
kubectl apply -f kubernetes/postgres-secret.yml || echo "⚠️  postgres-secret.yml failed (may already exist)"
kubectl apply -f kubernetes/auth0-secret.yml || echo "⚠️  auth0-secret.yml failed (may already exist)"
kubectl apply -f kubernetes/api-keys-secret.yml || echo "⚠️  api-keys-secret.yml failed (may already exist)"
kubectl apply -f kubernetes/gcp-secrets.yml || echo "⚠️  gcp-secrets.yml failed (may already exist)"
kubectl apply -f kubernetes/gcp-config.yml || echo "⚠️  gcp-config.yml failed (may already exist)"

echo "  → Applying storage..."
kubectl apply -f kubernetes/postgres-storage.yml

echo "  → Applying database..."
kubectl apply -f kubernetes/postgres.yml

echo "  → Applying services..."
kubectl apply -f kubernetes/api-service.yml
kubectl apply -f kubernetes/frontend.yml
kubectl apply -f kubernetes/qdrant.yml
kubectl apply -f kubernetes/chat-copilot-webapi.yml

echo "  → Applying ingress..."
kubectl apply -f kubernetes/ingress-updated.yml
kubectl apply -f kubernetes/ingress-chat-copilot.yml

echo "🔄 Restarting deployments to pick up new images..."

# Restart deployments to pick up new images
echo "  → Restarting api-service..."
kubectl rollout restart deployment/api-service

echo "  → Restarting frontend..."
kubectl rollout restart deployment/frontend

echo "  → Restarting chat-copilot-webapi..."
kubectl rollout restart deployment/chat-copilot-webapi

echo "⏳ Waiting for deployments to be ready..."

# Wait for all deployments to be ready
echo "  → Waiting for api-service..."
kubectl rollout status deployment/api-service --timeout=300s

echo "  → Waiting for frontend..."
kubectl rollout status deployment/frontend --timeout=300s

echo "  → Waiting for chat-copilot-webapi..."
kubectl rollout status deployment/chat-copilot-webapi --timeout=300s

echo "  → Waiting for postgres..."
kubectl rollout status deployment/postgres --timeout=300s

echo "  → Waiting for qdrant..."
kubectl rollout status deployment/qdrant --timeout=300s

echo "🔍 Checking pod status..."
kubectl get pods

echo "🌐 Checking services..."
kubectl get services

echo "🔗 Checking ingress..."
kubectl get ingress

echo ""
echo "✅ Deployment complete!"
echo ""
echo "🎯 Application should be available at:"
echo "   Frontend: https://rag-widget.local"
echo "   Dashboard: https://rag-widget.local/dashboard"
echo "   API: https://rag-widget.local/api"
echo ""
echo "🧪 Test SignalR connection:"
echo "   curl -k -X POST https://rag-widget.local/chat-copilot/messageRelayHub/negotiate"
echo ""
echo "📋 To check logs:"
echo "   kubectl logs -l app=api-service"
echo "   kubectl logs -l app=chat-copilot-webapi"
echo "   kubectl logs -l app=frontend"
echo ""
echo "🔧 To troubleshoot:"
echo "   kubectl describe pod <pod-name>"
echo "   kubectl get events --sort-by=.metadata.creationTimestamp"