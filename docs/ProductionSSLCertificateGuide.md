# Production SSL Certificate Management Guide

## Overview

This document explains the SSL certificate solution implemented for the production Kubernetes cluster on the Ubuntu server (192.168.4.85). It covers the specific process that works for our environment and must be followed when SSL certificate issues occur.

## Problem Context

### Why Standard cert-manager HTTP-01 Fails

Our production server faces a common residential ISP limitation:

- **ISP Port 80 Blocking**: Most residential ISPs block inbound port 80 to prevent customers from running web servers
- **HTTP-01 Challenge Failure**: Let's Encrypt's HTTP-01 challenge requires inbound port 80 access
- **Timeout Symptoms**: Challenges fail with "context deadline exceeded" errors

### Historical Solutions Tried

1. **cert-manager with HTTP-01**: ❌ Failed due to port 80 blocking
2. **cert-manager with DNS-01 + Namecheap webhook**: ⚠️ Partially works but unreliable
3. **acme.sh with manual DNS-01**: ✅ **PROVEN SOLUTION**

## Production SSL Certificate Architecture

### Current Implementation

```
┌─────────────────────────────────────────────────────┐
│                 Production Setup                     │
├─────────────────────────────────────────────────────┤
│ Domain: llmexpert.io (Namecheap DNS)                │
│ Server: Ubuntu 24.04 (192.168.4.85)                │
│ Kubernetes: K3s cluster                             │
│ Ingress: NGINX Ingress Controller                   │
│ Certificate: Let's Encrypt via acme.sh              │
└─────────────────────────────────────────────────────┘
```

### SSL Certificate Flow

1. **Certificate Generation**:
   ```
   acme.sh → DNS-01 Challenge → Namecheap TXT Records → Let's Encrypt Validation → Certificate
   ```

2. **Kubernetes Integration**:
   ```
   acme.sh Certificate Files → Kubernetes TLS Secret → NGINX Ingress → HTTPS Traffic
   ```

3. **Certificate Storage**:
   - **acme.sh location**: `/home/rgann/.acme.sh/llmexpert.io_ecc/`
   - **Kubernetes secret**: `llmexpert-tls` in `rag-widget` namespace
   - **Ingress reference**: `tls.secretName: llmexpert-tls`

## The PROVEN SSL Certificate Fix Process

> **IMPORTANT**: This is the ONLY process that consistently works in our environment. Do not attempt other methods.

### Prerequisites

- Access to Namecheap DNS management dashboard
- SSH access to production server (192.168.4.85)
- kubectl access to rag-widget namespace

### Step-by-Step Process

#### 1. Disable cert-manager (Prevent Interference)

```bash
# Scale down cert-manager to prevent DNS record conflicts
kubectl scale deployment cert-manager --replicas=0 -n cert-manager
kubectl scale deployment cert-manager-webhook-namecheap --replicas=0 -n cert-manager

# Clean up existing certificate resources
kubectl delete certificate llmexpert-tls -n rag-widget --ignore-not-found
kubectl delete certificaterequest --all -n rag-widget --ignore-not-found
kubectl delete challenges --all -n rag-widget --ignore-not-found
kubectl delete orders --all -n rag-widget --ignore-not-found
```

#### 2. Install/Update acme.sh (If Needed)

```bash
# Install acme.sh (skip if already installed)
curl https://get.acme.sh | sh
source ~/.bashrc

# Configure for Let's Encrypt
~/.acme.sh/acme.sh --register-account -m admin@llmexpert.io --server letsencrypt
~/.acme.sh/acme.sh --set-default-ca --server letsencrypt
```

#### 3. Generate Certificate Request

```bash
# Request certificate with manual DNS mode
~/.acme.sh/acme.sh --issue --dns -d llmexpert.io -d www.llmexpert.io \
  --yes-I-know-dns-manual-mode-enough-go-ahead-please --server letsencrypt
```

**Expected Output**: DNS TXT records to add
```
Add the following TXT record:
Domain: '_acme-challenge.llmexpert.io'
TXT value: 'EXAMPLE_VALUE_1'

Add the following TXT record:
Domain: '_acme-challenge.www.llmexpert.io'
TXT value: 'EXAMPLE_VALUE_2'
```

#### 4. Set DNS Records Manually

**In Namecheap DNS Management**:

1. **Delete** any existing `_acme-challenge` TXT records
2. **Add** new TXT records:
   - **Host**: `_acme-challenge`
   - **Record Type**: TXT
   - **Value**: `[value from acme.sh output]`
   - **TTL**: 300 (or Automatic)
   
   - **Host**: `_acme-challenge.www`
   - **Record Type**: TXT
   - **Value**: `[value from acme.sh output]`
   - **TTL**: 300 (or Automatic)

3. **Wait 5-10 minutes** for DNS propagation

#### 5. Verify DNS Propagation

```bash
# Check if records are visible
dig TXT _acme-challenge.llmexpert.io @8.8.8.8 +short
dig TXT _acme-challenge.www.llmexpert.io @8.8.8.8 +short

# Should return the TXT values you set
```

#### 6. Complete Certificate Generation

```bash
# Complete the certificate issuance
~/.acme.sh/acme.sh --renew -d llmexpert.io -d www.llmexpert.io \
  --yes-I-know-dns-manual-mode-enough-go-ahead-please --server letsencrypt
```

**Expected Success Output**:
```
[DATE] Verification finished, beginning signing.
[DATE] Cert success.
[DATE] Your cert is in: /home/rgann/.acme.sh/llmexpert.io_ecc/llmexpert.io.cer
[DATE] Your cert key is in: /home/rgann/.acme.sh/llmexpert.io_ecc/llmexpert.io.key
[DATE] And the full-chain cert is in: /home/rgann/.acme.sh/llmexpert.io_ecc/fullchain.cer
```

#### 7. Update Kubernetes Secret

```bash
# Create/update the TLS secret
kubectl create secret tls llmexpert-tls \
  --cert=/home/rgann/.acme.sh/llmexpert.io_ecc/fullchain.cer \
  --key=/home/rgann/.acme.sh/llmexpert.io_ecc/llmexpert.io.key \
  -n rag-widget --dry-run=client -o yaml | kubectl apply -f -
```

#### 8. Restart Ingress Controller

```bash
# Restart ingress to pick up new certificate
kubectl rollout restart deployment ingress-nginx-controller -n ingress-nginx

# Wait for rollout to complete
kubectl rollout status deployment ingress-nginx-controller -n ingress-nginx
```

#### 9. Restore cert-manager

```bash
# Scale cert-manager back up for future use
kubectl scale deployment cert-manager --replicas=1 -n cert-manager
kubectl scale deployment cert-manager-webhook-namecheap --replicas=1 -n cert-manager
```

#### 10. Verify SSL Certificate

```bash
# Test HTTPS access
curl -I https://llmexpert.io
curl -I https://www.llmexpert.io

# Check certificate details
echo | openssl s_client -servername llmexpert.io -connect llmexpert.io:443 2>/dev/null | openssl x509 -noout -dates
```

**Expected**: No certificate warnings, HTTP/2 200 responses

## Understanding the SSL Solution

### Why This Approach Works

1. **DNS-01 Challenge Bypass**: Uses DNS TXT records instead of HTTP, avoiding port 80 blocking
2. **Manual Control**: Direct control over DNS records eliminates timing and propagation issues
3. **Proven Reliability**: This exact process has worked multiple times in our environment

### Certificate Storage Architecture

```
acme.sh Certificate Files:
/home/rgann/.acme.sh/llmexpert.io_ecc/
├── llmexpert.io.cer       # Public certificate
├── llmexpert.io.key       # Private key
├── ca.cer                 # Intermediate CA certificate
└── fullchain.cer          # Full certificate chain (used by Kubernetes)

↓ (kubectl create secret tls)

Kubernetes TLS Secret:
apiVersion: v1
kind: Secret
metadata:
  name: llmexpert-tls
  namespace: rag-widget
type: kubernetes.io/tls
data:
  tls.crt: [base64 encoded fullchain.cer]
  tls.key: [base64 encoded llmexpert.io.key]

↓ (referenced by ingress)

NGINX Ingress Controller:
spec:
  tls:
  - hosts:
    - llmexpert.io
    - www.llmexpert.io
    secretName: llmexpert-tls
```

### Certificate Lifecycle

1. **Issuance**: Let's Encrypt issues 90-day certificates
2. **Storage**: Certificate stored both in acme.sh directory and Kubernetes secret
3. **Usage**: NGINX Ingress Controller reads from Kubernetes secret
4. **Renewal**: Must be done manually 30 days before expiration

### Kubernetes Integration Details

#### Ingress Configuration
```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: rag-widget-ingress
  namespace: rag-widget
  annotations:
    nginx.ingress.kubernetes.io/ssl-redirect: "true"
    nginx.ingress.kubernetes.io/force-ssl-redirect: "true"
spec:
  tls:
  - hosts:
    - llmexpert.io
    - www.llmexpert.io
    secretName: llmexpert-tls  # References our certificate secret
  rules:
  - host: llmexpert.io
    http:
      paths: [...]
```

#### Secret Structure
The Kubernetes TLS secret contains:
- `tls.crt`: Full certificate chain (includes domain cert + intermediate CA)
- `tls.key`: Private key corresponding to the certificate

#### NGINX Ingress Behavior
1. **TLS Termination**: NGINX terminates SSL/TLS at the ingress level
2. **Certificate Loading**: Automatically loads certificate from the secret
3. **HTTP Redirect**: Redirects all HTTP traffic to HTTPS
4. **SNI Support**: Serves correct certificate based on hostname

## Certificate Renewal Process

### When to Renew
- **Schedule**: 30 days before expiration (Let's Encrypt certs expire in 90 days)
- **Monitoring**: Check certificate expiration with:
  ```bash
  echo | openssl s_client -servername llmexpert.io -connect llmexpert.io:443 2>/dev/null | openssl x509 -noout -dates
  ```

### Renewal Steps
Follow the exact same process as initial certificate creation:
1. Disable cert-manager
2. Generate new certificate request with acme.sh
3. Update DNS TXT records
4. Complete certificate generation
5. Update Kubernetes secret
6. Restart ingress controller
7. Restore cert-manager

### Automation Considerations
- **Manual Process**: Due to DNS-01 manual mode, this cannot be fully automated
- **Scripting**: Could create a script to automate the kubectl and acme.sh commands
- **DNS API**: Could potentially use Namecheap API for automated DNS updates (future enhancement)

## Troubleshooting

### Common Issues and Solutions

#### 1. DNS Records Not Propagating
**Symptoms**: `dig` doesn't show new TXT records
**Solution**: 
- Wait longer (up to 15 minutes)
- Check Namecheap dashboard to confirm records were saved
- Use different DNS servers for testing: `@8.8.8.8`, `@1.1.1.1`, `@dns1.registrar-servers.com`

#### 2. acme.sh Verification Failure
**Symptoms**: "Incorrect TXT record" error
**Solution**:
- Verify TXT record values exactly match acme.sh output
- Ensure no old TXT records exist
- Check for typos in record values

#### 3. Kubernetes Secret Not Updating
**Symptoms**: Old certificate still showing
**Solution**:
- Verify secret was updated: `kubectl get secret llmexpert-tls -n rag-widget -o yaml`
- Restart ingress controller: `kubectl rollout restart deployment ingress-nginx-controller -n ingress-nginx`

#### 4. Certificate Path Issues
**Symptoms**: "No such file" errors
**Solution**:
- Check acme.sh certificate location: `ls -la ~/.acme.sh/llmexpert.io_ecc/`
- Verify file permissions and ownership

### Emergency Procedures

#### If Certificate Expires
1. **Immediate**: Site will show certificate warnings
2. **Response**: Follow the renewal process immediately
3. **Timeline**: Process takes 15-30 minutes total

#### If acme.sh is Corrupted
1. **Backup**: Certificate files should still exist in `~/.acme.sh/llmexpert.io_ecc/`
2. **Reinstall**: `curl https://get.acme.sh | sh`
3. **Restore**: Manual certificate creation process

## Best Practices

### Security
- **Private Key Protection**: Never share or commit private key files
- **DNS Access**: Limit access to Namecheap DNS management
- **Server Access**: Restrict SSH access to production server

### Monitoring
- **Certificate Expiration**: Set calendar reminder 30 days before expiration
- **Site Monitoring**: Regular HTTPS checks to ensure certificate is working
- **Log Monitoring**: Watch for certificate-related errors in application logs

### Documentation
- **Record Changes**: Document each certificate renewal in CHANGELOG.md
- **Process Updates**: Update this guide if process changes
- **Incident Response**: Document any issues encountered and solutions

## Historical Record

### Successful Renewals
- **2025-08-07**: Initial implementation using this process
- **2025-12-04**: Certificate renewal using this documented process

### Lessons Learned
1. **cert-manager Interference**: Always disable cert-manager during manual process
2. **DNS Propagation**: Allow sufficient time for DNS changes
3. **Record Cleanup**: Always delete old TXT records before adding new ones
4. **Process Documentation**: This exact process must be followed without deviations

## Conclusion

This SSL certificate management process is specifically tailored for our production environment with ISP port 80 blocking. While it requires manual intervention, it is reliable and proven to work consistently.

**Key Principles**:
- **Use only acme.sh with manual DNS-01** - no exceptions
- **Follow this exact process** - do not attempt alternatives
- **Document all changes** - maintain historical record
- **Plan renewals in advance** - don't wait until expiration

For questions or issues, refer to this document first, then check the CHANGELOG.md for historical context.