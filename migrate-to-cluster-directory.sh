#!/bin/bash

# Migration script to move microservice repos to dedicated cluster directory
# This script preserves git history and updates all references

set -e  # Exit on error

# Color codes for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Configuration
CURRENT_DIR="/home/rgann"
TARGET_DIR="/home/rgann/rag-widget-minikube-cluster"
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

# Check if target directory exists
if [ ! -d "$TARGET_DIR" ]; then
    print_error "Target directory $TARGET_DIR does not exist"
    exit 1
fi

echo -e "${BLUE}=== Microservice Repository Migration Script ===${NC}"
echo ""
print_status "This script will move repositories to: $TARGET_DIR"
print_status "Repositories to move: ${REPOS[@]}"
echo ""

# Check for uncommitted changes in all repos
print_status "Checking for uncommitted changes..."
for repo in "${REPOS[@]}"; do
    if [ -d "$CURRENT_DIR/$repo" ]; then
        cd "$CURRENT_DIR/$repo"
        if ! git diff-index --quiet HEAD 2>/dev/null; then
            print_error "Uncommitted changes found in $repo"
            print_error "Please commit or stash changes before proceeding"
            exit 1
        fi
        print_success "$repo: No uncommitted changes"
    fi
done

echo ""
print_warning "This script will:"
echo "  1. Move repositories to $TARGET_DIR"
echo "  2. Update all hardcoded paths in configuration files"
echo "  3. Create symbolic links for backward compatibility (optional)"
echo ""
read -p "Do you want to proceed? (y/n): " -n 1 -r
echo ""
if [[ ! $REPLY =~ ^[Yy]$ ]]; then
    print_warning "Migration cancelled"
    exit 0
fi

echo ""
print_status "Starting migration..."

# Step 1: Move repositories preserving git history
for repo in "${REPOS[@]}"; do
    if [ -d "$CURRENT_DIR/$repo" ]; then
        print_status "Moving $repo..."
        mv "$CURRENT_DIR/$repo" "$TARGET_DIR/"
        print_success "$repo moved successfully"
    else
        print_warning "$repo not found, skipping..."
    fi
done

# Step 2: Create update script for configuration files
print_status "Creating configuration update script..."
cat > "$TARGET_DIR/update-configs.sh" << 'EOF'
#!/bin/bash

# Update script for configuration files after migration
CLUSTER_DIR="/home/rgann/rag-widget-minikube-cluster"

echo "Updating configuration files..."

# Update docker-compose.yml
if [ -f "$CLUSTER_DIR/rag-widget/docker-compose.yml" ]; then
    sed -i "s|/home/rgann/test-landing-page|$CLUSTER_DIR/test-landing-page|g" "$CLUSTER_DIR/rag-widget/docker-compose.yml"
    sed -i "s|/home/rgann/chat-copilot|$CLUSTER_DIR/chat-copilot|g" "$CLUSTER_DIR/rag-widget/docker-compose.yml"
    echo "✓ Updated docker-compose.yml"
fi

# Update build-minikube-images.sh
if [ -f "$CLUSTER_DIR/rag-widget/scripts/build-minikube-images.sh" ]; then
    sed -i "s|/home/rgann/test-landing-page|$CLUSTER_DIR/test-landing-page|g" "$CLUSTER_DIR/rag-widget/scripts/build-minikube-images.sh"
    sed -i "s|/home/rgann/chat-copilot|$CLUSTER_DIR/chat-copilot|g" "$CLUSTER_DIR/rag-widget/scripts/build-minikube-images.sh"
    sed -i "s|/home/rgann/youtube-video-transcriptor|$CLUSTER_DIR/youtube-video-transcriptor|g" "$CLUSTER_DIR/rag-widget/scripts/build-minikube-images.sh"
    sed -i "s|/home/rgann/rag-widget|$CLUSTER_DIR/rag-widget|g" "$CLUSTER_DIR/rag-widget/scripts/build-minikube-images.sh"
    echo "✓ Updated build-minikube-images.sh"
fi

# Update any other shell scripts
for script in "$CLUSTER_DIR/rag-widget/scripts/"*.sh; do
    if [ -f "$script" ]; then
        sed -i "s|/home/rgann/rag-widget|$CLUSTER_DIR/rag-widget|g" "$script"
    fi
done

echo "Configuration updates complete!"
EOF

chmod +x "$TARGET_DIR/update-configs.sh"

# Step 3: Execute the update script
print_status "Updating configuration files..."
cd "$TARGET_DIR"
./update-configs.sh

# Step 4: Create backward compatibility symlinks (optional)
echo ""
read -p "Do you want to create symbolic links for backward compatibility? (y/n): " -n 1 -r
echo ""
if [[ $REPLY =~ ^[Yy]$ ]]; then
    print_status "Creating symbolic links..."
    for repo in "${REPOS[@]}"; do
        if [ -d "$TARGET_DIR/$repo" ]; then
            ln -sf "$TARGET_DIR/$repo" "$CURRENT_DIR/$repo"
            print_success "Created symlink: $CURRENT_DIR/$repo -> $TARGET_DIR/$repo"
        fi
    done
fi

# Step 5: Create environment setup script
print_status "Creating environment setup script..."
cat > "$TARGET_DIR/setup-environment.sh" << 'EOF'
#!/bin/bash

# Environment setup script for the cluster directory
export CLUSTER_DIR="/home/rgann/rag-widget-minikube-cluster"
export RAG_WIDGET_DIR="$CLUSTER_DIR/rag-widget"
export TRANSCRIPTOR_DIR="$CLUSTER_DIR/youtube-video-transcriptor"
export LANDING_PAGE_DIR="$CLUSTER_DIR/test-landing-page"
export CHAT_COPILOT_DIR="$CLUSTER_DIR/chat-copilot"

echo "Environment variables set:"
echo "  CLUSTER_DIR=$CLUSTER_DIR"
echo "  RAG_WIDGET_DIR=$RAG_WIDGET_DIR"
echo "  TRANSCRIPTOR_DIR=$TRANSCRIPTOR_DIR"
echo "  LANDING_PAGE_DIR=$LANDING_PAGE_DIR"
echo "  CHAT_COPILOT_DIR=$CHAT_COPILOT_DIR"

# Add to PATH for easy access to scripts
export PATH="$RAG_WIDGET_DIR/scripts:$PATH"
EOF

chmod +x "$TARGET_DIR/setup-environment.sh"

# Step 6: Create README for the cluster directory
cat > "$TARGET_DIR/README.md" << 'EOF'
# RAG Widget Minikube Cluster

This directory contains all microservice repositories for the RAG Widget Kubernetes cluster.

## Directory Structure

```
rag-widget-minikube-cluster/
├── rag-widget/              # Main API service and dashboard
├── youtube-video-transcriptor/  # Video transcription service
├── test-landing-page/       # Marketing landing page
├── chat-copilot/           # Semantic kernel chat service
├── setup-environment.sh    # Environment setup script
└── update-configs.sh       # Configuration update script
```

## Quick Start

1. Source the environment setup:
   ```bash
   source setup-environment.sh
   ```

2. Build Docker images for Minikube:
   ```bash
   cd rag-widget
   ./scripts/build-minikube-images.sh
   ```

3. Deploy to Minikube:
   ```bash
   ./scripts/deploy-minikube.sh
   ```

## Development

Each repository maintains its own git history and can be developed independently.

### Working with individual services:

- **API Service**: `cd rag-widget && npm run dev`
- **Transcriptor**: `cd youtube-video-transcriptor && python cloud-vm-processor.py`
- **Landing Page**: `cd test-landing-page && npm start`
- **Chat Copilot**: `cd chat-copilot && dotnet run`

## Migration Notes

This cluster directory was created to consolidate all microservices in one location.
All absolute paths have been updated to use the new structure.
EOF

print_success "README.md created"

# Step 7: Verification
echo ""
print_status "Performing verification..."
cd "$TARGET_DIR"

# Check that all repos exist
for repo in "${REPOS[@]}"; do
    if [ -d "$TARGET_DIR/$repo" ]; then
        if [ -d "$TARGET_DIR/$repo/.git" ]; then
            print_success "$repo: Repository moved successfully with git history"
        else
            print_warning "$repo: Directory exists but no .git folder found"
        fi
    else
        print_error "$repo: Repository not found in target directory"
    fi
done

# Check configuration files
if [ -f "$TARGET_DIR/rag-widget/docker-compose.yml" ]; then
    if grep -q "$TARGET_DIR" "$TARGET_DIR/rag-widget/docker-compose.yml"; then
        print_success "docker-compose.yml updated with new paths"
    else
        print_warning "docker-compose.yml may need manual review"
    fi
fi

echo ""
echo -e "${GREEN}=== Migration Complete ===${NC}"
echo ""
print_success "All repositories have been moved to: $TARGET_DIR"
echo ""
echo "Next steps:"
echo "  1. cd $TARGET_DIR"
echo "  2. source setup-environment.sh"
echo "  3. Test Docker builds: cd rag-widget && docker-compose build"
echo "  4. Test Minikube deployment: ./scripts/build-minikube-images.sh"
echo ""
print_warning "Important: Update any CI/CD pipelines or external references to use the new paths"