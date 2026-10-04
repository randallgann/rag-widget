#!/bin/bash
# Ship locally built images to the single-node k3s server (no registry).
#
# Streams `docker save` over SSH into the node's containerd, then optionally
# restarts the matching deployment. Works with kubernetes/overlays/k3s, which
# runs every app image as llmexpert.local/<name> with imagePullPolicy
# IfNotPresent, so a restart picks up the freshly imported tag.
#
# Usage:
#   ./k3s-push-image.sh llmexpert.local/api-service:latest [deployment]
#   K3S_HOST=root@1.2.3.4 ./k3s-push-image.sh <image> [deployment]
#
# Build images with --platform linux/amd64 first (the node is x86).

set -euo pipefail

K3S_HOST="${K3S_HOST:-root@llmexpert.io}"
KUBECONFIG="${KUBECONFIG:-$HOME/.kube/llmexpert-k3s}"
export KUBECONFIG

IMAGE="${1:?usage: $0 <image> [deployment]}"
DEPLOYMENT="${2:-}"

echo "Importing $IMAGE into $K3S_HOST ..."
docker save "$IMAGE" | ssh "$K3S_HOST" 'k3s ctr -n k8s.io images import -'

if [ -n "$DEPLOYMENT" ]; then
    kubectl -n rag-widget rollout restart "deployment/$DEPLOYMENT"
    kubectl -n rag-widget rollout status "deployment/$DEPLOYMENT" --timeout=300s
fi
