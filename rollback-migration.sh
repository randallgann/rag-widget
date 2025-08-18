#!/bin/bash

# Rollback script to restore repositories to original location
# Use this if migration encounters issues

set -e  # Exit on error

# Color codes for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Configuration
ORIGINAL_DIR="/home/rgann"
CLUSTER_DIR="/home/rgann/rag-widget-minikube-cluster"
REPOS=("rag-widget" "youtube-video-transcriptor" "test-landing-page" "chat-copilot")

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

echo -e "${RED}=== Migration Rollback Script ===${NC}"
echo ""
print_warning "This script will restore repositories to their original location"
print_warning "Original location: $ORIGINAL_DIR"
print_warning "Current location: $CLUSTER_DIR"
echo ""
read -p "Do you want to proceed with rollback? (y/n): " -n 1 -r
echo ""
if [[ ! $REPLY =~ ^[Yy]$ ]]; then
    print_warning "Rollback cancelled"
    exit 0
fi

echo ""
print_status "Starting rollback..."

# Step 1: Remove any symbolic links
for repo in "${REPOS[@]}"; do
    if [ -L "$ORIGINAL_DIR/$repo" ]; then
        print_status "Removing symbolic link: $ORIGINAL_DIR/$repo"
        rm "$ORIGINAL_DIR/$repo"
    fi
done

# Step 2: Move repositories back
for repo in "${REPOS[@]}"; do
    if [ -d "$CLUSTER_DIR/$repo" ]; then
        print_status "Moving $repo back to original location..."
        mv "$CLUSTER_DIR/$repo" "$ORIGINAL_DIR/"
        print_success "$repo restored to $ORIGINAL_DIR"
    else
        print_warning "$repo not found in cluster directory"
    fi
done

# Step 3: Restore original paths in configuration files
print_status "Restoring original configuration paths..."

# Restore docker-compose.yml
if [ -f "$ORIGINAL_DIR/rag-widget/docker-compose.yml" ]; then
    sed -i "s|$CLUSTER_DIR/test-landing-page|/home/rgann/test-landing-page|g" "$ORIGINAL_DIR/rag-widget/docker-compose.yml"
    sed -i "s|$CLUSTER_DIR/chat-copilot|/home/rgann/chat-copilot|g" "$ORIGINAL_DIR/rag-widget/docker-compose.yml"
    print_success "Restored docker-compose.yml"
fi

# Restore build-minikube-images.sh
if [ -f "$ORIGINAL_DIR/rag-widget/scripts/build-minikube-images.sh" ]; then
    sed -i "s|$CLUSTER_DIR/test-landing-page|/home/rgann/test-landing-page|g" "$ORIGINAL_DIR/rag-widget/scripts/build-minikube-images.sh"
    sed -i "s|$CLUSTER_DIR/chat-copilot|/home/rgann/chat-copilot|g" "$ORIGINAL_DIR/rag-widget/scripts/build-minikube-images.sh"
    sed -i "s|$CLUSTER_DIR/youtube-video-transcriptor|/home/rgann/youtube-video-transcriptor|g" "$ORIGINAL_DIR/rag-widget/scripts/build-minikube-images.sh"
    sed -i "s|$CLUSTER_DIR/rag-widget|/home/rgann/rag-widget|g" "$ORIGINAL_DIR/rag-widget/scripts/build-minikube-images.sh"
    print_success "Restored build-minikube-images.sh"
fi

# Step 4: Verification
echo ""
print_status "Verifying rollback..."
for repo in "${REPOS[@]}"; do
    if [ -d "$ORIGINAL_DIR/$repo" ]; then
        if [ -d "$ORIGINAL_DIR/$repo/.git" ]; then
            print_success "$repo: Successfully restored with git history"
        else
            print_warning "$repo: Directory restored but no .git folder found"
        fi
    else
        print_error "$repo: Not found in original location"
    fi
done

echo ""
echo -e "${GREEN}=== Rollback Complete ===${NC}"
echo ""
print_success "Repositories have been restored to: $ORIGINAL_DIR"
echo ""
echo "You can now continue working from the original locations."