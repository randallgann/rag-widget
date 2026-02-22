#!/bin/bash
# SIT Environment Resume Script
# Restores the SIT environment from a paused state
# Scales node pool back up and restores deployment replicas
#
# Usage:
#   ./sit-resume.sh           - Resume the SIT environment
#   ./sit-resume.sh --dry-run - Show what would be done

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
            echo "Resumes the SIT environment from a paused state."
            echo "Scales the node pool back up and restores deployment replicas."
            exit 0
            ;;
        *)
            print_error "Unknown option: $1"
            exit 1
            ;;
    esac
done

# Default replica counts (used if state file is missing)
declare -A DEFAULT_REPLICAS=(
    ["api-service"]=1
    ["frontend"]=1
    ["postgres"]=1
    ["qdrant"]=1
    ["chat-copilot-webapi"]=1
    ["youtube-video-transcriptor"]=1
    ["redis"]=1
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

    # Verify cluster exists
    if ! gcloud container clusters describe "$CLUSTER_NAME" --zone "$ZONE" --project "$PROJECT_ID" &> /dev/null; then
        print_error "Cluster $CLUSTER_NAME not found. Has it been destroyed?"
        print_status "  Use ./sit-up.sh to do a full spin-up instead."
        exit 1
    fi

    # Re-fetch credentials in case kubeconfig expired
    print_status "Refreshing kubectl credentials..."
    gcloud container clusters get-credentials "$CLUSTER_NAME" --zone "$ZONE" --project "$PROJECT_ID" 2>/dev/null

    print_success "Prerequisites met"
}

# Scale node pool back up
scale_up_nodes() {
    print_step "Scaling Node Pool Back Up"

    if [ "$DRY_RUN" = true ]; then
        print_status "[DRY RUN] Would update node pool $NODE_POOL min-nodes to 1"
        return
    fi

    # Restore autoscaling min to 1
    print_status "Setting node pool autoscaling min to 1..."
    gcloud container clusters update "$CLUSTER_NAME" \
        --node-pool "$NODE_POOL" \
        --enable-autoscaling \
        --min-nodes 1 \
        --max-nodes 5 \
        --zone "$ZONE" \
        --project "$PROJECT_ID" \
        --quiet

    # Wait for at least 1 node to be ready
    print_status "Waiting for node to be ready (this may take 1-3 minutes)..."
    for i in $(seq 1 36); do
        local ready_nodes
        ready_nodes=$(kubectl get nodes --no-headers 2>/dev/null | grep -c " Ready" || echo "0")
        if [ "$ready_nodes" -gt 0 ]; then
            print_success "$ready_nodes node(s) ready"
            return
        fi
        sleep 10
    done

    print_warning "Nodes may still be provisioning. Continuing with deployment scaling..."
}

# Load saved replica counts
load_replica_counts() {
    local state_file="$SCRIPT_DIR/.sit-pause-state"

    declare -gA REPLICAS

    if [ -f "$state_file" ]; then
        print_status "Loading saved state from $state_file"
        while IFS='=' read -r deploy count; do
            # Skip comments and empty lines
            [[ "$deploy" =~ ^#.*$ || -z "$deploy" ]] && continue
            REPLICAS["$deploy"]="$count"
        done < "$state_file"
    else
        print_warning "No pause state file found. Using defaults (1 replica each)."
        for deploy in "${!DEFAULT_REPLICAS[@]}"; do
            REPLICAS["$deploy"]="${DEFAULT_REPLICAS[$deploy]}"
        done
    fi
}

# Scale deployments back up
scale_up_deployments() {
    print_step "Restoring Deployment Replicas"

    load_replica_counts

    for deploy in "${!REPLICAS[@]}"; do
        local target="${REPLICAS[$deploy]}"
        if kubectl get deployment "$deploy" -n "$NAMESPACE" &> /dev/null; then
            if [ "$DRY_RUN" = true ]; then
                print_status "[DRY RUN] Would scale $deploy to $target replica(s)"
            else
                kubectl scale deployment "$deploy" -n "$NAMESPACE" --replicas="$target"
                print_status "  Scaled $deploy to $target replica(s)"
            fi
        else
            print_warning "  Deployment $deploy not found — skipping"
        fi
    done
}

# Wait for pods to be ready
wait_for_pods() {
    print_step "Waiting for Pods to Start"

    if [ "$DRY_RUN" = true ]; then
        print_status "[DRY RUN] Would wait for pods"
        return
    fi

    print_status "Waiting for deployments to be ready (timeout: 10 minutes)..."
    kubectl wait --for=condition=available --timeout=600s deployment --all -n "$NAMESPACE" || {
        print_warning "Some deployments may not be ready yet"
    }

    echo ""
    print_status "Pod status:"
    kubectl get pods -n "$NAMESPACE"
}

# Show summary
show_summary() {
    print_step "SIT Environment Resumed"

    local external_ip
    external_ip=$(kubectl get svc -n ingress-nginx ingress-nginx-controller -o jsonpath='{.status.loadBalancer.ingress[0].ip}' 2>/dev/null || echo "pending")

    echo ""
    echo "Access:"
    echo "  Dashboard: https://sit.llmexpert.io/dashboard"
    echo "  API:       https://sit.llmexpert.io/api"
    if [ "$external_ip" != "pending" ] && [ -n "$external_ip" ]; then
        echo "  External IP: $external_ip"
    fi
    echo ""
    echo "Quick commands:"
    echo "  kubectl get pods -n $NAMESPACE"
    echo "  kubectl logs -f deployment/api-service -n $NAMESPACE"
    echo "  ./scripts/sit/sit-status.sh"
    echo ""
    echo "To pause again:"
    echo "  ./scripts/sit/sit-pause.sh"
    echo ""

    # Clean up state file
    if [ "$DRY_RUN" = false ]; then
        rm -f "$SCRIPT_DIR/.sit-pause-state"
    fi
}

# Main
main() {
    echo "======================================"
    echo "  SIT Environment Resume"
    if [ "$DRY_RUN" = true ]; then
        echo "  [DRY RUN MODE]"
    fi
    echo "======================================"

    START_TIME=$(date +%s)

    check_prerequisites
    scale_up_nodes
    scale_up_deployments
    wait_for_pods
    show_summary

    END_TIME=$(date +%s)
    DURATION=$((END_TIME - START_TIME))

    print_success "Total resume time: $((DURATION / 60)) minutes $((DURATION % 60)) seconds"
}

main
