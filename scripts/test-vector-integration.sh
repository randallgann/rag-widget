#!/bin/bash

# Script to test the complete transcript-to-vector integration
# This script provides step-by-step testing procedures and validation

set -e

echo "🧪 Testing Transcript-to-Vector Integration"
echo "=========================================="
echo ""

# Configuration
PROJECT_ID="rag-widget"
RESULTS_TOPIC="video-processing-results"
RESULTS_SUB="video-processing-results-sub"

# Color codes for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

print_step() {
    echo -e "${BLUE}$1${NC}"
}

print_success() {
    echo -e "${GREEN}✅ $1${NC}"
}

print_warning() {
    echo -e "${YELLOW}⚠️  $1${NC}"
}

print_error() {
    echo -e "${RED}❌ $1${NC}"
}

# Function to wait for user input
wait_for_user() {
    echo ""
    read -p "Press Enter to continue to the next step..."
    echo ""
}

print_step "Step 1: Pre-Deployment Setup"
echo "==============================="
echo ""

echo "1.1 Installing Dependencies"
echo "Run this in the API service directory:"
echo "  cd /home/rgann/rag-widget-minikube-cluster/rag-widget"
echo "  npm install @google-cloud/storage"
echo ""

echo "1.2 Building Services"
echo "Run these commands:"
echo "  # API Service"
echo "  cd /home/rgann/rag-widget-minikube-cluster/rag-widget"
echo "  npm run build"
echo ""
echo "  # Transcription Service (if needed)"
echo "  cd /home/rgann/youtube-video-transcriptor"
echo "  docker build -t youtube-video-transcriptor:optimized ."
echo ""

wait_for_user

print_step "Step 2: GCP Infrastructure Setup"
echo "================================="
echo ""

echo "2.1 Creating Pub/Sub Infrastructure"
if gcloud pubsub topics describe $RESULTS_TOPIC &>/dev/null; then
    print_success "Topic already exists: $RESULTS_TOPIC"
else
    print_warning "Topic does not exist. Creating now..."
    echo "Running setup script..."
    if [ -f "/home/rgann/rag-widget-minikube-cluster/rag-widget/scripts/setup-gcp-pubsub-results-topic.sh" ]; then
        /home/rgann/rag-widget-minikube-cluster/rag-widget/scripts/setup-gcp-pubsub-results-topic.sh
        print_success "Pub/Sub infrastructure created"
    else
        print_error "Setup script not found. Run manually:"
        echo "  cd /home/rgann/rag-widget-minikube-cluster/rag-widget"
        echo "  ./scripts/setup-gcp-pubsub-results-topic.sh"
        exit 1
    fi
fi

echo ""
echo "2.2 Verifying Infrastructure"
if gcloud pubsub topics describe $RESULTS_TOPIC &>/dev/null && gcloud pubsub subscriptions describe $RESULTS_SUB &>/dev/null; then
    print_success "Pub/Sub infrastructure verified"
else
    print_error "Infrastructure verification failed"
    exit 1
fi

wait_for_user

print_step "Step 3: Kubernetes Deployment"
echo "=============================="
echo ""

echo "3.1 Applying Configurations"
echo "Run these commands:"
echo "  cd /home/rgann/rag-widget-minikube-cluster/rag-widget"
echo "  kubectl apply -f kubernetes/gcp-config-transcription.yml"
echo "  kubectl apply -f kubernetes/base/api-service.yml"
echo "  kubectl apply -f kubernetes/base/youtube-video-transcriptor.yml"
echo ""

echo "3.2 Verifying Deployments"
if command -v kubectl &>/dev/null; then
    echo "Checking pod status..."
    kubectl get pods -l app=api-service -o wide
    echo ""
    kubectl get pods -l app=youtube-video-transcriptor -o wide
    echo ""
    kubectl get pods -l app=chat-copilot-webapi -o wide
    echo ""
    
    # Wait for pods to be ready
    echo "Waiting for pods to be ready (this may take a few minutes)..."
    kubectl wait --for=condition=ready pod -l app=api-service --timeout=300s
    kubectl wait --for=condition=ready pod -l app=youtube-video-transcriptor --timeout=300s
    kubectl wait --for=condition=ready pod -l app=chat-copilot-webapi --timeout=300s
    
    print_success "All pods are ready"
else
    print_warning "kubectl not available - manual verification required"
fi

wait_for_user

print_step "Step 4: Service Configuration Verification"
echo "=========================================="
echo ""

echo "4.1 Checking Service Logs"
if command -v kubectl &>/dev/null; then
    echo "API Service logs (looking for transcript memory service):"
    kubectl logs -l app=api-service --tail=20 | grep -i "transcript\|memory" || echo "  No memory service logs found yet"
    echo ""
    
    echo "Transcription Service logs (looking for results publishing):"
    kubectl logs -l app=youtube-video-transcriptor --tail=20 | grep -i "results\|publishing" || echo "  No results publishing logs found yet"
    echo ""
    
    echo "Chat-Copilot logs (checking startup):"
    kubectl logs -l app=chat-copilot-webapi --tail=10 || echo "  No chat-copilot logs available"
fi

echo ""
echo "4.2 Running Integration Status Check"
if [ -f "/home/rgann/rag-widget-minikube-cluster/rag-widget/scripts/check-vector-integration.sh" ]; then
    /home/rgann/rag-widget-minikube-cluster/rag-widget/scripts/check-vector-integration.sh
else
    print_warning "Status check script not found"
fi

wait_for_user

print_step "Step 5: End-to-End Testing"
echo "=========================="
echo ""

echo "5.1 Manual Testing Procedure"
echo "Follow these steps to test the complete pipeline:"
echo ""
echo "1. Open the dashboard in your browser"
echo "2. Navigate to a channel with videos"
echo "3. Select a short video (2-5 minutes for faster testing)"
echo "4. Click 'Process Video' button"
echo "5. Watch the progress indicators"
echo ""

echo "5.2 Monitoring Commands"
echo "Open these in separate terminals for real-time monitoring:"
echo ""
echo "Terminal 1 - Transcription Progress:"
echo "  kubectl logs -f -l app=youtube-video-transcriptor | grep -E '(progress|stage|%|completed)'"
echo ""
echo "Terminal 2 - Memory Import Activity:"
echo "  kubectl logs -f -l app=api-service | grep -i 'memory\|import\|transcript\|qdrant'"
echo ""
echo "Terminal 3 - Pub/Sub Messages:"
echo "  while true; do gcloud pubsub subscriptions pull $RESULTS_SUB --limit=1 --auto-ack --format='value(message.data)' 2>/dev/null | base64 -d 2>/dev/null | jq . 2>/dev/null || sleep 5; done"
echo ""

wait_for_user

print_step "Step 6: Validation Checklist"
echo "============================"
echo ""

echo "6.1 Progress Validation"
echo "During video processing, verify:"
echo "  □ Progress goes from 0% to 90% during transcription"
echo "  □ Progress pauses at 90% with stage 'transcription_completed'"
echo "  □ Progress continues from 90% to 100% during memory import"
echo "  □ Final stage shows 'completed' at 100%"
echo ""

echo "6.2 Pub/Sub Message Validation"
echo "Check that completion messages contain:"
echo "  □ message_id (long integer)"
echo "  □ video_id (YouTube video ID)"
echo "  □ status: 'completed'"
echo "  □ transcript_location (GCS path)"
echo "  □ timestamp"
echo ""

echo "6.3 Qdrant Vector Validation"
echo "Access Qdrant dashboard and verify:"
echo "  □ Collection exists: cc-{userId}-{channelId}-default"
echo "  □ Point count > 0 (vectors were added)"
echo "  □ Points have metadata (video_id, start_time, end_time, etc.)"
echo ""

echo "6.4 Chat Functionality Validation"
echo "Test the chat interface:"
echo "  □ Ask a question about the processed video content"
echo "  □ Chat responds with relevant information from the transcript"
echo "  □ Responses include source information"
echo ""

wait_for_user

print_step "Step 7: Troubleshooting Common Issues"
echo "====================================="
echo ""

echo "7.1 Transcription Stops at 90% and Never Continues"
echo "Possible causes:"
echo "  - API service transcript memory service not started"
echo "  - GCP_PUBSUB_RESULTS_TOPIC environment variable not set"
echo "  - Pub/Sub subscription not working"
echo ""
echo "Debug commands:"
echo "  kubectl logs -l app=api-service | grep -i 'transcript memory service'"
echo "  gcloud pubsub subscriptions pull $RESULTS_SUB --limit=5"
echo ""

echo "7.2 Memory Import Fails"
echo "Possible causes:"
echo "  - Chat-copilot not accessible from API service"
echo "  - Transcript file not found in GCS"
echo "  - Chat-copilot import endpoint not working"
echo ""
echo "Debug commands:"
echo "  kubectl logs -l app=api-service | grep -i 'error\|fail'"
echo "  kubectl exec -it deployment/api-service -- curl http://chat-copilot-webapi:3080/api/memory/import-transcript"
echo ""

echo "7.3 No Vectors in Qdrant"
echo "Possible causes:"
echo "  - Chat-copilot can't connect to Qdrant"
echo "  - Collection not created properly"
echo "  - KernelMemory configuration issues"
echo ""
echo "Debug commands:"
echo "  kubectl logs -l app=chat-copilot-webapi | grep -i 'qdrant\|error'"
echo ""

echo "7.4 Chat Doesn't Find Video Content"
echo "Possible causes:"
echo "  - Vectors stored in wrong collection"
echo "  - Collection name format incorrect"
echo "  - Search parameters not matching"
echo ""
echo "Debug commands:"
echo "  # Check collection names in Qdrant dashboard"
echo "  # Verify metadata format in stored vectors"
echo ""

wait_for_user

print_step "Step 8: Performance Testing"
echo "=========================="
echo ""

echo "8.1 Single Video Test"
echo "Process one video and measure:"
echo "  - Total time from start to completion"
echo "  - Time spent in transcription (0-90%)"
echo "  - Time spent in memory import (90-100%)"
echo "  - Number of vectors created"
echo ""

echo "8.2 Concurrent Video Test"
echo "Process multiple videos simultaneously:"
echo "  - Start 2-3 video processing jobs"
echo "  - Monitor resource usage"
echo "  - Verify all complete successfully"
echo ""

echo "8.3 Large Video Test"
echo "Test with a longer video (20+ minutes):"
echo "  - Monitor memory usage during processing"
echo "  - Verify progress tracking accuracy"
echo "  - Check vector count scales with video length"
echo ""

wait_for_user

print_step "Step 9: Production Readiness"
echo "============================"
echo ""

echo "9.1 Monitoring Setup"
echo "Consider setting up:"
echo "  □ Pub/Sub message count alerts"
echo "  □ API service error rate monitoring"
echo "  □ Qdrant storage growth tracking"
echo "  □ Chat-copilot response time monitoring"
echo ""

echo "9.2 Backup and Recovery"
echo "Ensure you have:"
echo "  □ Database backups (video processing status)"
echo "  □ Qdrant collection backups"
echo "  □ GCS transcript file retention policy"
echo ""

echo "9.3 Scaling Considerations"
echo "Monitor and adjust:"
echo "  □ Transcription service replica count"
echo "  □ API service memory limits"
echo "  □ Chat-copilot processing capacity"
echo "  □ Qdrant storage limits"
echo ""

echo ""
print_success "Integration testing guide complete!"
echo ""
echo "🎉 Your transcript-to-vector integration is ready for testing!"
echo ""
echo "Next steps:"
echo "1. Follow the manual testing procedure in Step 5"
echo "2. Use the monitoring commands to watch the pipeline"
echo "3. Validate results using the checklist in Step 6"
echo "4. Report any issues for debugging"
echo ""
echo "For ongoing monitoring, use:"
echo "  ./scripts/check-vector-integration.sh"
echo ""