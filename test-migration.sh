#!/bin/bash

# Test script to verify migration was successful
# Run this after migration to ensure everything works

set -e  # Exit on error

# Color codes for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Configuration
CLUSTER_DIR="/home/rgann/rag-widget-minikube-cluster"
REPOS=("rag-widget" "youtube-video-transcriptor" "test-landing-page" "chat-copilot")
FAILED_TESTS=0

# Function to print colored output
print_status() {
    echo -e "${BLUE}[TEST]${NC} $1"
}

print_warning() {
    echo -e "${YELLOW}[WARNING]${NC} $1"
}

print_error() {
    echo -e "${RED}[FAILED]${NC} $1"
    ((FAILED_TESTS++))
}

print_success() {
    echo -e "${GREEN}[PASSED]${NC} $1"
}

echo -e "${BLUE}=== Post-Migration Test Suite ===${NC}"
echo ""

# Test 1: Check if all repositories exist
print_status "Testing repository existence..."
for repo in "${REPOS[@]}"; do
    if [ -d "$CLUSTER_DIR/$repo" ]; then
        print_success "$repo exists in cluster directory"
    else
        print_error "$repo not found in cluster directory"
    fi
done

# Test 2: Check git repositories
print_status "Testing git repository integrity..."
for repo in "${REPOS[@]}"; do
    if [ -d "$CLUSTER_DIR/$repo/.git" ]; then
        cd "$CLUSTER_DIR/$repo"
        if git status > /dev/null 2>&1; then
            print_success "$repo: Git repository is valid"
        else
            print_error "$repo: Git repository is corrupted"
        fi
    else
        print_error "$repo: Not a git repository"
    fi
done

# Test 3: Check configuration files exist
print_status "Testing configuration files..."
CONFIG_FILES=(
    "$CLUSTER_DIR/rag-widget/docker-compose.yml"
    "$CLUSTER_DIR/rag-widget/scripts/build-minikube-images.sh"
    "$CLUSTER_DIR/rag-widget/kubernetes/base/api-service.yml"
    "$CLUSTER_DIR/rag-widget/kubernetes/base/frontend.yml"
)

for file in "${CONFIG_FILES[@]}"; do
    if [ -f "$file" ]; then
        print_success "Found: $(basename $file)"
    else
        print_error "Missing: $file"
    fi
done

# Test 4: Check for correct path updates
print_status "Testing path updates in configuration..."
if [ -f "$CLUSTER_DIR/rag-widget/docker-compose.yml" ]; then
    if grep -q "/home/rgann/rag-widget-minikube-cluster" "$CLUSTER_DIR/rag-widget/docker-compose.yml"; then
        print_success "docker-compose.yml contains updated paths"
    elif grep -q "/home/rgann/test-landing-page\|/home/rgann/chat-copilot" "$CLUSTER_DIR/rag-widget/docker-compose.yml"; then
        print_warning "docker-compose.yml still contains old paths - run update-configs.sh"
    else
        print_success "docker-compose.yml paths look correct"
    fi
fi

# Test 5: Check npm build (if in rag-widget)
if [ -d "$CLUSTER_DIR/rag-widget" ]; then
    print_status "Testing npm build..."
    cd "$CLUSTER_DIR/rag-widget"
    if [ -f "package.json" ]; then
        if npm run build > /dev/null 2>&1; then
            print_success "npm build successful"
        else
            print_error "npm build failed"
        fi
    else
        print_warning "package.json not found"
    fi
fi

# Test 6: Check Docker build context
print_status "Testing Docker build contexts..."
if command -v docker > /dev/null 2>&1; then
    cd "$CLUSTER_DIR/rag-widget"
    
    # Dry run docker-compose config
    if docker-compose config > /dev/null 2>&1; then
        print_success "docker-compose configuration is valid"
    else
        print_error "docker-compose configuration has errors"
    fi
else
    print_warning "Docker not installed, skipping Docker tests"
fi

# Test 7: Check Kubernetes manifests
print_status "Testing Kubernetes manifests..."
if command -v kubectl > /dev/null 2>&1; then
    cd "$CLUSTER_DIR/rag-widget"
    for manifest in kubernetes/*.yml kubernetes/base/*.yml; do
        if [ -f "$manifest" ]; then
            if kubectl apply --dry-run=client -f "$manifest" > /dev/null 2>&1; then
                print_success "$(basename $manifest) is valid"
            else
                print_error "$(basename $manifest) has syntax errors"
            fi
        fi
    done
else
    print_warning "kubectl not installed, skipping Kubernetes tests"
fi

# Test 8: Check environment files
print_status "Testing environment files..."
ENV_FILES=(
    "$CLUSTER_DIR/rag-widget/.env"
    "$CLUSTER_DIR/chat-copilot/docker/webapi/.env"
)

for env_file in "${ENV_FILES[@]}"; do
    if [ -f "$env_file" ]; then
        print_success "Found: $(basename $(dirname $env_file))/$(basename $env_file)"
    else
        print_warning "Missing (optional): $env_file"
    fi
done

# Test 9: Check symbolic links (if created)
print_status "Testing symbolic links..."
for repo in "${REPOS[@]}"; do
    if [ -L "/home/rgann/$repo" ]; then
        if [ -e "/home/rgann/$repo" ]; then
            print_success "Symlink $repo is valid"
        else
            print_error "Symlink $repo is broken"
        fi
    else
        print_warning "No symlink for $repo (optional)"
    fi
done

# Summary
echo ""
echo -e "${BLUE}=== Test Summary ===${NC}"
echo ""
if [ $FAILED_TESTS -eq 0 ]; then
    echo -e "${GREEN}All tests passed! Migration successful.${NC}"
    echo ""
    echo "Next steps:"
    echo "  1. cd $CLUSTER_DIR"
    echo "  2. source setup-environment.sh"
    echo "  3. Test your application workflow"
    exit 0
else
    echo -e "${RED}$FAILED_TESTS tests failed.${NC}"
    echo ""
    echo "To fix issues:"
    echo "  1. Review the failed tests above"
    echo "  2. Run: cd $CLUSTER_DIR && ./update-configs.sh"
    echo "  3. If needed, rollback with: ./rollback-migration.sh"
    exit 1
fi