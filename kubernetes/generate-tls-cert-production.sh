#!/bin/bash

# Production TLS certificate setup script
# Supports both self-signed (for dev/staging) and real certificates

usage() {
    echo "Usage: $0 [--self-signed|--cert-file <cert> --key-file <key>] --domain <domain>"
    echo ""
    echo "Options:"
    echo "  --self-signed          Generate a self-signed certificate"
    echo "  --cert-file <file>     Path to existing certificate file"
    echo "  --key-file <file>      Path to existing private key file"
    echo "  --domain <domain>      Domain name for the certificate"
    echo ""
    echo "Examples:"
    echo "  # Self-signed for development:"
    echo "  $0 --self-signed --domain rag-widget.local"
    echo ""
    echo "  # Real certificate for production:"
    echo "  $0 --cert-file /path/to/cert.pem --key-file /path/to/key.pem --domain rag-widget.com"
    exit 1
}

# Parse arguments
SELF_SIGNED=false
CERT_FILE=""
KEY_FILE=""
DOMAIN=""

while [[ $# -gt 0 ]]; do
    case $1 in
        --self-signed)
            SELF_SIGNED=true
            shift
            ;;
        --cert-file)
            CERT_FILE="$2"
            shift 2
            ;;
        --key-file)
            KEY_FILE="$2"
            shift 2
            ;;
        --domain)
            DOMAIN="$2"
            shift 2
            ;;
        *)
            usage
            ;;
    esac
done

# Validate arguments
if [ -z "$DOMAIN" ]; then
    echo "Error: Domain is required"
    usage
fi

if [ "$SELF_SIGNED" = true ] && [ -n "$CERT_FILE" ]; then
    echo "Error: Cannot use both --self-signed and --cert-file"
    usage
fi

if [ "$SELF_SIGNED" = false ] && [ -z "$CERT_FILE" ]; then
    echo "Error: Either --self-signed or --cert-file must be specified"
    usage
fi

if [ -n "$CERT_FILE" ] && [ -z "$KEY_FILE" ]; then
    echo "Error: --key-file is required when using --cert-file"
    usage
fi

# Generate or copy certificates
if [ "$SELF_SIGNED" = true ]; then
    echo "Generating self-signed certificate for $DOMAIN..."
    
    # Generate private key
    openssl genrsa -out tls.key 2048
    
    # Create certificate signing request
    openssl req -new -key tls.key -out tls.csr \
        -subj "/CN=$DOMAIN/O=rag-widget"
    
    # Generate self-signed certificate (valid for 365 days)
    openssl x509 -req -days 365 -in tls.csr -signkey tls.key -out tls.crt
    
    # Clean up CSR
    rm -f tls.csr
    
    echo "Self-signed certificate generated successfully!"
else
    echo "Using provided certificate files..."
    
    # Copy provided files
    cp "$CERT_FILE" tls.crt
    cp "$KEY_FILE" tls.key
    
    # Verify the certificate
    if ! openssl x509 -in tls.crt -noout -text > /dev/null 2>&1; then
        echo "Error: Invalid certificate file"
        exit 1
    fi
    
    # Verify the private key
    if ! openssl rsa -in tls.key -check -noout > /dev/null 2>&1; then
        echo "Error: Invalid private key file"
        exit 1
    fi
    
    echo "Certificate files validated successfully!"
fi

# Create Kubernetes TLS secret
SECRET_NAME="rag-widget-tls-secret"
kubectl create secret tls "$SECRET_NAME" \
    --cert=tls.crt \
    --key=tls.key \
    --dry-run=client -o yaml > tls-secret.yaml

echo ""
echo "Kubernetes TLS secret manifest created: tls-secret.yaml"
echo ""
echo "To apply the secret to Kubernetes:"
echo "  kubectl apply -f tls-secret.yaml"
echo ""
echo "To update your ingress, ensure it includes:"
echo "  tls:"
echo "  - hosts:"
echo "    - $DOMAIN"
echo "    secretName: $SECRET_NAME"

# For production with cert-manager (optional info)
if [ "$SELF_SIGNED" = false ]; then
    echo ""
    echo "For automatic certificate renewal in production, consider using cert-manager:"
    echo "  https://cert-manager.io/docs/installation/kubernetes/"
fi