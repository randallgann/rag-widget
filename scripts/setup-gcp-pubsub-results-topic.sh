#!/bin/bash

# Script to create GCP Pub/Sub infrastructure for video processing results
# This script creates the video-processing-results topic and subscription

set -e

# Configuration
PROJECT_ID="rag-widget"
TOPIC_NAME="video-processing-results"
SUBSCRIPTION_NAME="video-processing-results-sub"
SERVICE_ACCOUNT="pub-sub-publisher@rag-widget.iam.gserviceaccount.com"

echo "🚀 Setting up GCP Pub/Sub infrastructure for video processing results..."
echo "Project: $PROJECT_ID"
echo "Topic: $TOPIC_NAME"
echo "Subscription: $SUBSCRIPTION_NAME"
echo ""

# Set the project
echo "📋 Setting GCP project to $PROJECT_ID..."
gcloud config set project $PROJECT_ID

# Create the topic
echo "📤 Creating Pub/Sub topic: $TOPIC_NAME..."
if gcloud pubsub topics describe $TOPIC_NAME &>/dev/null; then
    echo "✅ Topic $TOPIC_NAME already exists"
else
    gcloud pubsub topics create $TOPIC_NAME
    echo "✅ Topic $TOPIC_NAME created successfully"
fi

# Create the subscription
echo "📥 Creating Pub/Sub subscription: $SUBSCRIPTION_NAME..."
if gcloud pubsub subscriptions describe $SUBSCRIPTION_NAME &>/dev/null; then
    echo "✅ Subscription $SUBSCRIPTION_NAME already exists"
else
    gcloud pubsub subscriptions create $SUBSCRIPTION_NAME \
        --topic=$TOPIC_NAME \
        --ack-deadline=600 \
        --max-delivery-attempts=5 \
        --message-retention-duration=7d
    echo "✅ Subscription $SUBSCRIPTION_NAME created successfully"
fi

# Grant permissions to the service account
echo "🔐 Granting permissions to service account: $SERVICE_ACCOUNT..."

# Publisher permission for transcription service to publish results
gcloud pubsub topics add-iam-policy-binding $TOPIC_NAME \
    --member="serviceAccount:$SERVICE_ACCOUNT" \
    --role="roles/pubsub.publisher"

# Subscriber permission for API service to consume results
gcloud pubsub subscriptions add-iam-policy-binding $SUBSCRIPTION_NAME \
    --member="serviceAccount:$SERVICE_ACCOUNT" \
    --role="roles/pubsub.subscriber"

echo "✅ Permissions granted successfully"

# Test the setup
echo "🧪 Testing Pub/Sub setup..."
TEST_MESSAGE='{"test": "true", "timestamp": "'$(date -u +"%Y-%m-%dT%H:%M:%SZ")'"}'

echo "Publishing test message..."
echo "$TEST_MESSAGE" | gcloud pubsub topics publish $TOPIC_NAME --message=-

echo "Pulling test message..."
PULLED_MESSAGE=$(gcloud pubsub subscriptions pull $SUBSCRIPTION_NAME --auto-ack --limit=1 --format="value(message.data)" 2>/dev/null | base64 -d 2>/dev/null || echo "No message")

if [[ "$PULLED_MESSAGE" == *"test"* ]]; then
    echo "✅ Pub/Sub test successful - message published and received"
else
    echo "⚠️  Test message not received (this might be expected if there are existing messages)"
fi

echo ""
echo "🎉 GCP Pub/Sub infrastructure setup complete!"
echo ""
echo "📋 Summary:"
echo "  Topic: projects/$PROJECT_ID/topics/$TOPIC_NAME"
echo "  Subscription: projects/$PROJECT_ID/subscriptions/$SUBSCRIPTION_NAME"
echo "  Service Account: $SERVICE_ACCOUNT"
echo ""
echo "🔧 Next steps:"
echo "  1. Update transcription service to publish completion messages to this topic"
echo "  2. Deploy API service with new environment variable: GCP_PUBSUB_RESULTS_TOPIC"
echo "  3. Implement transcript memory service to consume messages from this subscription"
echo ""
echo "💡 To test manually:"
echo "  Publish: echo '{\"video_id\":\"test\"}' | gcloud pubsub topics publish $TOPIC_NAME --message=-"
echo "  Pull: gcloud pubsub subscriptions pull $SUBSCRIPTION_NAME --auto-ack --limit=1"