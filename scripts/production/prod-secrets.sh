#!/bin/bash
# Production Secrets Management Script
# Syncs secrets from GCP Secret Manager to Kubernetes secrets in the production namespace
#
# Usage:
#   ./prod-secrets.sh sync     - Create/update all secrets in production namespace
#   ./prod-secrets.sh list     - List required secrets and their status
#   ./prod-secrets.sh verify   - Verify all secrets are configured
#   ./prod-secrets.sh template - Generate a template for manual secret creation

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

# Configuration
PROJECT_ID="${GCP_PROJECT_ID:-$(gcloud config get-value project 2>/dev/null || echo "rag-widget")}"
NAMESPACE="rag-widget"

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

# Required secrets mapping: GCP Secret Name -> K8s Secret Name -> Key
# Format: "gcp-secret-name:k8s-secret-name:key"
# Production uses "prod-" prefix in GCP Secret Manager
REQUIRED_SECRETS=(
    # Auth0 Configuration
    "prod-auth0-domain:auth0-secret:AUTH0_DOMAIN"
    "prod-auth0-client-id:auth0-secret:AUTH0_CLIENT_ID"
    "prod-auth0-client-secret:auth0-secret:AUTH0_CLIENT_SECRET"
    "prod-auth0-callback-url:auth0-secret:AUTH0_CALLBACK_URL"
    "prod-auth0-audience:auth0-secret:AUTH0_AUDIENCE"
    "prod-session-key:auth0-secret:SESSION_KEY"
    "prod-api-key-encryption-secret:auth0-secret:API_KEY_ENCRYPTION_SECRET"

    # PostgreSQL
    "prod-postgres-user:postgres-secret:POSTGRES_USER"
    "prod-postgres-password:postgres-secret:POSTGRES_PASSWORD"

    # Stripe
    "prod-stripe-secret-key:stripe-secret:STRIPE_SECRET_KEY"
    "prod-stripe-webhook-secret:stripe-secret:STRIPE_WEBHOOK_SECRET"
    "prod-stripe-publishable-key:stripe-secret:STRIPE_PUBLISHABLE_KEY"
    "prod-stripe-price-starter-monthly:stripe-secret:STRIPE_PRICE_STARTER_MONTHLY"
    "prod-stripe-price-pro-monthly:stripe-secret:STRIPE_PRICE_PRO_MONTHLY"
    "prod-stripe-price-business-monthly:stripe-secret:STRIPE_PRICE_BUSINESS_MONTHLY"

    # API Keys
    "prod-youtube-api-key:api-keys-secret:YOUTUBE_API_KEY"
    "prod-firecrawl-api-key:api-keys-secret:FIRECRAWL_API_KEY"

    # Transcription
    "prod-replicate-api-token:transcription-secrets:replicate-api-token"

    # GCP Service Account Key (mounted as file in pods)
    "prod-gcp-sa-key:gcp-secrets:gcp-sa-key.json"
)

# Check prerequisites
check_prerequisites() {
    print_status "Checking prerequisites..."

    if ! command -v gcloud &> /dev/null; then
        print_error "gcloud CLI is not installed"
        exit 1
    fi

    if ! command -v kubectl &> /dev/null; then
        print_error "kubectl is not installed"
        exit 1
    fi

    # Check GCP authentication
    if ! gcloud auth list --filter=status:ACTIVE --format="value(account)" | grep -q .; then
        print_error "Not authenticated to GCP. Run: gcloud auth login"
        exit 1
    fi

    # Check kubectl context
    if ! kubectl cluster-info &> /dev/null; then
        print_error "kubectl not configured. Configure with:"
        print_status "  export KUBECONFIG=~/.kube/vke-prod-config"
        exit 1
    fi

    # Verify namespace exists
    if ! kubectl get namespace "$NAMESPACE" &> /dev/null; then
        print_warning "Namespace $NAMESPACE does not exist. Creating..."
        kubectl create namespace "$NAMESPACE"
    fi

    print_success "Prerequisites met"
}

# Get secret from GCP Secret Manager
get_gcp_secret() {
    local secret_name="$1"
    gcloud secrets versions access latest --secret="$secret_name" --project="$PROJECT_ID" 2>/dev/null
}

# Check if GCP secret exists
gcp_secret_exists() {
    local secret_name="$1"
    gcloud secrets describe "$secret_name" --project="$PROJECT_ID" &>/dev/null
}

# Sync all secrets from GCP to Kubernetes
sync_secrets() {
    print_status "Syncing secrets from GCP Secret Manager to Kubernetes..."

    local failed=0
    local succeeded=0

    # Store fetched values in temp dir (one file per gcp secret, safe for multi-line)
    local tmpdir
    tmpdir=$(mktemp -d)
    trap "rm -rf $tmpdir" RETURN

    # Phase 1: Fetch all GCP secrets
    for secret_spec in "${REQUIRED_SECRETS[@]}"; do
        IFS=':' read -r gcp_name k8s_name key <<< "$secret_spec"

        if gcp_secret_exists "$gcp_name"; then
            value=$(get_gcp_secret "$gcp_name")
            if [ -n "$value" ]; then
                print_status "  Found: $gcp_name -> $k8s_name.$key"
                # Store value in its own file (safe for multi-line values)
                mkdir -p "$tmpdir/$k8s_name"
                printf '%s' "$value" > "$tmpdir/$k8s_name/$key"
                succeeded=$((succeeded + 1))
            else
                print_warning "  Empty: $gcp_name"
                failed=$((failed + 1))
            fi
        else
            print_warning "  Missing: $gcp_name (will need manual creation)"
            failed=$((failed + 1))
        fi
    done

    # Phase 2: Create K8s secrets from collected files
    for secret_dir in "$tmpdir"/*/; do
        [ -d "$secret_dir" ] || continue
        local k8s_name
        k8s_name=$(basename "$secret_dir")

        # Build --from-file arguments (key name = filename, value = file content)
        local from_file_args=()
        for keyfile in "$secret_dir"*; do
            [ -f "$keyfile" ] || continue
            local key_name
            key_name=$(basename "$keyfile")
            from_file_args+=("--from-file=$key_name=$keyfile")
        done

        kubectl create secret generic "$k8s_name" -n "$NAMESPACE" \
            "${from_file_args[@]}" \
            --dry-run=client -o yaml | kubectl apply -f -
    done

    echo ""
    print_status "Sync complete: $succeeded succeeded, $failed failed/missing"

    if [ $failed -gt 0 ]; then
        print_warning "Some secrets are missing in GCP Secret Manager."
        print_warning "Run './prod-secrets.sh template' to see required secrets."
        return 1
    fi

    print_success "All secrets synced successfully"
}

# List all required secrets and their status
list_secrets() {
    print_status "Required secrets for Production environment:"
    echo ""
    printf "%-40s %-25s %-30s %s\n" "GCP Secret" "K8s Secret" "Key" "Status"
    printf "%-40s %-25s %-30s %s\n" "----------" "----------" "---" "------"

    for secret_spec in "${REQUIRED_SECRETS[@]}"; do
        IFS=':' read -r gcp_name k8s_name key <<< "$secret_spec"

        if gcp_secret_exists "$gcp_name"; then
            status="${GREEN}EXISTS${NC}"
        else
            status="${RED}MISSING${NC}"
        fi

        printf "%-40s %-25s %-30s " "$gcp_name" "$k8s_name" "$key"
        echo -e "$status"
    done
}

# Verify all secrets are configured
verify_secrets() {
    print_status "Verifying Production secrets..."

    local missing_gcp=0
    local missing_k8s=0

    # Check GCP secrets
    echo ""
    print_status "Checking GCP Secret Manager..."
    for secret_spec in "${REQUIRED_SECRETS[@]}"; do
        IFS=':' read -r gcp_name k8s_name key <<< "$secret_spec"

        if ! gcp_secret_exists "$gcp_name"; then
            print_error "  Missing GCP secret: $gcp_name"
            missing_gcp=$((missing_gcp + 1))
        fi
    done

    if [ $missing_gcp -eq 0 ]; then
        print_success "All GCP secrets configured"
    fi

    # Check K8s secrets
    echo ""
    print_status "Checking Kubernetes secrets in namespace $NAMESPACE..."

    # Get unique K8s secret names (using sorted unique list)
    local unique_k8s_names
    unique_k8s_names=$(for secret_spec in "${REQUIRED_SECRETS[@]}"; do
        IFS=':' read -r gcp_name k8s_name key <<< "$secret_spec"
        echo "$k8s_name"
    done | sort -u)

    while IFS= read -r k8s_name; do
        if kubectl get secret "$k8s_name" -n "$NAMESPACE" &>/dev/null; then
            print_success "  Found: $k8s_name"
        else
            print_error "  Missing: $k8s_name"
            missing_k8s=$((missing_k8s + 1))
        fi
    done <<< "$unique_k8s_names"

    echo ""
    if [ $missing_gcp -eq 0 ] && [ $missing_k8s -eq 0 ]; then
        print_success "All secrets verified!"
        return 0
    else
        print_error "Verification failed: $missing_gcp GCP secrets missing, $missing_k8s K8s secrets missing"
        return 1
    fi
}

# Generate template for manual secret creation
generate_template() {
    print_status "Generating GCP Secret Manager template for Production..."
    echo ""
    echo "# Create these secrets in GCP Secret Manager:"
    echo "# gcloud secrets create SECRET_NAME --replication-policy=automatic --project=$PROJECT_ID"
    echo "# echo -n 'value' | gcloud secrets versions add SECRET_NAME --data-file=- --project=$PROJECT_ID"
    echo ""

    for secret_spec in "${REQUIRED_SECRETS[@]}"; do
        IFS=':' read -r gcp_name k8s_name key <<< "$secret_spec"

        if gcp_secret_exists "$gcp_name"; then
            echo "# $gcp_name - EXISTS"
        else
            echo "gcloud secrets create $gcp_name --replication-policy=automatic --project=$PROJECT_ID"
            echo "echo -n 'YOUR_VALUE_HERE' | gcloud secrets versions add $gcp_name --data-file=- --project=$PROJECT_ID"
            echo ""
        fi
    done

    echo ""
    print_status "Production-specific notes:"
    echo ""
    echo "# Auth0 — use PRODUCTION Auth0 tenant (not SIT)"
    echo "#   Callback URL: https://llmexpert.io/api/auth/callback"
    echo "#   Allowed logout URLs: https://llmexpert.io"
    echo "#   Allowed web origins: https://llmexpert.io"
    echo ""
    echo "# Stripe — use LIVE keys (not test keys)"
    echo "#   Webhook endpoint: https://llmexpert.io/api/stripe/webhook"
    echo ""
    echo "# GCP Service Account Key"
    echo "gcloud secrets create prod-gcp-sa-key --replication-policy=automatic --project=$PROJECT_ID"
    echo "gcloud secrets versions add prod-gcp-sa-key --data-file=/path/to/service-account-key.json --project=$PROJECT_ID"
}

# Main
main() {
    local command="${1:-sync}"

    case "$command" in
        sync)
            check_prerequisites
            sync_secrets
            ;;
        list)
            check_prerequisites
            list_secrets
            ;;
        verify)
            check_prerequisites
            verify_secrets
            ;;
        template)
            generate_template
            ;;
        *)
            echo "Usage: $0 {sync|list|verify|template}"
            echo ""
            echo "Commands:"
            echo "  sync      - Sync secrets from GCP Secret Manager to Kubernetes"
            echo "  list      - List required secrets and their status"
            echo "  verify    - Verify all secrets are configured"
            echo "  template  - Generate commands to create missing secrets"
            exit 1
            ;;
    esac
}

main "$@"
