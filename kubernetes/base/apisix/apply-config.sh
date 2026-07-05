#!/bin/sh
# Populates APISIX's etcd config store from the version-controlled route
# definitions in this directory. Declarative and idempotent: every object is
# PUT under a fixed id, so re-running converges etcd to exactly what is in
# git — etcd is never hand-edited.
#
# Runs as the apisix-configure Job in Kubernetes (kubernetes/base/apisix.yml)
# and as the apisix-configure one-shot service in docker-compose. Requires:
#   APISIX_ADMIN_URL          e.g. http://apisix-admin:9180 (k8s default)
#   APISIX_ADMIN_KEY          admin API key (from the apisix-secret Secret)
#   V1_GATEWAY_SHARED_SECRET  substituted for __GATEWAY_SECRET__ in the route
#                             JSON (hex/alphanumeric only — no / & \ chars)
set -eu

ADMIN="${APISIX_ADMIN_URL:-http://apisix-admin:9180}"
KEY="${APISIX_ADMIN_KEY:?APISIX_ADMIN_KEY is required}"
SECRET="${V1_GATEWAY_SHARED_SECRET:?V1_GATEWAY_SHARED_SECRET is required}"
DIR="$(dirname "$0")"

case "$SECRET" in
  *[!A-Za-z0-9_-]*)
    echo "V1_GATEWAY_SHARED_SECRET must be alphanumeric/_/- (safe for sed substitution)" >&2
    exit 1
    ;;
esac

echo "waiting for the APISIX admin API at $ADMIN ..."
tries=0
until curl -fsS -o /dev/null -H "X-API-KEY: $KEY" "$ADMIN/apisix/admin/routes"; do
  tries=$((tries + 1))
  if [ "$tries" -ge 60 ]; then
    echo "admin API not reachable after $tries attempts" >&2
    exit 1
  fi
  sleep 2
done

# The compose bind mount preserves the routes/ subdirectory; the k8s
# ConfigMap (configMapGenerator) flattens files to their basenames.
route_file() {
  if [ -f "$DIR/routes/$1" ]; then
    echo "$DIR/routes/$1"
  else
    echo "$DIR/$1"
  fi
}

apply() {
  resource_path="$1"
  file="$2"
  code="$(sed "s/__GATEWAY_SECRET__/$SECRET/g" "$file" \
    | curl -sS -o /tmp/apisix-resp -w '%{http_code}' -X PUT \
        -H "X-API-KEY: $KEY" -H 'Content-Type: application/json' \
        -d @- "$ADMIN/apisix/admin/$resource_path")"
  case "$code" in
    200|201)
      echo "applied $resource_path <- $file"
      ;;
    *)
      echo "FAILED to apply $resource_path from $file (HTTP $code):" >&2
      cat /tmp/apisix-resp >&2
      exit 1
      ;;
  esac
}

apply "routes/v1-api" "$(route_file v1-api.json)"
apply "routes/mcp-shim" "$(route_file mcp-shim.json)"

echo "APISIX configuration applied."
