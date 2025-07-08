#!/bin/bash

# Script to check the status of transcript-to-vector integration
# This helps verify all components are properly configured and running

set -e

echo "🔍 Checking Transcript-to-Vector Integration Status..."
echo "=================================================="
echo ""

# Configuration
PROJECT_ID="rag-widget"
RESULTS_TOPIC="video-processing-results"
RESULTS_SUB="video-processing-results-sub"

# Check if gcloud is authenticated
echo "1️⃣ Checking GCP Authentication..."
if gcloud auth list --filter=status:ACTIVE --format="value(account)" &>/dev/null; then
    ACCOUNT=$(gcloud auth list --filter=status:ACTIVE --format="value(account)")
    echo "✅ Authenticated as: $ACCOUNT"
else
    echo "❌ Not authenticated. Run: gcloud auth login"
    exit 1
fi

# Set project
gcloud config set project $PROJECT_ID &>/dev/null
echo "✅ Project set to: $PROJECT_ID"
echo ""

# Check Pub/Sub infrastructure
echo "2️⃣ Checking Pub/Sub Infrastructure..."
if gcloud pubsub topics describe $RESULTS_TOPIC &>/dev/null; then
    echo "✅ Topic exists: $RESULTS_TOPIC"
else
    echo "❌ Topic missing: $RESULTS_TOPIC"
    echo "   Run: ./scripts/setup-gcp-pubsub-results-topic.sh"
fi

if gcloud pubsub subscriptions describe $RESULTS_SUB &>/dev/null; then
    echo "✅ Subscription exists: $RESULTS_SUB"
    
    # Check for pending messages
    MESSAGE_COUNT=$(gcloud pubsub subscriptions pull $RESULTS_SUB --limit=1 --format="value(message.data)" 2>/dev/null | wc -l)
    if [ $MESSAGE_COUNT -gt 0 ]; then
        echo "📬 Pending messages in subscription: Yes"
    else
        echo "📭 Pending messages in subscription: No"
    fi
else
    echo "❌ Subscription missing: $RESULTS_SUB"
fi
echo ""

# Check Kubernetes deployments
echo "3️⃣ Checking Kubernetes Deployments..."
if command -v kubectl &>/dev/null; then
    # Check API service
    if kubectl get deployment api-service &>/dev/null; then
        REPLICAS=$(kubectl get deployment api-service -o jsonpath='{.status.readyReplicas}')
        DESIRED=$(kubectl get deployment api-service -o jsonpath='{.spec.replicas}')
        if [ "$REPLICAS" == "$DESIRED" ]; then
            echo "✅ API Service: $REPLICAS/$DESIRED replicas ready"
            
            # Check for transcript memory service in logs
            if kubectl logs -l app=api-service --tail=1000 2>/dev/null | grep -q "Transcript memory service started"; then
                echo "✅ Transcript Memory Service: Started"
            else
                echo "⚠️  Transcript Memory Service: Not found in recent logs"
            fi
        else
            echo "❌ API Service: Only $REPLICAS/$DESIRED replicas ready"
        fi
    else
        echo "❌ API Service: Deployment not found"
    fi
    
    # Check transcription service
    if kubectl get deployment youtube-video-transcriptor &>/dev/null; then
        REPLICAS=$(kubectl get deployment youtube-video-transcriptor -o jsonpath='{.status.readyReplicas}')
        DESIRED=$(kubectl get deployment youtube-video-transcriptor -o jsonpath='{.spec.replicas}')
        if [ "$REPLICAS" == "$DESIRED" ]; then
            echo "✅ Transcription Service: $REPLICAS/$DESIRED replicas ready"
            
            # Check for results topic configuration
            if kubectl logs -l app=youtube-video-transcriptor --tail=1000 2>/dev/null | grep -q "Results publishing enabled"; then
                echo "✅ Results Publishing: Enabled"
            else
                echo "⚠️  Results Publishing: Not found in recent logs"
            fi
        else
            echo "❌ Transcription Service: Only $REPLICAS/$DESIRED replicas ready"
        fi
    else
        echo "❌ Transcription Service: Deployment not found"
    fi
    
    # Check chat-copilot
    if kubectl get deployment chat-copilot-webapi &>/dev/null; then
        REPLICAS=$(kubectl get deployment chat-copilot-webapi -o jsonpath='{.status.readyReplicas}')
        DESIRED=$(kubectl get deployment chat-copilot-webapi -o jsonpath='{.spec.replicas}')
        if [ "$REPLICAS" == "$DESIRED" ]; then
            echo "✅ Chat-Copilot: $REPLICAS/$DESIRED replicas ready"
        else
            echo "❌ Chat-Copilot: Only $REPLICAS/$DESIRED replicas ready"
        fi
    else
        echo "❌ Chat-Copilot: Deployment not found"
    fi
else
    echo "⚠️  kubectl not available - skipping Kubernetes checks"
fi
echo ""

# Check environment variables
echo "4️⃣ Checking Environment Variables..."
if command -v kubectl &>/dev/null; then
    # Check API service env vars
    if kubectl get deployment api-service &>/dev/null; then
        if kubectl get deployment api-service -o json | jq -r '.spec.template.spec.containers[0].env[] | select(.name == "GCP_PUBSUB_RESULTS_TOPIC")' &>/dev/null | grep -q "GCP_PUBSUB_RESULTS_TOPIC"; then
            echo "✅ API Service: GCP_PUBSUB_RESULTS_TOPIC configured"
        else
            echo "❌ API Service: GCP_PUBSUB_RESULTS_TOPIC not configured"
        fi
    fi
    
    # Check transcription service env vars
    if kubectl get deployment youtube-video-transcriptor &>/dev/null; then
        if kubectl get deployment youtube-video-transcriptor -o json | jq -r '.spec.template.spec.containers[0].env[] | select(.name == "RESULTS_TOPIC_ID")' &>/dev/null | grep -q "RESULTS_TOPIC_ID"; then
            echo "✅ Transcription Service: RESULTS_TOPIC_ID configured"
        else
            echo "❌ Transcription Service: RESULTS_TOPIC_ID not configured"
        fi
    fi
fi
echo ""

# Check recent activity
echo "5️⃣ Recent Activity Check..."
if command -v kubectl &>/dev/null; then
    # Check for recent transcription completions
    echo "Recent transcription completions (last 5):"
    kubectl logs -l app=youtube-video-transcriptor --tail=1000 2>/dev/null | grep "transcription_completed" | tail -5 || echo "  None found"
    
    echo ""
    echo "Recent memory imports (last 5):"
    kubectl logs -l app=api-service --tail=1000 2>/dev/null | grep -i "transcript.*import" | tail -5 || echo "  None found"
fi
echo ""

# Summary
echo "📊 Summary"
echo "========="
echo ""
echo "To fully test the integration:"
echo "1. Process a video through the dashboard"
echo "2. Watch transcription progress stop at 90%"
echo "3. Check API service logs for memory import activity"
echo "4. Verify vectors appear in Qdrant collection"
echo "5. Test chat functionality with the processed video"
echo ""
echo "For detailed monitoring, run:"
echo "  kubectl logs -f -l app=youtube-video-transcriptor | grep -E '(90%|completed|results)'"
echo "  kubectl logs -f -l app=api-service | grep -i memory"
echo ""