#!/bin/bash
# SIT Environment kubectl Configuration
# Configures kubectl to connect to the SIT GKE cluster
#
# Usage:
#   ./sit-connect.sh          - Configure kubectl for SIT cluster
#   source ./sit-connect.sh   - Also sets KUBECONFIG in current shell

set -e

# Configuration
PROJECT_ID="${GCP_PROJECT_ID:-rag-widget}"
ZONE="${GCP_ZONE:-us-central1-a}"
CLUSTER_NAME="rag-widget-sit"
NAMESPACE="rag-widget-sit"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

print_status() { echo -e "${BLUE}[INFO]${NC} $1"; }
print_success() { echo -e "${GREEN}[SUCCESS]${NC} $1"; }
print_error() { echo -e "${RED}[ERROR]${NC} $1"; }

# Check if cluster exists
check_cluster() {
    print_status "Checking cluster availability..."

    if ! gcloud container clusters describe "$CLUSTER_NAME" --zone "$ZONE" --project "$PROJECT_ID" &> /dev/null; then
        print_error "Cluster $CLUSTER_NAME not found in zone $ZONE"
        print_status "Run ./sit-up.sh to create the SIT environment"
        exit 1
    fi

    print_success "Cluster found"
}

# Get credentials
get_credentials() {
    print_status "Getting cluster credentials..."

    gcloud container clusters get-credentials "$CLUSTER_NAME" \
        --zone "$ZONE" \
        --project "$PROJECT_ID"

    print_success "kubectl configured for $CLUSTER_NAME"
}

# Set default namespace
set_namespace() {
    print_status "Setting default namespace to $NAMESPACE..."

    kubectl config set-context --current --namespace="$NAMESPACE"

    print_success "Default namespace set to $NAMESPACE"
}

# Verify connection
verify_connection() {
    print_status "Verifying connection..."

    if kubectl cluster-info &> /dev/null; then
        echo ""
        kubectl cluster-info
        echo ""
        print_success "Connected to SIT cluster"

        # Show quick status
        echo ""
        print_status "Current namespace: $NAMESPACE"
        print_status "Pods:"
        kubectl get pods 2>/dev/null || echo "  (no pods found)"
    else
        print_error "Failed to connect to cluster"
        exit 1
    fi
}

# Print helpful commands
print_commands() {
    echo ""
    print_status "Useful commands:"
    echo "  kubectl get pods                    # List all pods"
    echo "  kubectl get services                # List all services"
    echo "  kubectl logs -f deploy/api-service  # Stream API service logs"
    echo "  kubectl exec -it deploy/postgres -- psql -U postgres  # Connect to DB"
    echo "  ./scripts/sit/sit-status.sh         # Full status report"
    echo "  ./scripts/sit/sit-logs.sh           # Stream logs from all services"
}

# Main
main() {
    echo "======================================"
    echo "  SIT kubectl Configuration"
    echo "======================================"
    echo ""

    check_cluster
    get_credentials
    set_namespace
    verify_connection
    print_commands
}

main "$@"
