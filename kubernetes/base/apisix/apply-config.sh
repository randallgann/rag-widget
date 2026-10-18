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
#   APISIX_TRUSTED_INGRESS_CIDR  substituted for __INGRESS_CIDR__ (the x402 and
#                             /mcp routes' real-ip trusted_addresses, T3 R3): ONE
#                             IPv4/IPv6 address or CIDR, e.g. 10.42.0.0/24
#
# --dry-run <dir>: render every route with the substitutions into <dir> and
# exit, without the admin API (used by the tests; needs no APISIX_ADMIN_KEY).
set -eu

DRY_RUN=""
if [ "${1:-}" = "--dry-run" ]; then
  DRY_RUN="${2:?--dry-run needs an output directory}"
fi

ADMIN="${APISIX_ADMIN_URL:-http://apisix-admin:9180}"
if [ -z "$DRY_RUN" ]; then
  KEY="${APISIX_ADMIN_KEY:?APISIX_ADMIN_KEY is required}"
fi
SECRET="${V1_GATEWAY_SHARED_SECRET:?V1_GATEWAY_SHARED_SECRET is required}"
INGRESS_CIDR="${APISIX_TRUSTED_INGRESS_CIDR:?APISIX_TRUSTED_INGRESS_CIDR is required (the ingress pod CIDR)}"
DIR="$(dirname "$0")"

case "$SECRET" in
  *[!A-Za-z0-9_-]*)
    echo "V1_GATEWAY_SHARED_SECRET must be alphanumeric/_/- (safe for sed substitution)" >&2
    exit 1
    ;;
esac

# One address or CIDR: hex digits, dots, colons and one optional /prefix. Also
# keeps it safe for the sed substitution below (no / except the prefix, no & \).
case "$INGRESS_CIDR" in
  ""|*[!0-9A-Fa-f.:/]*|*/*/*)
    echo "APISIX_TRUSTED_INGRESS_CIDR must be one IP address or CIDR, e.g. 10.42.0.0/24" >&2
    exit 1
    ;;
esac
CIDR_SED="$(printf '%s' "$INGRESS_CIDR" | sed 's#/#\\/#g')"

if [ -z "$DRY_RUN" ]; then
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
fi

# The compose bind mount preserves the routes/ subdirectory; the k8s
# ConfigMap (configMapGenerator) flattens files to their basenames.
route_file() {
  if [ -f "$DIR/routes/$1" ]; then
    echo "$DIR/routes/$1"
  else
    echo "$DIR/$1"
  fi
}

render() {
  sed -e "s/__GATEWAY_SECRET__/$SECRET/g" -e "s/__INGRESS_CIDR__/$CIDR_SED/g" "$1"
}

apply() {
  resource_path="$1"
  file="$2"
  if [ -n "$DRY_RUN" ]; then
    mkdir -p "$DRY_RUN"
    render "$file" > "$DRY_RUN/$(basename "$resource_path").json"
    echo "rendered $resource_path <- $file"
    return 0
  fi
  code="$(render "$file" \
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
# /mcp keyed (T4 R4): a bearer selects it at priority 10; mcp-shim is the keyless catch-all
apply "routes/mcp-shim-keyed" "$(route_file mcp-shim-keyed.json)"
# x402 rail (T3, R15): keyless pay and token-read routes, and discovery
apply "routes/v1-x402-pay" "$(route_file v1-x402-pay.json)"
apply "routes/v1-x402-read" "$(route_file v1-x402-read.json)"
apply "routes/well-known-x402" "$(route_file well-known.json)"

if [ -n "$DRY_RUN" ]; then
  echo "APISIX configuration rendered to $DRY_RUN (dry run; nothing applied)."
else
  echo "APISIX configuration applied."
fi
