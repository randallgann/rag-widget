#!/bin/bash

# Generate a self-signed TLS certificate for rag-widget.local

echo "Generating self-signed TLS certificate for rag-widget.local..."

# Create a private key
openssl genrsa -out tls.key 2048

# Create a certificate signing request
openssl req -new -key tls.key -out tls.csr -subj "/CN=rag-widget.local/O=rag-widget"

# Generate the self-signed certificate (valid for 365 days)
openssl x509 -req -days 365 -in tls.csr -signkey tls.key -out tls.crt

# Create the Kubernetes TLS secret
kubectl create secret tls rag-widget-tls-secret --cert=tls.crt --key=tls.key --dry-run=client -o yaml > tls-secret.yaml

echo "TLS certificate generated successfully!"
echo "Files created:"
echo "  - tls.key (private key)"
echo "  - tls.crt (certificate)"
echo "  - tls-secret.yaml (Kubernetes secret manifest)"
echo ""
echo "To apply the secret to Kubernetes, run:"
echo "  kubectl apply -f tls-secret.yaml"

# Clean up CSR file
rm -f tls.csr