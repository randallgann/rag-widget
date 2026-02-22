#!/bin/bash
# Production Environment Spin-Up Script (Vultr VKE)
# Provisions Vultr VKE cluster + GCP services with Terraform, deploys all Kubernetes resources
#
# Usage:
#   ./prod-up.sh                    - Full environment spin-up
#   ./prod-up.sh --skip-tf          - Skip Terraform, deploy K8s only
#   ./prod-up.sh --skip-images      - Skip Docker image build/push
#   ./prod-up.sh --dry-run          - Show what would be done without executing

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
TERRAFORM_DIR="$PROJECT_ROOT/terraform/production"
K8S_OVERLAY_DIR="$PROJECT_ROOT/kubernetes/overlays/production"

# Configuration
GCP_PROJECT_ID="${GCP_PROJECT_ID:-rag-widget}"
NAMESPACE="rag-widget"
KUBECONFIG_PATH="${KUBECONFIG_PATH:-$HOME/.kube/vke-prod-config}"
DOMAIN="llmexpert.io"

# Flags
SKIP_TERRAFORM=false
SKIP_IMAGES=false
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
            --skip-images)
                SKIP_IMAGES=true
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
                echo "  --skip-images                Skip Docker image build/push"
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

    for cmd in terraform kubectl kustomize docker; do
        if ! command -v "$cmd" &> /dev/null; then
            missing+=("$cmd")
        else
            print_status "  Found: $cmd"
        fi
    done

    # Check for vultr-cli (optional but recommended)
    if command -v vultr-cli &> /dev/null; then
        print_status "  Found: vultr-cli"
    else
        print_warning "  vultr-cli not found (optional — install with: brew install vultr)"
    fi

    # Check for gcloud (needed for GCP Secret Manager)
    if command -v gcloud &> /dev/null; then
        print_status "  Found: gcloud"
    else
        missing+=("gcloud")
    fi

    if [ ${#missing[@]} -gt 0 ]; then
        print_error "Missing required tools: ${missing[*]}"
        exit 1
    fi

    # Check VULTR_API_KEY
    if [ -z "$VULTR_API_KEY" ]; then
        print_error "VULTR_API_KEY environment variable is not set"
        print_status "  Export it: export VULTR_API_KEY=your-api-key"
        print_status "  Or pass via Terraform: terraform apply -var=\"vultr_api_key=your-key\""
        exit 1
    fi
    print_status "  VULTR_API_KEY is set"

    # Check GCP authentication
    if ! gcloud auth list --filter=status:ACTIVE --format="value(account)" | grep -q .; then
        print_error "Not authenticated to GCP. Run: gcloud auth login"
        exit 1
    fi
    print_status "  GCP authenticated"

    print_success "All prerequisites met"
}

# Provision infrastructure with Terraform
provision_infrastructure() {
    print_step "Provisioning Vultr VKE + GCP Services with Terraform"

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
        terraform plan -input=false -var="vultr_api_key=$VULTR_API_KEY"
        return
    else
        terraform plan -out=tfplan -input=false -var="vultr_api_key=$VULTR_API_KEY"
    fi

    # Apply
    print_status "Applying infrastructure (this may take 5-10 minutes)..."
    terraform apply -auto-approve tfplan
    rm -f tfplan

    print_success "Infrastructure provisioned"
}

# Configure kubectl from Terraform output
configure_kubectl() {
    print_step "Configuring kubectl for VKE"

    if [ "$DRY_RUN" = true ]; then
        print_status "[DRY RUN] Would extract kubeconfig from Terraform output"
        return
    fi

    cd "$TERRAFORM_DIR"

    print_status "Extracting kubeconfig from Terraform output..."
    terraform output -raw kubeconfig | base64 -d > "$KUBECONFIG_PATH"
    chmod 600 "$KUBECONFIG_PATH"
    export KUBECONFIG="$KUBECONFIG_PATH"

    # Verify connectivity
    if kubectl cluster-info &> /dev/null; then
        print_success "kubectl configured and connected to VKE cluster"
        print_status "  KUBECONFIG=$KUBECONFIG_PATH"
    else
        print_error "Failed to connect to VKE cluster"
        print_status "  Check: cat $KUBECONFIG_PATH"
        exit 1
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

    # Show the LoadBalancer IP
    print_status "Waiting for LoadBalancer external IP..."
    for i in $(seq 1 30); do
        EXTERNAL_IP=$(kubectl get svc -n ingress-nginx ingress-nginx-controller -o jsonpath='{.status.loadBalancer.ingress[0].ip}' 2>/dev/null || true)
        if [ -n "$EXTERNAL_IP" ] && [ "$EXTERNAL_IP" != "null" ]; then
            print_success "External IP: $EXTERNAL_IP"
            print_status "  Set DNS: $DOMAIN -> $EXTERNAL_IP"
            break
        fi
        sleep 10
    done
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
        "$SCRIPT_DIR/prod-secrets.sh" list
        return
    fi

    print_status "Syncing secrets from GCP Secret Manager..."
    if "$SCRIPT_DIR/prod-secrets.sh" sync; then
        print_success "Secrets synced"
    else
        print_warning "Some secrets may be missing. Check ./prod-secrets.sh list"
        print_warning "You may need to create secrets manually before services start"
    fi
}

# Build and push Docker images to Vultr Container Registry
push_images() {
    print_step "Building and Pushing Docker Images to Vultr Registry"

    if [ "$SKIP_IMAGES" = true ]; then
        print_status "Skipping images (--skip-images flag)"
        return
    fi

    if [ "$DRY_RUN" = true ]; then
        print_status "[DRY RUN] Would build and push images to Vultr registry"
        return
    fi

    cd "$TERRAFORM_DIR"

    # Get registry credentials from Terraform
    local registry_name
    registry_name=$(terraform output -raw container_registry_name 2>/dev/null || echo "")
    if [ -z "$registry_name" ]; then
        print_error "Could not get registry name from Terraform output"
        print_status "  Run terraform apply first, or set REGISTRY_HOST manually"
        exit 1
    fi

    # Vultr registry URN format: <region>.vultrcr.com/<name>
    local registry_urn
    registry_urn=$(terraform output -raw container_registry_urn 2>/dev/null || echo "")
    local registry_host="${registry_urn:-ord.vultrcr.com/$registry_name}"
    print_status "Registry: $registry_host"

    # Docker login to Vultr registry
    print_status "Logging in to Vultr Container Registry..."
    local registry_creds
    registry_creds=$(terraform output -json container_registry_root_user 2>/dev/null || echo "{}")
    local reg_user
    local reg_pass
    reg_user=$(echo "$registry_creds" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('username',''))" 2>/dev/null || echo "")
    reg_pass=$(echo "$registry_creds" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('password',''))" 2>/dev/null || echo "")

    if [ -n "$reg_user" ] && [ -n "$reg_pass" ]; then
        echo "$reg_pass" | docker login "$registry_host" -u "$reg_user" --password-stdin
    else
        print_warning "Could not extract registry credentials from Terraform"
        print_status "  Login manually: docker login $registry_host"
    fi

    cd "$PROJECT_ROOT"

    # Build and push images
    local images=(
        "rag-widget-api-service:latest:api-service"
        "rag-widget-frontend:latest:frontend"
        "chat-copilot-webapi:latest:chat-copilot-webapi"
        "youtube-video-transcriptor:optimized:youtube-video-transcriptor"
    )

    for image_spec in "${images[@]}"; do
        IFS=':' read -r local_name local_tag remote_name <<< "$image_spec"

        if docker image inspect "$local_name:$local_tag" &> /dev/null; then
            print_status "  Tagging and pushing $local_name:$local_tag..."
            docker tag "$local_name:$local_tag" "$registry_host/$remote_name:$local_tag"
            docker push "$registry_host/$remote_name:$local_tag"
        else
            print_warning "  Image $local_name:$local_tag not found locally"
            print_status "  Build with: docker build --platform linux/amd64 -t $local_name:$local_tag ."
        fi
    done

    print_success "Images pushed to Vultr Container Registry"
}

# Deploy Kubernetes resources
deploy_kubernetes() {
    print_step "Deploying Kubernetes Resources"

    cd "$PROJECT_ROOT"

    print_status "Building Kustomize manifests..."
    if [ "$DRY_RUN" = true ]; then
        print_status "[DRY RUN] Would apply kustomize overlay"
        kustomize build --load-restrictor LoadRestrictionsNone "$K8S_OVERLAY_DIR"
        return
    fi

    # Apply with kustomize (--load-restrictor needed for relative path references to base manifests)
    print_status "Applying Kustomize overlay..."
    kustomize build --load-restrictor LoadRestrictionsNone "$K8S_OVERLAY_DIR" | kubectl apply -f -

    # Wait for deployments
    print_status "Waiting for deployments to be ready (timeout: 10 minutes)..."
    kubectl wait --for=condition=available --timeout=600s deployment --all -n "$NAMESPACE" || {
        print_warning "Some deployments may not be ready yet"
        print_status "Check with: kubectl get pods -n $NAMESPACE"
    }

    print_success "Kubernetes resources deployed"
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

    if [ "$external_ip" != "pending" ] && [ -n "$external_ip" ]; then
        echo ""
        print_status "DNS Configuration Required:"
        echo "  Add A record: $DOMAIN -> $external_ip"
        echo "  Add A record: www.$DOMAIN -> $external_ip"
    fi
}

# Print summary
print_summary() {
    print_step "Production Environment Ready!"

    echo ""
    echo "Quick Commands:"
    echo "  export KUBECONFIG=$KUBECONFIG_PATH"
    echo "  kubectl get pods -n $NAMESPACE"
    echo "  kubectl logs -f deployment/api-service -n $NAMESPACE"
    echo ""
    echo "Access (after DNS is configured):"
    echo "  Landing Page: https://$DOMAIN"
    echo "  Dashboard:    https://$DOMAIN/dashboard"
    echo "  API:          https://$DOMAIN/api"
    echo "  Health:       https://$DOMAIN/api/health/live"
    echo ""
    echo "Auth0 Callback URL:"
    echo "  https://$DOMAIN/api/auth/callback"
    echo ""
    echo "Management Scripts:"
    echo "  ./scripts/production/prod-secrets.sh list"
    echo "  ./scripts/production/prod-secrets.sh verify"
    echo ""
}

# Main execution
main() {
    parse_args "$@"

    echo "======================================"
    echo "  Production Environment Spin-Up"
    echo "  (Vultr VKE + GCP Services)"
    if [ "$DRY_RUN" = true ]; then
        echo "  [DRY RUN MODE]"
    fi
    echo "======================================"
    echo ""

    START_TIME=$(date +%s)

    check_prerequisites
    provision_infrastructure
    configure_kubectl
    install_ingress_controller
    install_cert_manager
    create_namespace
    sync_secrets
    push_images
    deploy_kubernetes
    verify_deployment
    print_summary

    END_TIME=$(date +%s)
    DURATION=$((END_TIME - START_TIME))

    echo ""
    print_success "Total spin-up time: $((DURATION / 60)) minutes $((DURATION % 60)) seconds"
}

main "$@"
