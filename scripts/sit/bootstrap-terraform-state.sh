#!/bin/bash
# Bootstrap Terraform State Bucket
# This script creates the GCS bucket for Terraform state storage.
# Run this ONCE before running terraform init for the first time.

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

# Configuration
PROJECT_ID="${GCP_PROJECT_ID:-rag-widget}"
BUCKET_NAME="${TERRAFORM_STATE_BUCKET:-rag-widget-terraform-state}"
REGION="${GCP_REGION:-us-central1}"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

print_status() { echo -e "${BLUE}[INFO]${NC} $1"; }
print_success() { echo -e "${GREEN}[SUCCESS]${NC} $1"; }
print_warning() { echo -e "${YELLOW}[WARNING]${NC} $1"; }
print_error() { echo -e "${RED}[ERROR]${NC} $1"; }

# Check prerequisites
check_prerequisites() {
    print_status "Checking prerequisites..."

    if ! command -v gcloud &> /dev/null; then
        print_error "gcloud CLI is not installed"
        exit 1
    fi

    # Check GCP authentication
    if ! gcloud auth list --filter=status:ACTIVE --format="value(account)" | grep -q .; then
        print_error "Not authenticated to GCP. Run: gcloud auth login"
        exit 1
    fi

    # Verify project exists and we have access
    if ! gcloud projects describe "$PROJECT_ID" &> /dev/null; then
        print_error "Cannot access project: $PROJECT_ID"
        print_error "Run: gcloud config set project $PROJECT_ID"
        exit 1
    fi

    print_success "Prerequisites met"
}

# Check if bucket already exists
check_bucket_exists() {
    if gsutil ls -b "gs://$BUCKET_NAME" &> /dev/null; then
        print_success "Bucket gs://$BUCKET_NAME already exists"
        return 0
    fi
    return 1
}

# Create the Terraform state bucket
create_bucket() {
    print_status "Creating Terraform state bucket: gs://$BUCKET_NAME"

    # Create bucket with versioning enabled
    gsutil mb -p "$PROJECT_ID" -l "$REGION" -c STANDARD "gs://$BUCKET_NAME"

    # Enable versioning for state file recovery
    gsutil versioning set on "gs://$BUCKET_NAME"

    # Set lifecycle rule to delete old versions after 30 days
    cat > /tmp/lifecycle.json << 'EOF'
{
  "rule": [
    {
      "action": {"type": "Delete"},
      "condition": {
        "numNewerVersions": 5,
        "isLive": false
      }
    }
  ]
}
EOF
    gsutil lifecycle set /tmp/lifecycle.json "gs://$BUCKET_NAME"
    rm /tmp/lifecycle.json

    # Set uniform bucket-level access
    gsutil uniformbucketlevelaccess set on "gs://$BUCKET_NAME"

    print_success "Bucket created successfully"
}

# Display bucket info
display_info() {
    echo ""
    print_status "Terraform State Bucket Configuration:"
    echo "  Bucket Name: $BUCKET_NAME"
    echo "  Project: $PROJECT_ID"
    echo "  Region: $REGION"
    echo ""
    print_status "Terraform backend configuration:"
    echo '  backend "gcs" {'
    echo "    bucket = \"$BUCKET_NAME\""
    echo '    prefix = "sit/gke-cluster"'
    echo '  }'
    echo ""
    print_status "You can now run: cd terraform/sit && terraform init"
}

# Main
main() {
    echo "======================================"
    echo "  Terraform State Bucket Bootstrap"
    echo "======================================"
    echo ""

    check_prerequisites

    if check_bucket_exists; then
        display_info
        exit 0
    fi

    create_bucket
    display_info

    print_success "Bootstrap complete!"
}

main "$@"
