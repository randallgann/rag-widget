#!/bin/bash
# SIT Environment Log Viewer
# Stream logs from services in the SIT environment
#
# Usage:
#   ./sit-logs.sh                    - List available services
#   ./sit-logs.sh api-service        - Stream logs from api-service
#   ./sit-logs.sh all                - Stream logs from all services
#   ./sit-logs.sh --tail=100 api     - Show last 100 lines

set -e

# Configuration
NAMESPACE="rag-widget-sit"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
NC='\033[0m'

print_status() { echo -e "${BLUE}[INFO]${NC} $1"; }

# Service shortcuts
declare -A SERVICES=(
    ["api"]="api-service"
    ["frontend"]="frontend"
    ["postgres"]="postgres"
    ["qdrant"]="qdrant"
    ["chat"]="chat-copilot-webapi"
    ["copilot"]="chat-copilot-webapi"
    ["transcriptor"]="youtube-video-transcriptor"
    ["redis"]="redis"
)

# Parse arguments
SERVICE=""
TAIL_LINES=""
FOLLOW=true

while [[ $# -gt 0 ]]; do
    case $1 in
        --tail=*)
            TAIL_LINES="${1#*=}"
            shift
            ;;
        --no-follow|-n)
            FOLLOW=false
            shift
            ;;
        -h|--help)
            echo "Usage: $0 [OPTIONS] [SERVICE]"
            echo ""
            echo "Services:"
            echo "  api, api-service       - API service logs"
            echo "  frontend               - Frontend logs"
            echo "  postgres               - PostgreSQL logs"
            echo "  qdrant                 - Qdrant vector DB logs"
            echo "  chat, copilot          - Chat Copilot WebAPI logs"
            echo "  transcriptor           - YouTube transcriptor logs"
            echo "  redis                  - Redis logs"
            echo "  all                    - All services (stern required)"
            echo ""
            echo "Options:"
            echo "  --tail=N               Show last N lines"
            echo "  --no-follow, -n        Don't follow logs"
            echo "  -h, --help             Show this help"
            echo ""
            echo "Examples:"
            echo "  $0 api                 # Stream API service logs"
            echo "  $0 --tail=100 api      # Show last 100 lines"
            echo "  $0 all                 # Stream all services"
            exit 0
            ;;
        *)
            SERVICE="$1"
            shift
            ;;
    esac
done

# Resolve service name
resolve_service() {
    local input="${1:-}"

    if [ -z "$input" ]; then
        return 1
    fi

    # Check if it's a shortcut
    if [ -n "${SERVICES[$input]}" ]; then
        echo "${SERVICES[$input]}"
        return 0
    fi

    # Check if it's a full deployment name
    if kubectl get deployment "$input" -n "$NAMESPACE" &> /dev/null; then
        echo "$input"
        return 0
    fi

    return 1
}

# List available services
list_services() {
    print_status "Available services in $NAMESPACE:"
    echo ""

    local deployments=$(kubectl get deployments -n "$NAMESPACE" -o jsonpath='{.items[*].metadata.name}' 2>/dev/null)

    if [ -z "$deployments" ]; then
        echo "  (no deployments found)"
        echo ""
        print_status "Is the SIT environment running? Try: ./sit-status.sh"
        return
    fi

    printf "%-25s %-15s %s\n" "DEPLOYMENT" "STATUS" "SHORTCUT"
    printf "%-25s %-15s %s\n" "----------" "------" "--------"

    for deploy in $deployments; do
        local ready=$(kubectl get deployment "$deploy" -n "$NAMESPACE" -o jsonpath='{.status.readyReplicas}' 2>/dev/null || echo "0")
        local desired=$(kubectl get deployment "$deploy" -n "$NAMESPACE" -o jsonpath='{.spec.replicas}' 2>/dev/null || echo "0")

        if [ "$ready" = "$desired" ]; then
            status="${GREEN}Ready ($ready/$desired)${NC}"
        else
            status="${YELLOW}Pending ($ready/$desired)${NC}"
        fi

        # Find shortcut
        shortcut=""
        for key in "${!SERVICES[@]}"; do
            if [ "${SERVICES[$key]}" = "$deploy" ]; then
                shortcut="$key"
                break
            fi
        done

        printf "%-25s " "$deploy"
        echo -e "$status\t$shortcut"
    done

    echo ""
    print_status "Usage: $0 <service-name>"
    print_status "Example: $0 api"
}

# Stream logs from a single service
stream_logs() {
    local deployment="$1"

    local kubectl_args=("-n" "$NAMESPACE")

    if [ -n "$TAIL_LINES" ]; then
        kubectl_args+=("--tail=$TAIL_LINES")
    fi

    if [ "$FOLLOW" = true ]; then
        kubectl_args+=("-f")
    fi

    print_status "Streaming logs from $deployment..."
    echo ""

    kubectl logs "deployment/$deployment" "${kubectl_args[@]}"
}

# Stream logs from all services
stream_all_logs() {
    # Check if stern is installed
    if command -v stern &> /dev/null; then
        print_status "Streaming all logs with stern..."
        echo ""

        local stern_args=("-n" "$NAMESPACE")

        if [ -n "$TAIL_LINES" ]; then
            stern_args+=("--tail" "$TAIL_LINES")
        fi

        stern "." "${stern_args[@]}"
    else
        print_status "stern not installed, using kubectl for each service..."
        print_status "Install stern for better multi-pod logging: brew install stern"
        echo ""

        # Get all deployments
        local deployments=$(kubectl get deployments -n "$NAMESPACE" -o jsonpath='{.items[*].metadata.name}' 2>/dev/null)

        # Start background processes for each
        for deploy in $deployments; do
            (kubectl logs "deployment/$deploy" -n "$NAMESPACE" -f --prefix=true 2>/dev/null || true) &
        done

        # Wait for Ctrl+C
        print_status "Streaming logs from all services (Ctrl+C to stop)..."
        wait
    fi
}

# Main
main() {
    # Check if kubectl is configured
    if ! kubectl cluster-info &> /dev/null; then
        print_status "kubectl not configured. Running sit-connect.sh..."
        "$(dirname "$0")/sit-connect.sh"
    fi

    if [ -z "$SERVICE" ]; then
        list_services
        exit 0
    fi

    if [ "$SERVICE" = "all" ]; then
        stream_all_logs
        exit 0
    fi

    # Resolve service name
    local resolved
    if resolved=$(resolve_service "$SERVICE"); then
        stream_logs "$resolved"
    else
        echo -e "${RED}Unknown service: $SERVICE${NC}"
        echo ""
        list_services
        exit 1
    fi
}

main "$@"
