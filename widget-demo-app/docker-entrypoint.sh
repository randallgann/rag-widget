#!/bin/sh
# Docker entrypoint script for Widget Demo App
# Injects runtime environment variables into config.js

set -e

# Default values if environment variables are not set
VITE_API_URL="${VITE_API_URL:-http://localhost:3001}"
VITE_WIDGET_ID="${VITE_WIDGET_ID:-demo-widget}"
VITE_API_KEY="${VITE_API_KEY:-}"
ENVIRONMENT="${ENVIRONMENT:-development}"

# Export for envsubst
export VITE_API_URL
export VITE_WIDGET_ID
export VITE_API_KEY
export ENVIRONMENT

# Replace environment variables in config template
echo "Generating runtime config with:"
echo "  - API URL: ${VITE_API_URL}"
echo "  - Widget ID: ${VITE_WIDGET_ID}"
echo "  - API Key: ${VITE_API_KEY:+(configured)}"
echo "  - Environment: ${ENVIRONMENT}"

envsubst < /usr/share/nginx/html/config.js.template > /usr/share/nginx/html/config.js

# Set proper permissions so nginx can serve the file
chmod 644 /usr/share/nginx/html/config.js

echo "Runtime config generated successfully"

# Start nginx (exec to replace shell process)
exec "$@"
