#!/bin/bash

# Script to validate Qdrant vectors after transcript processing
# This helps verify that vectors are correctly stored with proper metadata

set -e

echo "🔍 Validating Qdrant Vector Storage"
echo "==================================="
echo ""

# Configuration
QDRANT_URL="http://localhost:6333"  # Adjust if different
if command -v kubectl &>/dev/null; then
    # Try to get Qdrant URL from Kubernetes
    QDRANT_SERVICE=$(kubectl get service qdrant-service -o jsonpath='{.spec.clusterIP}' 2>/dev/null || echo "")
    if [ ! -z "$QDRANT_SERVICE" ]; then
        QDRANT_URL="http://$QDRANT_SERVICE:6333"
    fi
fi

# Color codes
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
BLUE='\033[0;34m'
NC='\033[0m'

print_success() {
    echo -e "${GREEN}✅ $1${NC}"
}

print_warning() {
    echo -e "${YELLOW}⚠️  $1${NC}"
}

print_error() {
    echo -e "${RED}❌ $1${NC}"
}

print_info() {
    echo -e "${BLUE}ℹ️  $1${NC}"
}

# Function to test Qdrant connection
test_qdrant_connection() {
    echo "Testing Qdrant connection at: $QDRANT_URL"
    
    if command -v curl &>/dev/null; then
        if curl -s "$QDRANT_URL/health" &>/dev/null; then
            print_success "Qdrant is accessible"
            return 0
        else
            print_error "Cannot connect to Qdrant at $QDRANT_URL"
            echo "Try one of these URLs instead:"
            echo "  - http://localhost:6333 (if running locally)"
            echo "  - Access Qdrant dashboard and check the API endpoint"
            return 1
        fi
    else
        print_warning "curl not available - skipping connection test"
        return 0
    fi
}

# Function to list collections
list_collections() {
    echo ""
    echo "📚 Listing Collections"
    echo "====================="
    
    if command -v curl &>/dev/null; then
        COLLECTIONS=$(curl -s "$QDRANT_URL/collections" | jq -r '.result.collections[].name' 2>/dev/null)
        
        if [ $? -eq 0 ] && [ ! -z "$COLLECTIONS" ]; then
            echo "Found collections:"
            while IFS= read -r collection; do
                if [[ $collection == cc-* ]]; then
                    print_success "  $collection (matches naming pattern)"
                else
                    echo "  $collection"
                fi
            done <<< "$COLLECTIONS"
        else
            print_warning "No collections found or failed to retrieve"
        fi
    else
        print_warning "curl not available - cannot list collections"
    fi
}

# Function to check specific collection
check_collection() {
    local collection_name=$1
    echo ""
    echo "🔍 Checking Collection: $collection_name"
    echo "========================================"
    
    if command -v curl &>/dev/null; then
        # Get collection info
        COLLECTION_INFO=$(curl -s "$QDRANT_URL/collections/$collection_name" 2>/dev/null)
        
        if [ $? -eq 0 ]; then
            POINTS_COUNT=$(echo "$COLLECTION_INFO" | jq -r '.result.points_count' 2>/dev/null)
            VECTOR_SIZE=$(echo "$COLLECTION_INFO" | jq -r '.result.config.params.vectors.size' 2>/dev/null)
            DISTANCE=$(echo "$COLLECTION_INFO" | jq -r '.result.config.params.vectors.distance' 2>/dev/null)
            
            if [ "$POINTS_COUNT" != "null" ] && [ "$POINTS_COUNT" -gt 0 ]; then
                print_success "Points count: $POINTS_COUNT"
                print_info "Vector size: $VECTOR_SIZE"
                print_info "Distance metric: $DISTANCE"
                
                # Check if vector size matches expected (1536 for text-embedding-ada-002)
                if [ "$VECTOR_SIZE" = "1536" ]; then
                    print_success "Vector size matches text-embedding-ada-002 model"
                else
                    print_warning "Vector size ($VECTOR_SIZE) doesn't match expected 1536"
                fi
                
                return 0
            else
                print_warning "Collection exists but has no points (empty)"
                return 1
            fi
        else
            print_error "Failed to get collection info"
            return 1
        fi
    else
        print_warning "curl not available - cannot check collection"
        return 0
    fi
}

# Function to sample vector metadata
sample_vector_metadata() {
    local collection_name=$1
    echo ""
    echo "📋 Sampling Vector Metadata"
    echo "==========================="
    
    if command -v curl &>/dev/null; then
        # Get a few sample points
        SAMPLE_DATA=$(curl -s -X POST "$QDRANT_URL/collections/$collection_name/points/scroll" \
            -H "Content-Type: application/json" \
            -d '{"limit": 3, "with_payload": true, "with_vector": false}' 2>/dev/null)
        
        if [ $? -eq 0 ]; then
            echo "$SAMPLE_DATA" | jq -r '.result.points[] | "Point ID: " + (.id | tostring) + "\nMetadata: " + (.payload | tostring) + "\n---"' 2>/dev/null | while IFS= read -r line; do
                if [[ $line == "Point ID:"* ]]; then
                    print_info "$line"
                elif [[ $line == "Metadata:"* ]]; then
                    echo "$line"
                elif [[ $line == "---" ]]; then
                    echo ""
                else
                    echo "$line"
                fi
            done
            
            # Check for required metadata fields
            echo "Checking for required metadata fields..."
            HAS_VIDEO_ID=$(echo "$SAMPLE_DATA" | jq -r '.result.points[0].payload.video_id // empty' 2>/dev/null)
            HAS_USER_ID=$(echo "$SAMPLE_DATA" | jq -r '.result.points[0].payload.user_id // empty' 2>/dev/null)
            HAS_CHANNEL_ID=$(echo "$SAMPLE_DATA" | jq -r '.result.points[0].payload.channel_id // empty' 2>/dev/null)
            HAS_START_TIME=$(echo "$SAMPLE_DATA" | jq -r '.result.points[0].payload.start_time // empty' 2>/dev/null)
            HAS_CONTENT_TYPE=$(echo "$SAMPLE_DATA" | jq -r '.result.points[0].payload.content_type // empty' 2>/dev/null)
            
            [ ! -z "$HAS_VIDEO_ID" ] && print_success "video_id metadata present" || print_warning "video_id metadata missing"
            [ ! -z "$HAS_USER_ID" ] && print_success "user_id metadata present" || print_warning "user_id metadata missing"
            [ ! -z "$HAS_CHANNEL_ID" ] && print_success "channel_id metadata present" || print_warning "channel_id metadata missing"
            [ ! -z "$HAS_START_TIME" ] && print_success "start_time metadata present" || print_warning "start_time metadata missing"
            [ "$HAS_CONTENT_TYPE" = "video_transcript" ] && print_success "content_type is video_transcript" || print_warning "content_type not set to video_transcript"
            
        else
            print_error "Failed to retrieve sample points"
        fi
    else
        print_warning "curl not available - cannot sample metadata"
    fi
}

# Function to test vector search
test_vector_search() {
    local collection_name=$1
    echo ""
    echo "🔎 Testing Vector Search"
    echo "======================="
    
    if command -v curl &>/dev/null; then
        print_info "Testing search functionality..."
        
        # Try a simple text search (this would normally require embedding the query text)
        # For now, just test the search endpoint with a dummy vector
        SEARCH_RESULT=$(curl -s -X POST "$QDRANT_URL/collections/$collection_name/points/search" \
            -H "Content-Type: application/json" \
            -d '{
                "vector": [0.1, 0.2, 0.3],
                "limit": 1,
                "with_payload": true
            }' 2>/dev/null)
        
        if [ $? -eq 0 ]; then
            RESULT_COUNT=$(echo "$SEARCH_RESULT" | jq -r '.result | length' 2>/dev/null)
            if [ "$RESULT_COUNT" -gt 0 ]; then
                print_success "Search endpoint is functional"
                print_info "Note: Actual search requires proper query embedding"
            else
                print_warning "Search endpoint works but returned no results"
            fi
        else
            print_error "Search endpoint test failed"
        fi
    else
        print_warning "curl not available - cannot test search"
    fi
}

# Main execution
echo "🎯 Qdrant Vector Validation Tool"
echo ""
echo "This tool helps verify that transcript vectors are properly stored in Qdrant"
echo "after the transcript-to-vector integration processes a video."
echo ""

# Test connection
if ! test_qdrant_connection; then
    echo ""
    echo "❌ Cannot proceed without Qdrant connection"
    echo ""
    echo "Troubleshooting steps:"
    echo "1. Verify Qdrant is running:"
    if command -v kubectl &>/dev/null; then
        echo "   kubectl get pods -l app=qdrant"
    fi
    echo "2. Check if you can access the Qdrant dashboard"
    echo "3. Try different URLs: http://localhost:6333 or cluster IP"
    exit 1
fi

# List all collections
list_collections

echo ""
echo "👥 Finding User Collections"
echo "==========================="

# Look for collections that match the pattern
if command -v curl &>/dev/null; then
    TRANSCRIPT_COLLECTIONS=$(curl -s "$QDRANT_URL/collections" | jq -r '.result.collections[].name' 2>/dev/null | grep "^cc-" || echo "")
    
    if [ ! -z "$TRANSCRIPT_COLLECTIONS" ]; then
        echo "Found user collections:"
        echo "$TRANSCRIPT_COLLECTIONS" | while IFS= read -r collection; do
            print_info "  $collection"
        done
        
        echo ""
        echo "🔍 Detailed Analysis"
        echo "==================="
        
        # Check each collection
        echo "$TRANSCRIPT_COLLECTIONS" | while IFS= read -r collection; do
            if check_collection "$collection"; then
                sample_vector_metadata "$collection"
                test_vector_search "$collection"
            fi
            echo ""
        done
    else
        print_warning "No user collections found matching pattern cc-*"
        echo ""
        echo "This could mean:"
        echo "- No videos have been processed through the new integration yet"
        echo "- Collections are being created with a different naming pattern"
        echo "- There was an error in the transcript import process"
        echo ""
        echo "Try processing a video and run this script again."
    fi
else
    print_error "curl not available - cannot analyze collections"
fi

# Manual verification guide
echo ""
echo "📖 Manual Verification Guide"
echo "============================"
echo ""
echo "To manually verify vectors in Qdrant dashboard:"
echo ""
echo "1. Open Qdrant dashboard in browser (usually port 6333)"
echo "2. Look for collections named: cc-{userId}-{channelId}-default"
echo "3. Click on a collection to view details"
echo "4. Check:"
echo "   □ Points count > 0"
echo "   □ Vector size = 1536"
echo "   □ Distance = Cosine"
echo "5. Click 'Browse' to see individual vectors"
echo "6. Verify metadata includes:"
echo "   □ video_id (YouTube video ID)"
echo "   □ user_id (database user ID)"
echo "   □ channel_id (database channel ID)"
echo "   □ start_time and end_time (segment timing)"
echo "   □ content_type = 'video_transcript'"
echo ""

echo "🔄 Next Steps"
echo "============="
echo ""
echo "If vectors are present and correctly formatted:"
echo "  ✅ Test chat functionality with questions about the video content"
echo ""
echo "If vectors are missing or incorrectly formatted:"
echo "  🔧 Check API service logs for import errors:"
echo "     kubectl logs -l app=api-service | grep -i 'transcript\\|import\\|error'"
echo ""
echo "  🔧 Check chat-copilot logs for processing errors:"
echo "     kubectl logs -l app=chat-copilot-webapi | grep -i 'error\\|qdrant'"
echo ""
echo "  🔧 Verify the transcript files exist in GCS:"
echo "     gsutil ls gs://rag-widget-transcription-outputs/*/results/"
echo ""

print_success "Qdrant validation complete!"
echo ""