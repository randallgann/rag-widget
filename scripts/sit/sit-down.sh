#!/bin/bash
# SIT Environment Teardown Script
# Completely removes the SIT environment including all GCP resources
#
# Usage:
#   ./sit-down.sh              - Full teardown with confirmation
#   ./sit-down.sh --force      - Skip confirmation prompt
#   ./sit-down.sh --k8s-only   - Only delete Kubernetes resources, keep infrastructure
#   ./sit-down.sh --dry-run    - Show what would be deleted without executing

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
TERRAFORM_DIR="$PROJECT_ROOT/terraform/sit"

# Configuration
PROJECT_ID="${GCP_PROJECT_ID:-rag-widget}"
ZONE="${GCP_ZONE:-us-central1-a}"
NAMESPACE="rag-widget-sit"
CLUSTER_NAME="rag-widget-sit"

# Flags
FORCE=false
K8S_ONLY=false
DRY_RUN=false

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
NC='\033[0m'

print_status() { echo -e "${BLUE}[INFO]${NC} $1"; }
print_success() { echo -e "${GREEN}[SUCCESS]${NC} $1"; }
print_warning() { echo -e "${YELLOW}[WARNING]${NC} $1"; }
print_error() { echo -e "${RED}[ERROR]${NC} $1"; }
print_step() { echo -e "\n${CYAN}══════════════════════════════════════════════════════════${NC}"; echo -e "${CYAN}  $1${NC}"; echo -e "${CYAN}══════════════════════════════════════════════════════════${NC}\n"; }

# Parse arguments
parse_args() {
    while [[ $# -gt 0 ]]; do
        case $1 in
            --force|-f)
                FORCE=true
                shift
                ;;
            --k8s-only)
                K8S_ONLY=true
                shift
                ;;
            --dry-run)
                DRY_RUN=true
                shift
                ;;
            -h|--help)
                echo "Usage: $0 [OPTIONS]"
                echo ""
                echo "Options:"
                echo "  --force, -f     Skip confirmation prompt"
                echo "  --k8s-only      Only delete Kubernetes resources"
                echo "  --dry-run       Show what would be deleted"
                echo "  -h, --help      Show this help message"
                exit 0
                ;;
            *)
                print_error "Unknown option: $1"
                exit 1
                ;;
        esac
    done
}

# Confirmation prompt
confirm_teardown() {
    if [ "$FORCE" = true ]; then
        return 0
    fi

    echo ""
    print_warning "╔══════════════════════════════════════════════════════════╗"
    print_warning "║           WARNING: DESTRUCTIVE OPERATION                  ║"
    print_warning "╚══════════════════════════════════════════════════════════╝"
    echo ""
    print_warning "This will destroy the SIT environment including:"
    echo "  • All Kubernetes resources in namespace $NAMESPACE"
    echo "  • PostgreSQL data (all databases)"
    echo "  • Qdrant vector data"
    echo "  • Redis job queues"

    if [ "$K8S_ONLY" = false ]; then
        echo "  • GKE cluster ($CLUSTER_NAME)"
        echo "  • VPC network and subnets"
        echo "  • Cloud NAT"
        echo "  • Service accounts"
        echo ""
        echo "GCP resources that will be PRESERVED:"
        echo "  • Terraform state bucket (rag-widget-terraform-state)"
        echo "  • GCP Secret Manager secrets"
        echo "  • Pub/Sub topics and subscriptions"
        echo "  • Cloud Storage buckets (sit-uploads, sit-transcriptions)"
    fi

    echo ""
    read -p "Type 'destroy' to confirm: " response

    if [ "$response" != "destroy" ]; then
        print_status "Teardown cancelled"
        exit 0
    fi
}

# Check if cluster exists
cluster_exists() {
    gcloud container clusters describe "$CLUSTER_NAME" --zone "$ZONE" --project "$PROJECT_ID" &> /dev/null
}

# Configure kubectl if cluster exists
configure_kubectl() {
    if cluster_exists; then
        print_status "Configuring kubectl for cleanup..."
        gcloud container clusters get-credentials "$CLUSTER_NAME" --zone "$ZONE" --project "$PROJECT_ID" 2>/dev/null || true
        return 0
    fi
    return 1
}

# Cleanup Kubernetes resources
cleanup_kubernetes() {
    print_step "Cleaning Up Kubernetes Resources"

    if [ "$DRY_RUN" = true ]; then
        print_status "[DRY RUN] Would delete all resources in namespace $NAMESPACE"
        return
    fi

    # Check if we can connect to cluster
    if ! configure_kubectl; then
        print_warning "Cluster not found or not accessible, skipping K8s cleanup"
        return
    fi

    # Check if namespace exists
    if ! kubectl get namespace "$NAMESPACE" &> /dev/null; then
        print_status "Namespace $NAMESPACE does not exist"
        return
    fi

    print_status "Deleting all resources in namespace $NAMESPACE..."

    # Delete deployments first (graceful shutdown)
    kubectl delete deployments --all -n "$NAMESPACE" --timeout=120s 2>/dev/null || true

    # Delete services
    kubectl delete services --all -n "$NAMESPACE" --timeout=60s 2>/dev/null || true

    # Delete ingresses
    kubectl delete ingresses --all -n "$NAMESPACE" --timeout=60s 2>/dev/null || true

    # Delete PVCs
    print_status "Deleting PersistentVolumeClaims..."
    kubectl delete pvc --all -n "$NAMESPACE" --timeout=120s 2>/dev/null || true

    # Delete secrets
    kubectl delete secrets --all -n "$NAMESPACE" --timeout=60s 2>/dev/null || true

    # Delete configmaps
    kubectl delete configmaps --all -n "$NAMESPACE" --timeout=60s 2>/dev/null || true

    # Delete remaining resources
    kubectl delete all --all -n "$NAMESPACE" --timeout=120s 2>/dev/null || true

    # Delete namespace
    print_status "Deleting namespace $NAMESPACE..."
    kubectl delete namespace "$NAMESPACE" --timeout=300s 2>/dev/null || true

    print_success "Kubernetes cleanup complete"
}

# Cleanup cluster-wide resources
cleanup_cluster_resources() {
    print_step "Cleaning Up Cluster-Wide Resources"

    if [ "$DRY_RUN" = true ]; then
        print_status "[DRY RUN] Would delete ClusterIssuer and other cluster resources"
        return
    fi

    # Check if we can connect to cluster
    if ! kubectl cluster-info &> /dev/null 2>&1; then
        print_warning "Cannot connect to cluster, skipping cluster resource cleanup"
        return
    fi

    # Delete ClusterIssuer for SIT
    print_status "Deleting SIT ClusterIssuer..."
    kubectl delete clusterissuer letsencrypt-sit 2>/dev/null || true

    print_success "Cluster resources cleaned up"
}

# Destroy infrastructure with Terraform
destroy_infrastructure() {
    print_step "Destroying GKE Infrastructure with Terraform"

    if [ "$K8S_ONLY" = true ]; then
        print_status "Skipping infrastructure destruction (--k8s-only flag)"
        return
    fi

    if [ "$DRY_RUN" = true ]; then
        print_status "[DRY RUN] Would run: terraform destroy"
        return
    fi

    cd "$TERRAFORM_DIR"

    # Check if terraform is initialized
    if [ ! -d ".terraform" ]; then
        print_status "Initializing Terraform..."
        terraform init -input=false
    fi

    # Destroy
    print_status "Destroying infrastructure (this may take 5-10 minutes)..."
    terraform destroy -auto-approve

    print_success "Infrastructure destroyed"
}

# Generate cost report
generate_cost_report() {
    print_step "Cost Report"

    echo ""
    print_status "To view detailed cost analysis:"
    echo "  1. Go to: https://console.cloud.google.com/billing"
    echo "  2. Select project: $PROJECT_ID"
    echo "  3. Filter by label: environment=sit"
    echo ""
    print_status "Remaining GCP resources (billed separately):"
    echo "  • Pub/Sub topics: video-processing-*-sit, upload-processing-*-sit"
    echo "  • Storage buckets: rag-widget-sit-uploads, rag-widget-sit-transcriptions"
    echo "  • Terraform state: rag-widget-terraform-state"
    echo ""
    print_status "To delete these resources manually:"
    echo "  gsutil rm -r gs://rag-widget-sit-uploads"
    echo "  gsutil rm -r gs://rag-widget-sit-transcriptions"
    echo "  gcloud pubsub topics delete video-processing-requests-sit"
    echo "  # ... (or wait for Terraform to clean them up on next destroy)"
}

# Verify cleanup
verify_cleanup() {
    print_step "Verifying Cleanup"

    local issues=0

    # Check if cluster exists
    if cluster_exists; then
        print_error "Cluster $CLUSTER_NAME still exists"
        ((issues++))
    else
        print_success "Cluster destroyed"
    fi

    # Check namespace
    if kubectl get namespace "$NAMESPACE" &> /dev/null 2>&1; then
        print_error "Namespace $NAMESPACE still exists"
        ((issues++))
    else
        print_success "Namespace removed"
    fi

    if [ $issues -eq 0 ]; then
        print_success "All resources cleaned up successfully"
    else
        print_warning "$issues issues detected - some resources may need manual cleanup"
    fi
}

# Main execution
main() {
    parse_args "$@"

    echo "======================================"
    echo "  SIT Environment Teardown"
    if [ "$DRY_RUN" = true ]; then
        echo "  [DRY RUN MODE]"
    fi
    if [ "$K8S_ONLY" = true ]; then
        echo "  [K8S ONLY - Infrastructure preserved]"
    fi
    echo "======================================"

    START_TIME=$(date +%s)

    confirm_teardown
    cleanup_kubernetes
    cleanup_cluster_resources
    destroy_infrastructure
    generate_cost_report

    if [ "$DRY_RUN" = false ]; then
        verify_cleanup
    fi

    END_TIME=$(date +%s)
    DURATION=$((END_TIME - START_TIME))

    echo ""
    print_success "SIT environment teardown complete"
    print_success "Total teardown time: $((DURATION / 60)) minutes $((DURATION % 60)) seconds"
}

main "$@"
