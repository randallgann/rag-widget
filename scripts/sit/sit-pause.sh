#!/bin/bash
# SIT Environment Pause Script
# Scales down all workloads and nodes to minimize costs while preserving state
# PVCs (postgres data, qdrant data, redis data) are retained
#
# Usage:
#   ./sit-pause.sh           - Pause the SIT environment
#   ./sit-pause.sh --dry-run - Show what would be done

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

# Configuration
PROJECT_ID="${GCP_PROJECT_ID:-rag-widget}"
ZONE="${GCP_ZONE:-us-central1-a}"
NAMESPACE="rag-widget-sit"
CLUSTER_NAME="rag-widget-sit"
NODE_POOL="spot-pool"

# Flags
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
while [[ $# -gt 0 ]]; do
    case $1 in
        --dry-run)
            DRY_RUN=true
            shift
            ;;
        -h|--help)
            echo "Usage: $0 [--dry-run]"
            echo ""
            echo "Pauses the SIT environment by scaling deployments to 0 and"
            echo "reducing the node pool to 0 nodes. All PVC data is preserved."
            echo ""
            echo "Resume with: ./sit-resume.sh"
            exit 0
            ;;
        *)
            print_error "Unknown option: $1"
            exit 1
            ;;
    esac
done

# Deployments to scale (all 7 services)
DEPLOYMENTS=(
    "api-service"
    "frontend"
    "postgres"
    "qdrant"
    "chat-copilot-webapi"
    "youtube-video-transcriptor"
    "redis"
)

# Check prerequisites
check_prerequisites() {
    print_step "Checking Prerequisites"

    if ! command -v kubectl &> /dev/null; then
        print_error "kubectl not found"
        exit 1
    fi

    if ! command -v gcloud &> /dev/null; then
        print_error "gcloud not found"
        exit 1
    fi

    if ! kubectl get namespace "$NAMESPACE" &> /dev/null; then
        print_error "Namespace $NAMESPACE not found. Is the SIT environment running?"
        exit 1
    fi

    print_success "Prerequisites met"
}

# Save current replica counts for resume
save_replica_counts() {
    print_step "Saving Current Replica Counts"

    local state_file="$SCRIPT_DIR/.sit-pause-state"

    if [ "$DRY_RUN" = true ]; then
        print_status "[DRY RUN] Would save replica counts to $state_file"
        return
    fi

    echo "# SIT pause state - $(date -u '+%Y-%m-%d %H:%M:%S UTC')" > "$state_file"

    for deploy in "${DEPLOYMENTS[@]}"; do
        local replicas
        replicas=$(kubectl get deployment "$deploy" -n "$NAMESPACE" -o jsonpath='{.spec.replicas}' 2>/dev/null || echo "1")
        echo "$deploy=$replicas" >> "$state_file"
        print_status "  $deploy: $replicas replica(s)"
    done

    print_success "State saved to $state_file"
}

# Scale all deployments to 0
scale_down_deployments() {
    print_step "Scaling Deployments to 0 Replicas"

    for deploy in "${DEPLOYMENTS[@]}"; do
        if kubectl get deployment "$deploy" -n "$NAMESPACE" &> /dev/null; then
            if [ "$DRY_RUN" = true ]; then
                print_status "[DRY RUN] Would scale $deploy to 0"
            else
                kubectl scale deployment "$deploy" -n "$NAMESPACE" --replicas=0
                print_status "  Scaled $deploy to 0"
            fi
        else
            print_warning "  Deployment $deploy not found — skipping"
        fi
    done

    if [ "$DRY_RUN" = false ]; then
        print_status "Waiting for pods to terminate..."
        kubectl wait --for=delete pod --all -n "$NAMESPACE" --timeout=120s 2>/dev/null || true
        print_success "All pods terminated"
    fi
}

# Scale node pool to 0
scale_down_nodes() {
    print_step "Scaling Node Pool to 0 Nodes"

    if [ "$DRY_RUN" = true ]; then
        print_status "[DRY RUN] Would update node pool $NODE_POOL min-nodes to 0"
        return
    fi

    # Update autoscaling min to 0
    print_status "Setting node pool autoscaling min to 0..."
    gcloud container clusters update "$CLUSTER_NAME" \
        --node-pool "$NODE_POOL" \
        --enable-autoscaling \
        --min-nodes 0 \
        --max-nodes 5 \
        --zone "$ZONE" \
        --project "$PROJECT_ID" \
        --quiet

    # Cluster autoscaler will drain nodes since there are no pods
    print_status "Waiting for nodes to drain (this may take 1-2 minutes)..."
    for i in $(seq 1 24); do
        local node_count
        node_count=$(kubectl get nodes --no-headers 2>/dev/null | wc -l | tr -d ' ')
        if [ "$node_count" -eq 0 ]; then
            print_success "All nodes drained"
            return
        fi
        print_status "  $node_count node(s) remaining..."
        sleep 10
    done

    # If nodes haven't fully drained, that's OK — they will eventually
    local remaining
    remaining=$(kubectl get nodes --no-headers 2>/dev/null | wc -l | tr -d ' ')
    if [ "$remaining" -gt 0 ]; then
        print_warning "$remaining node(s) still draining. They will scale down shortly."
    fi
}

# Show cost summary
show_summary() {
    print_step "SIT Environment Paused"

    echo ""
    echo "What's preserved (no cost or minimal cost):"
    echo "  - GKE cluster control plane (free for zonal clusters)"
    echo "  - Persistent Volume Claims (PVC data retained)"
    echo "    - postgres-data: ~\$0.04/GB/month"
    echo "    - qdrant-data:   ~\$0.04/GB/month"
    echo "    - redis-data:    ~\$0.04/GB/month"
    echo "  - Pub/Sub topics and subscriptions (free when idle)"
    echo "  - GCS buckets (pay only for stored data)"
    echo "  - Terraform state"
    echo ""
    echo "What's stopped (cost savings):"
    echo "  - All compute nodes (spot VMs) — saves ~\$3-5/day"
    echo "  - All pod workloads (0 replicas)"
    echo ""
    echo "Estimated idle cost: < \$1/month (PVC storage only)"
    echo ""
    echo "To resume:"
    echo "  ./scripts/sit/sit-resume.sh"
    echo ""
}

# Main
main() {
    echo "======================================"
    echo "  SIT Environment Pause"
    if [ "$DRY_RUN" = true ]; then
        echo "  [DRY RUN MODE]"
    fi
    echo "======================================"

    check_prerequisites
    save_replica_counts
    scale_down_deployments
    scale_down_nodes
    show_summary
}

main
