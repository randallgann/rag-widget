#!/bin/bash
# SIT Environment Spin-Up Script
# Provisions GKE infrastructure with Terraform and deploys all Kubernetes resources
#
# Usage:
#   ./sit-up.sh              - Full environment spin-up
#   ./sit-up.sh --skip-tf    - Skip Terraform, deploy K8s only
#   ./sit-up.sh --dry-run    - Show what would be done without executing

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
TERRAFORM_DIR="$PROJECT_ROOT/terraform/sit"
K8S_OVERLAY_DIR="$PROJECT_ROOT/kubernetes/overlays/sit"

# Configuration
PROJECT_ID="${GCP_PROJECT_ID:-rag-widget}"
REGION="${GCP_REGION:-us-central1}"
ZONE="${GCP_ZONE:-us-central1-a}"
NAMESPACE="rag-widget-sit"
CLUSTER_NAME="rag-widget-sit"

# Flags
SKIP_TERRAFORM=false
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
            --skip-tf|--skip-terraform)
                SKIP_TERRAFORM=true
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
                echo "  --skip-tf, --skip-terraform  Skip Terraform provisioning"
                echo "  --dry-run                    Show plan without executing"
                echo "  -h, --help                   Show this help message"
                exit 0
                ;;
            *)
                print_error "Unknown option: $1"
                exit 1
                ;;
        esac
    done
}

# Check prerequisites
check_prerequisites() {
    print_step "Checking Prerequisites"

    local missing=()

    for cmd in gcloud terraform kubectl kustomize; do
        if ! command -v "$cmd" &> /dev/null; then
            missing+=("$cmd")
        else
            print_status "  ✓ $cmd found"
        fi
    done

    if [ ${#missing[@]} -gt 0 ]; then
        print_error "Missing required tools: ${missing[*]}"
        exit 1
    fi

    # Check GCP authentication
    if ! gcloud auth list --filter=status:ACTIVE --format="value(account)" | grep -q .; then
        print_error "Not authenticated to GCP. Run: gcloud auth login"
        exit 1
    fi
    print_status "  ✓ GCP authenticated"

    # Verify project access
    if ! gcloud projects describe "$PROJECT_ID" &> /dev/null; then
        print_error "Cannot access project: $PROJECT_ID"
        exit 1
    fi
    print_status "  ✓ Project $PROJECT_ID accessible"

    print_success "All prerequisites met"
}

# Bootstrap Terraform state bucket if needed
bootstrap_terraform_state() {
    print_step "Bootstrapping Terraform State"

    if gsutil ls -b gs://rag-widget-terraform-state &> /dev/null; then
        print_status "Terraform state bucket already exists"
    else
        print_status "Creating Terraform state bucket..."
        if [ "$DRY_RUN" = true ]; then
            print_status "[DRY RUN] Would create gs://rag-widget-terraform-state"
        else
            "$SCRIPT_DIR/bootstrap-terraform-state.sh"
        fi
    fi
}

# Provision infrastructure with Terraform
provision_infrastructure() {
    print_step "Provisioning GKE Infrastructure with Terraform"

    if [ "$SKIP_TERRAFORM" = true ]; then
        print_status "Skipping Terraform (--skip-tf flag)"
        return
    fi

    cd "$TERRAFORM_DIR"

    # Initialize Terraform
    print_status "Initializing Terraform..."
    if [ "$DRY_RUN" = true ]; then
        print_status "[DRY RUN] Would run: terraform init"
    else
        terraform init -input=false
    fi

    # Plan
    print_status "Planning infrastructure changes..."
    if [ "$DRY_RUN" = true ]; then
        print_status "[DRY RUN] Would run: terraform plan"
        terraform plan -input=false
    else
        terraform plan -out=tfplan -input=false
    fi

    # Apply
    print_status "Applying infrastructure (this may take 10-15 minutes)..."
    if [ "$DRY_RUN" = true ]; then
        print_status "[DRY RUN] Would run: terraform apply"
    else
        terraform apply -auto-approve tfplan
        rm -f tfplan
    fi

    print_success "Infrastructure provisioned"
}

# Configure kubectl for the cluster
configure_kubectl() {
    print_step "Configuring kubectl"

    print_status "Getting cluster credentials..."
    if [ "$DRY_RUN" = true ]; then
        print_status "[DRY RUN] Would run: gcloud container clusters get-credentials $CLUSTER_NAME --zone $ZONE --project $PROJECT_ID"
    else
        gcloud container clusters get-credentials "$CLUSTER_NAME" --zone "$ZONE" --project "$PROJECT_ID"
    fi

    # Verify connectivity
    if [ "$DRY_RUN" = false ]; then
        if kubectl cluster-info &> /dev/null; then
            print_success "kubectl configured and connected"
        else
            print_error "Failed to connect to cluster"
            exit 1
        fi
    fi
}

# Install NGINX Ingress Controller
install_ingress_controller() {
    print_step "Installing NGINX Ingress Controller"

    if [ "$DRY_RUN" = true ]; then
        print_status "[DRY RUN] Would install nginx-ingress"
        return
    fi

    # Check if already installed
    if kubectl get namespace ingress-nginx &> /dev/null; then
        print_status "NGINX Ingress already installed"
        return
    fi

    print_status "Installing NGINX Ingress Controller..."
    kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/controller-v1.9.4/deploy/static/provider/cloud/deploy.yaml

    print_status "Waiting for ingress controller to be ready..."
    kubectl wait --namespace ingress-nginx \
        --for=condition=ready pod \
        --selector=app.kubernetes.io/component=controller \
        --timeout=300s

    print_success "NGINX Ingress Controller installed"
}

# Install cert-manager for TLS certificates
install_cert_manager() {
    print_step "Installing cert-manager"

    if [ "$DRY_RUN" = true ]; then
        print_status "[DRY RUN] Would install cert-manager"
        return
    fi

    # Check if already installed
    if kubectl get namespace cert-manager &> /dev/null; then
        print_status "cert-manager already installed"
        return
    fi

    print_status "Installing cert-manager..."
    kubectl apply -f https://github.com/cert-manager/cert-manager/releases/download/v1.13.3/cert-manager.yaml

    print_status "Waiting for cert-manager to be ready..."
    kubectl wait --namespace cert-manager \
        --for=condition=ready pod \
        --selector=app.kubernetes.io/instance=cert-manager \
        --timeout=300s

    print_success "cert-manager installed"
}

# Create namespace
create_namespace() {
    print_step "Creating Namespace"

    if [ "$DRY_RUN" = true ]; then
        print_status "[DRY RUN] Would create namespace $NAMESPACE"
        return
    fi

    kubectl create namespace "$NAMESPACE" --dry-run=client -o yaml | kubectl apply -f -
    print_success "Namespace $NAMESPACE ready"
}

# Sync secrets
sync_secrets() {
    print_step "Syncing Secrets"

    if [ "$DRY_RUN" = true ]; then
        print_status "[DRY RUN] Would sync secrets from GCP Secret Manager"
        "$SCRIPT_DIR/sit-secrets.sh" list
        return
    fi

    print_status "Syncing secrets from GCP Secret Manager..."
    if "$SCRIPT_DIR/sit-secrets.sh" sync; then
        print_success "Secrets synced"
    else
        print_warning "Some secrets may be missing. Check ./sit-secrets.sh list"
        print_warning "You may need to create secrets manually before services start"
    fi
}

# Deploy Kubernetes resources
deploy_kubernetes() {
    print_step "Deploying Kubernetes Resources"

    cd "$PROJECT_ROOT"

    print_status "Building Kustomize manifests..."
    if [ "$DRY_RUN" = true ]; then
        print_status "[DRY RUN] Would apply kustomize overlay"
        kustomize build "$K8S_OVERLAY_DIR"
        return
    fi

    # Apply with kustomize
    print_status "Applying Kustomize overlay..."
    kustomize build "$K8S_OVERLAY_DIR" | kubectl apply -f -

    # Wait for deployments
    print_status "Waiting for deployments to be ready (timeout: 10 minutes)..."
    kubectl wait --for=condition=available --timeout=600s deployment --all -n "$NAMESPACE" || {
        print_warning "Some deployments may not be ready yet"
        print_status "Check with: kubectl get pods -n $NAMESPACE"
    }

    print_success "Kubernetes resources deployed"
}

# Push Docker images to Artifact Registry
push_images() {
    print_step "Pushing Docker Images to Artifact Registry"

    local registry="$REGION-docker.pkg.dev/$PROJECT_ID/sit-images"

    print_status "Configuring Docker for Artifact Registry..."
    if [ "$DRY_RUN" = true ]; then
        print_status "[DRY RUN] Would configure docker and push images"
        return
    fi

    gcloud auth configure-docker "$REGION-docker.pkg.dev" --quiet

    # List of images to push
    local images=(
        "rag-widget-api-service:latest"
        "rag-widget-frontend:latest"
        "chat-copilot-webapi:latest"
        "youtube-video-transcriptor:optimized"
    )

    for image in "${images[@]}"; do
        local name="${image%%:*}"
        local tag="${image##*:}"
        local target_name="${name#rag-widget-}"
        [ "$target_name" = "$name" ] || true  # Handle names without prefix

        if docker image inspect "$image" &> /dev/null; then
            print_status "  Pushing $image..."
            docker tag "$image" "$registry/$target_name:$tag"
            docker push "$registry/$target_name:$tag"
        else
            print_warning "  Image $image not found locally - skipping"
        fi
    done

    print_success "Images pushed to Artifact Registry"
}

# Verify deployment
verify_deployment() {
    print_step "Verifying Deployment"

    if [ "$DRY_RUN" = true ]; then
        print_status "[DRY RUN] Would verify deployment"
        return
    fi

    echo ""
    print_status "Pods:"
    kubectl get pods -n "$NAMESPACE"

    echo ""
    print_status "Services:"
    kubectl get services -n "$NAMESPACE"

    echo ""
    print_status "Ingress:"
    kubectl get ingress -n "$NAMESPACE"

    # Get external IP
    local external_ip
    external_ip=$(kubectl get svc -n ingress-nginx ingress-nginx-controller -o jsonpath='{.status.loadBalancer.ingress[0].ip}' 2>/dev/null || echo "pending")

    echo ""
    print_success "Deployment verified"
    echo ""
    print_status "External IP: $external_ip"

    if [ "$external_ip" != "pending" ]; then
        echo ""
        print_status "DNS Configuration Required:"
        echo "  Add A record: sit.llmexpert.io -> $external_ip"
        echo ""
        print_status "Or use nip.io for testing:"
        echo "  https://$external_ip.nip.io"
    fi
}

# Print summary
print_summary() {
    print_step "SIT Environment Ready!"

    echo ""
    echo "Quick Commands:"
    echo "  kubectl get pods -n $NAMESPACE"
    echo "  kubectl logs -f deployment/api-service -n $NAMESPACE"
    echo "  ./scripts/sit/sit-status.sh"
    echo "  ./scripts/sit/sit-down.sh"
    echo ""
    echo "Access:"
    echo "  Dashboard: https://sit.llmexpert.io/dashboard"
    echo "  API: https://sit.llmexpert.io/api"
    echo ""
    echo "Note: Update Auth0 callback URLs to include:"
    echo "  https://sit.llmexpert.io/api/auth/callback"
    echo ""
}

# Main execution
main() {
    parse_args "$@"

    echo "======================================"
    echo "  SIT Environment Spin-Up"
    if [ "$DRY_RUN" = true ]; then
        echo "  [DRY RUN MODE]"
    fi
    echo "======================================"
    echo ""

    START_TIME=$(date +%s)

    check_prerequisites
    bootstrap_terraform_state
    provision_infrastructure
    configure_kubectl
    install_ingress_controller
    install_cert_manager
    create_namespace
    push_images
    sync_secrets
    deploy_kubernetes
    verify_deployment
    print_summary

    END_TIME=$(date +%s)
    DURATION=$((END_TIME - START_TIME))

    echo ""
    print_success "Total spin-up time: $((DURATION / 60)) minutes $((DURATION % 60)) seconds"
}

main "$@"
