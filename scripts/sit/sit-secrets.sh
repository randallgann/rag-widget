#!/bin/bash
# SIT Secrets Management Script
# Syncs secrets from GCP Secret Manager to Kubernetes secrets
#
# Usage:
#   ./sit-secrets.sh sync     - Create/update all secrets in SIT namespace
#   ./sit-secrets.sh list     - List required secrets and their status
#   ./sit-secrets.sh verify   - Verify all secrets are configured
#   ./sit-secrets.sh template - Generate a template for manual secret creation

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

# Configuration
# Use GCP_PROJECT_ID env var, then gcloud config, then default to rag-widget
PROJECT_ID="${GCP_PROJECT_ID:-$(gcloud config get-value project 2>/dev/null || echo "rag-widget")}"
NAMESPACE="rag-widget-sit"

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

# Required secrets mapping: GCP Secret Name -> K8s Secret Name -> Keys
# Format: "gcp-secret-name:k8s-secret-name:key1,key2,key3"
REQUIRED_SECRETS=(
    # Auth0 Configuration
    "sit-auth0-domain:auth0-secret:AUTH0_DOMAIN"
    "sit-auth0-client-id:auth0-secret:AUTH0_CLIENT_ID"
    "sit-auth0-client-secret:auth0-secret:AUTH0_CLIENT_SECRET"
    "sit-auth0-callback-url:auth0-secret:AUTH0_CALLBACK_URL"
    "sit-auth0-audience:auth0-secret:AUTH0_AUDIENCE"
    "sit-session-key:auth0-secret:SESSION_KEY"

    # PostgreSQL
    "sit-postgres-user:postgres-secret:POSTGRES_USER"
    "sit-postgres-password:postgres-secret:POSTGRES_PASSWORD"

    # Stripe
    "sit-stripe-secret-key:stripe-secret:STRIPE_SECRET_KEY"
    "sit-stripe-webhook-secret:stripe-secret:STRIPE_WEBHOOK_SECRET"
    "sit-stripe-publishable-key:stripe-secret:STRIPE_PUBLISHABLE_KEY"
    "sit-stripe-price-starter-monthly:stripe-secret:STRIPE_PRICE_STARTER_MONTHLY"
    "sit-stripe-price-pro-monthly:stripe-secret:STRIPE_PRICE_PRO_MONTHLY"
    "sit-stripe-price-business-monthly:stripe-secret:STRIPE_PRICE_BUSINESS_MONTHLY"

    # API Keys
    "sit-youtube-api-key:api-keys-secret:YOUTUBE_API_KEY"
    "sit-firecrawl-api-key:api-keys-secret:FIRECRAWL_API_KEY"

    # Transcription
    "sit-replicate-api-token:transcription-secrets:replicate-api-token"

    # GCP Service Account Key
    "sit-gcp-sa-key:gcp-secrets:gcp-sa-key.json"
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
        print_error "kubectl not configured. Run: ./sit-connect.sh first"
        exit 1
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

# Create or update Kubernetes secret
create_k8s_secret() {
    local secret_name="$1"
    local key="$2"
    local value="$3"

    # Check if secret exists
    if kubectl get secret "$secret_name" -n "$NAMESPACE" &>/dev/null; then
        # Patch existing secret
        kubectl patch secret "$secret_name" -n "$NAMESPACE" \
            --type='json' \
            -p="[{\"op\": \"replace\", \"path\": \"/data/$key\", \"value\": \"$(echo -n "$value" | base64 -w0)\"}]" 2>/dev/null || \
        kubectl patch secret "$secret_name" -n "$NAMESPACE" \
            --type='json' \
            -p="[{\"op\": \"add\", \"path\": \"/data/$key\", \"value\": \"$(echo -n "$value" | base64 -w0)\"}]"
    else
        # Create new secret
        kubectl create secret generic "$secret_name" -n "$NAMESPACE" \
            --from-literal="$key=$value"
    fi
}

# Sync all secrets from GCP to Kubernetes
sync_secrets() {
    print_status "Syncing secrets from GCP Secret Manager to Kubernetes..."

    local failed=0
    local succeeded=0

    # Group secrets by K8s secret name
    declare -A secret_data

    for secret_spec in "${REQUIRED_SECRETS[@]}"; do
        IFS=':' read -r gcp_name k8s_name key <<< "$secret_spec"

        if gcp_secret_exists "$gcp_name"; then
            value=$(get_gcp_secret "$gcp_name")
            if [ -n "$value" ]; then
                print_status "  Found: $gcp_name -> $k8s_name.$key"
                secret_data["$k8s_name:$key"]="$value"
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

    # Create K8s secrets
    declare -A created_secrets
    for key_combo in "${!secret_data[@]}"; do
        IFS=':' read -r k8s_name key <<< "$key_combo"
        value="${secret_data[$key_combo]}"

        if [ -z "${created_secrets[$k8s_name]}" ]; then
            # First key for this secret - create it
            kubectl create secret generic "$k8s_name" -n "$NAMESPACE" \
                --from-literal="$key=$value" \
                --dry-run=client -o yaml | kubectl apply -f -
            created_secrets[$k8s_name]=1
        else
            # Additional key - patch it
            kubectl patch secret "$k8s_name" -n "$NAMESPACE" \
                --type='json' \
                -p="[{\"op\": \"add\", \"path\": \"/data/$key\", \"value\": \"$(echo -n "$value" | base64 -w0)\"}]" 2>/dev/null || true
        fi
    done

    echo ""
    print_status "Sync complete: $succeeded succeeded, $failed failed/missing"

    if [ $failed -gt 0 ]; then
        print_warning "Some secrets are missing in GCP Secret Manager."
        print_warning "Run './sit-secrets.sh template' to see required secrets."
        return 1
    fi

    print_success "All secrets synced successfully"
}

# List all required secrets and their status
list_secrets() {
    print_status "Required secrets for SIT environment:"
    echo ""
    printf "%-35s %-25s %-15s %s\n" "GCP Secret" "K8s Secret" "Key" "Status"
    printf "%-35s %-25s %-15s %s\n" "----------" "----------" "---" "------"

    for secret_spec in "${REQUIRED_SECRETS[@]}"; do
        IFS=':' read -r gcp_name k8s_name key <<< "$secret_spec"

        if gcp_secret_exists "$gcp_name"; then
            status="${GREEN}EXISTS${NC}"
        else
            status="${RED}MISSING${NC}"
        fi

        printf "%-35s %-25s %-15s " "$gcp_name" "$k8s_name" "$key"
        echo -e "$status"
    done
}

# Verify all secrets are configured
verify_secrets() {
    print_status "Verifying SIT secrets..."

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

    # Get unique K8s secret names
    declare -A k8s_secrets
    for secret_spec in "${REQUIRED_SECRETS[@]}"; do
        IFS=':' read -r gcp_name k8s_name key <<< "$secret_spec"
        k8s_secrets[$k8s_name]=1
    done

    for k8s_name in "${!k8s_secrets[@]}"; do
        if kubectl get secret "$k8s_name" -n "$NAMESPACE" &>/dev/null; then
            print_success "  Found: $k8s_name"
        else
            print_error "  Missing: $k8s_name"
            missing_k8s=$((missing_k8s + 1))
        fi
    done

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
    print_status "Generating GCP Secret Manager template..."
    echo ""
    echo "# Create these secrets in GCP Secret Manager:"
    echo "# gcloud secrets create SECRET_NAME --replication-policy=automatic"
    echo "# echo -n 'value' | gcloud secrets versions add SECRET_NAME --data-file=-"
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
    print_status "Or create secrets from existing files:"
    echo ""
    echo "# Auth0 (copy from dev environment or Auth0 dashboard)"
    echo "gcloud secrets create sit-auth0-domain --replication-policy=automatic --project=$PROJECT_ID"
    echo "echo -n 'your-tenant.auth0.com' | gcloud secrets versions add sit-auth0-domain --data-file=- --project=$PROJECT_ID"
    echo ""
    echo "# GCP Service Account Key"
    echo "gcloud secrets create sit-gcp-sa-key --replication-policy=automatic --project=$PROJECT_ID"
    echo "gcloud secrets versions add sit-gcp-sa-key --data-file=/path/to/service-account-key.json --project=$PROJECT_ID"
}

# Create secrets from local dev environment
create_from_dev() {
    print_status "This would create GCP secrets from local dev environment"
    print_warning "Not yet implemented - please create secrets manually"
    print_status "Run './sit-secrets.sh template' to see required secrets"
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
        from-dev)
            check_prerequisites
            create_from_dev
            ;;
        *)
            echo "Usage: $0 {sync|list|verify|template|from-dev}"
            echo ""
            echo "Commands:"
            echo "  sync      - Sync secrets from GCP Secret Manager to Kubernetes"
            echo "  list      - List required secrets and their status"
            echo "  verify    - Verify all secrets are configured"
            echo "  template  - Generate commands to create missing secrets"
            echo "  from-dev  - Create GCP secrets from local dev environment"
            exit 1
            ;;
    esac
}

main "$@"
