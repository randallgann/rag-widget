#!/bin/bash
# SIT Environment Status Dashboard
# Shows health, resource usage, and estimated costs
#
# Usage:
#   ./sit-status.sh           - Full status report
#   ./sit-status.sh --brief   - Quick one-liner status
#   ./sit-status.sh --watch   - Continuous monitoring

set -e

# Configuration
PROJECT_ID="${GCP_PROJECT_ID:-rag-widget}"
ZONE="${GCP_ZONE:-us-central1-a}"
REGION="${GCP_REGION:-us-central1}"
CLUSTER_NAME="rag-widget-sit"
NAMESPACE="rag-widget-sit"

# Flags
BRIEF=false
WATCH=false

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
WHITE='\033[1;37m'
NC='\033[0m'

print_header() { echo -e "${CYAN}═══════════════════════════════════════════════════════════${NC}"; echo -e "${WHITE}  $1${NC}"; echo -e "${CYAN}═══════════════════════════════════════════════════════════${NC}"; }
print_section() { echo -e "\n${BLUE}▶ $1${NC}"; }
print_status() { echo -e "  ${NC}$1${NC}"; }
print_ok() { echo -e "  ${GREEN}✓${NC} $1"; }
print_warn() { echo -e "  ${YELLOW}!${NC} $1"; }
print_fail() { echo -e "  ${RED}✗${NC} $1"; }

# Parse arguments
parse_args() {
    while [[ $# -gt 0 ]]; do
        case $1 in
            --brief|-b)
                BRIEF=true
                shift
                ;;
            --watch|-w)
                WATCH=true
                shift
                ;;
            -h|--help)
                echo "Usage: $0 [OPTIONS]"
                echo ""
                echo "Options:"
                echo "  --brief, -b    Quick one-liner status"
                echo "  --watch, -w    Continuous monitoring (5s interval)"
                echo "  -h, --help     Show this help message"
                exit 0
                ;;
            *)
                shift
                ;;
        esac
    done
}

# Check if cluster is accessible
check_cluster() {
    if ! gcloud container clusters describe "$CLUSTER_NAME" --zone "$ZONE" --project "$PROJECT_ID" &> /dev/null; then
        echo -e "${RED}SIT environment not running${NC}"
        exit 1
    fi

    # Ensure kubectl is configured
    gcloud container clusters get-credentials "$CLUSTER_NAME" --zone "$ZONE" --project "$PROJECT_ID" &> /dev/null
}

# Get brief status
get_brief_status() {
    local pods_total=$(kubectl get pods -n "$NAMESPACE" --no-headers 2>/dev/null | wc -l)
    local pods_ready=$(kubectl get pods -n "$NAMESPACE" --no-headers 2>/dev/null | grep -c "Running" || echo "0")
    local external_ip=$(kubectl get svc -n ingress-nginx ingress-nginx-controller -o jsonpath='{.status.loadBalancer.ingress[0].ip}' 2>/dev/null || echo "pending")

    if [ "$pods_ready" -eq "$pods_total" ] && [ "$pods_total" -gt 0 ]; then
        echo -e "${GREEN}SIT: $pods_ready/$pods_total pods running | IP: $external_ip | https://sit.llmexpert.io${NC}"
    else
        echo -e "${YELLOW}SIT: $pods_ready/$pods_total pods running | IP: $external_ip${NC}"
    fi
}

# Full status report
get_full_status() {
    clear
    print_header "SIT Environment Status - $(date '+%Y-%m-%d %H:%M:%S')"

    # Cluster Info
    print_section "Cluster Information"
    local cluster_status=$(gcloud container clusters describe "$CLUSTER_NAME" --zone "$ZONE" --project "$PROJECT_ID" --format="value(status)" 2>/dev/null || echo "UNKNOWN")
    if [ "$cluster_status" = "RUNNING" ]; then
        print_ok "Cluster: $CLUSTER_NAME ($cluster_status)"
    else
        print_fail "Cluster: $CLUSTER_NAME ($cluster_status)"
    fi
    print_status "Zone: $ZONE"
    print_status "Project: $PROJECT_ID"

    # Nodes
    print_section "Node Status"
    local node_count=$(kubectl get nodes --no-headers 2>/dev/null | wc -l)
    local ready_nodes=$(kubectl get nodes --no-headers 2>/dev/null | grep -c " Ready" || echo "0")
    if [ "$ready_nodes" -eq "$node_count" ]; then
        print_ok "Nodes: $ready_nodes/$node_count ready"
    else
        print_warn "Nodes: $ready_nodes/$node_count ready"
    fi

    # Node details
    kubectl get nodes -o custom-columns="NAME:.metadata.name,STATUS:.status.conditions[-1].type,AGE:.metadata.creationTimestamp,SPOT:.metadata.labels.node-type" 2>/dev/null | while read line; do
        echo "    $line"
    done

    # Pods
    print_section "Pod Status"
    local pods=$(kubectl get pods -n "$NAMESPACE" --no-headers 2>/dev/null)
    local total=0
    local running=0
    local pending=0
    local failed=0

    if [ -n "$pods" ]; then
        total=$(echo "$pods" | wc -l)
        running=$(echo "$pods" | grep -c "Running" || echo "0")
        pending=$(echo "$pods" | grep -c "Pending" || echo "0")
        failed=$(echo "$pods" | grep -c "Error\|CrashLoopBackOff\|Failed" || echo "0")
    fi

    if [ "$running" -eq "$total" ] && [ "$total" -gt 0 ]; then
        print_ok "All pods healthy: $running/$total running"
    elif [ "$failed" -gt 0 ]; then
        print_fail "Pod issues: $running running, $pending pending, $failed failed"
    else
        print_warn "Pods: $running running, $pending pending"
    fi

    # Pod details
    kubectl get pods -n "$NAMESPACE" -o custom-columns="NAME:.metadata.name,STATUS:.status.phase,READY:.status.containerStatuses[0].ready,RESTARTS:.status.containerStatuses[0].restartCount,AGE:.metadata.creationTimestamp" 2>/dev/null | while read line; do
        echo "    $line"
    done

    # Services
    print_section "Service Endpoints"
    kubectl get services -n "$NAMESPACE" --no-headers 2>/dev/null | while read name type cluster_ip external_ip ports age; do
        echo "    $name: $cluster_ip ($type)"
    done

    # Ingress
    print_section "Ingress Status"
    local external_ip=$(kubectl get svc -n ingress-nginx ingress-nginx-controller -o jsonpath='{.status.loadBalancer.ingress[0].ip}' 2>/dev/null || echo "pending")
    if [ "$external_ip" != "pending" ] && [ -n "$external_ip" ]; then
        print_ok "External IP: $external_ip"
        print_status "Dashboard: https://sit.llmexpert.io/dashboard"
        print_status "API: https://sit.llmexpert.io/api"
    else
        print_warn "External IP: pending (LoadBalancer provisioning)"
    fi

    # TLS Certificate
    local cert_ready=$(kubectl get certificate -n "$NAMESPACE" -o jsonpath='{.items[0].status.conditions[?(@.type=="Ready")].status}' 2>/dev/null || echo "Unknown")
    if [ "$cert_ready" = "True" ]; then
        print_ok "TLS Certificate: Ready"
    else
        print_warn "TLS Certificate: $cert_ready (may be provisioning)"
    fi

    # Resource Usage
    print_section "Resource Usage"
    if kubectl top nodes &> /dev/null; then
        kubectl top nodes 2>/dev/null | while read line; do
            echo "    $line"
        done
    else
        print_warn "Metrics server not available"
    fi

    # Estimated Cost
    print_section "Estimated Cost"
    local num_nodes=$(kubectl get nodes --no-headers 2>/dev/null | wc -l)
    local spot_nodes=$(kubectl get nodes -l node-type=spot --no-headers 2>/dev/null | wc -l || echo "0")

    # Rough estimates: e2-standard-4 spot ~$0.03/hour, on-demand ~$0.13/hour
    local spot_cost=$(echo "$spot_nodes * 0.03 * 24" | bc 2>/dev/null || echo "0")
    local ondemand_nodes=$((num_nodes - spot_nodes))
    local ondemand_cost=$(echo "$ondemand_nodes * 0.13 * 24" | bc 2>/dev/null || echo "0")
    local total_daily=$(echo "$spot_cost + $ondemand_cost + 1" | bc 2>/dev/null || echo "unknown")  # +$1 for LB

    print_status "Nodes: $num_nodes ($spot_nodes spot, $ondemand_nodes on-demand)"
    print_status "Estimated daily cost: ~\$$total_daily"
    print_status "Estimated monthly cost: ~\$$(echo "$total_daily * 30" | bc 2>/dev/null || echo "unknown")"

    # Recent Events
    print_section "Recent Events"
    kubectl get events -n "$NAMESPACE" --sort-by='.lastTimestamp' 2>/dev/null | tail -5 | while read line; do
        echo "    $line"
    done

    echo ""
    print_status "Last updated: $(date '+%H:%M:%S')"
    if [ "$WATCH" = true ]; then
        print_status "Refreshing in 5 seconds... (Ctrl+C to exit)"
    fi
}

# Main
main() {
    parse_args "$@"

    check_cluster

    if [ "$BRIEF" = true ]; then
        get_brief_status
        exit 0
    fi

    if [ "$WATCH" = true ]; then
        while true; do
            get_full_status
            sleep 5
        done
    else
        get_full_status
    fi
}

main "$@"
