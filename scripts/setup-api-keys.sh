#!/bin/bash

# Script to set up API keys for Kubernetes deployment

# Function to print usage information
print_usage() {
  echo "Usage: $0 [options]"
  echo "Options:"
  echo "  --env-file PATH   Path to environment file containing API keys (default: .env)"
  echo "  --help            Display this help message"
  echo
  echo "If no options are provided, the script will try to load from .env in the current directory."
}

# Parse command line arguments
ENV_FILE=""

while [[ $# -gt 0 ]]; do
  case $1 in
    --env-file)
      ENV_FILE="$2"
      shift 2
      ;;
    --help)
      print_usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1"
      print_usage
      exit 1
      ;;
  esac
done

# Default to .env if no env file specified and .env exists
if [[ -z "$ENV_FILE" ]] && [[ -f ".env" ]]; then
  ENV_FILE=".env"
fi

# Source environment file if available
if [[ -n "$ENV_FILE" ]]; then
  if [[ -f "$ENV_FILE" ]]; then
    echo "Loading environment variables from $ENV_FILE"
    source "$ENV_FILE"
  else
    echo "Error: Environment file $ENV_FILE not found."
    exit 1
  fi
fi

# Check if YOUTUBE_API_KEY environment variable is set
if [ -z "$YOUTUBE_API_KEY" ]; then
  echo "Error: YOUTUBE_API_KEY environment variable is not set."
  echo "Please set it in your .env file or use: export YOUTUBE_API_KEY=your-youtube-api-key"
  exit 1
fi

# Base64 encode the YouTube API key
YOUTUBE_API_KEY_B64=$(echo -n "$YOUTUBE_API_KEY" | base64 -w 0)

# Create a copy of the template
cp kubernetes/api-keys-secret.yml kubernetes/api-keys-secret-applied.yml

# Replace the placeholder with the base64-encoded value
sed -i "s|__YOUTUBE_API_KEY__|${YOUTUBE_API_KEY_B64}|g" kubernetes/api-keys-secret-applied.yml

# Apply the secret to the Kubernetes cluster
kubectl apply -f kubernetes/api-keys-secret-applied.yml

echo "API keys secret has been applied to the Kubernetes cluster."
echo "Remember to remove kubernetes/api-keys-secret-applied.yml as it contains sensitive information."
