#!/bin/bash

# Deploy to Minikube with YouTube Video Transcription Service
# This script should be run after:
#   1. build-minikube-images.sh
#   2. setup-gcp-transcription-resources.sh
#   3. setup-gcp-upload-resources.sh

set -e  # Exit on any error

echo "🚀 Starting Minikube deployment with Transcription Service..."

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
echo "  → Checking and applying secrets..."
# Use configured secrets if they exist, otherwise try to apply templates
if kubectl get secret auth0-secret > /dev/null 2>&1; then
    echo "    ✓ auth0-secret already exists"
elif [ -f kubernetes/auth0-secrets-applied.yml ]; then
    kubectl apply -f kubernetes/auth0-secrets-applied.yml
else
    kubectl apply -f kubernetes/auth0-secrets.yml || echo "⚠️  auth0-secrets.yml needs configuration"
fi

if kubectl get secret api-keys-secret > /dev/null 2>&1; then
    echo "    ✓ api-keys-secret already exists"
elif [ -f kubernetes/api-keys-secret-applied.yml ]; then
    kubectl apply -f kubernetes/api-keys-secret-applied.yml
else
    kubectl apply -f kubernetes/api-keys-secret.yml || echo "⚠️  api-keys-secret.yml needs configuration"
fi

if kubectl get secret gcp-secrets > /dev/null 2>&1; then
    echo "    ✓ gcp-secrets already exists"
elif [ -f kubernetes/gcp-secrets-with-key.yml ]; then
    kubectl apply -f kubernetes/gcp-secrets-with-key.yml
else
    kubectl apply -f kubernetes/gcp-secrets.yml || echo "⚠️  gcp-secrets.yml needs configuration"
fi

echo "  → Applying enhanced GCP configuration for transcription..."
if kubectl get secret transcription-secrets > /dev/null 2>&1; then
    echo "    ✓ transcription-secrets already exists"
else
    kubectl apply -f kubernetes/gcp-config-transcription.yml || echo "⚠️  transcription secrets need configuration"
fi

# Storage is included in postgres.yml, skipping separate storage file

echo "  → Applying database..."
kubectl apply -f kubernetes/base/postgres.yml

echo "  → Applying Redis (for job queues)..."
kubectl apply -f kubernetes/base/redis.yml

echo "  → Applying core services..."
kubectl apply -f kubernetes/base/api-service.yml
kubectl apply -f kubernetes/base/frontend.yml
kubectl apply -f kubernetes/base/qdrant.yml
kubectl apply -f kubernetes/base/chat-copilot-webapi.yml

echo "  → Applying transcription service..."
kubectl apply -f kubernetes/base/youtube-video-transcriptor.yml


echo "  → Applying ingress configurations..."
kubectl apply -f kubernetes/ingress.yml || echo "⚠️  ingress.yml failed"
kubectl apply -f kubernetes/ingress-chat-copilot.yml || echo "⚠️  ingress-chat-copilot.yml failed"

echo "🔄 Restarting deployments to pick up new images..."

# Restart deployments to pick up new images
echo "  → Restarting api-service..."
kubectl rollout restart deployment/api-service

echo "  → Restarting frontend..."
kubectl rollout restart deployment/frontend

echo "  → Restarting chat-copilot-webapi..."
kubectl rollout restart deployment/chat-copilot-webapi

echo "  → Starting youtube-video-transcriptor..."
kubectl rollout restart deployment/youtube-video-transcriptor || echo "⚠️  transcriptor deployment not found (first deployment)"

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

echo "  → Waiting for youtube-video-transcriptor..."
kubectl rollout status deployment/youtube-video-transcriptor --timeout=300s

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
echo "   Transcription Health: https://rag-widget.local/transcriptor/health"
echo "   Transcription Metrics: https://rag-widget.local/transcriptor/metrics"
echo ""
echo "🧪 Test connections:"
echo "   SignalR: curl -k -X POST https://rag-widget.local/chat-copilot/messageRelayHub/negotiate"
echo "   Transcription Health: curl -k https://rag-widget.local/transcriptor/health"
echo ""
echo "📋 To check logs:"
echo "   kubectl logs -l app=api-service"
echo "   kubectl logs -l app=chat-copilot-webapi"
echo "   kubectl logs -l app=frontend"
echo "   kubectl logs -l app=youtube-video-transcriptor"
echo ""
echo "📊 To check metrics:"
echo "   kubectl top pods"
echo ""
echo "🔧 To troubleshoot:"
echo "   kubectl describe pod <pod-name>"
echo "   kubectl get events --sort-by=.metadata.creationTimestamp"
echo "   kubectl logs -l app=youtube-video-transcriptor --follow"