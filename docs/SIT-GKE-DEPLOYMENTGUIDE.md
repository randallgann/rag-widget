# SIT GKE Deployment Guide

## Deployment Status

This document captures the deployment state and operational information for the SIT (System Integration Testing) environment on Google Kubernetes Engine.

## Infrastructure Summary

| Component | Value |
|-----------|-------|
| GKE Cluster | `rag-widget-sit` |
| Zone | `us-central1-a` |
| Project | `rag-widget` |
| Namespace | `rag-widget-sit` |
| LoadBalancer IP | `34.57.112.95` |
| Ingress Host | `sit.llmexpert.io` |

## Running Services

| Service | Status | Port |
|---------|--------|------|
| api-service | Running | 3001 |
| chat-copilot-webapi | Running | 3080 |
| frontend | Running | 3003 |
| postgres | Running | 5432 |
| qdrant | Running | 6333 |
| redis | Running | 6379 |
| youtube-video-transcriptor | Running | 8080 |

## Quick Commands

### Connect to Cluster
```bash
gcloud container clusters get-credentials rag-widget-sit --zone us-central1-a --project rag-widget
```

### Check Pod Status
```bash
kubectl get pods -n rag-widget-sit
```

### View Logs
```bash
# API Service
kubectl logs -f deployment/api-service -n rag-widget-sit

# All services
./scripts/sit/sit-logs.sh all
```

### Check Ingress
```bash
kubectl get ingress -n rag-widget-sit
```

## Post-Deployment Configuration

### 1. Configure DNS

Add an A record pointing to the LoadBalancer IP:

```
sit.llmexpert.io → 34.57.112.95
```

### 2. Update Auth0

Add SIT callback URLs to your Auth0 application:

**Allowed Callback URLs:**
```
https://sit.llmexpert.io/api/auth/callback
```

**Allowed Logout URLs:**
```
https://sit.llmexpert.io
```

**Allowed Web Origins:**
```
https://sit.llmexpert.io
```

### 3. Replace Placeholder Secrets

The deployment uses placeholder secrets. Update them with real values:

```bash
# Auth0 Secret
kubectl delete secret auth0-secret -n rag-widget-sit
kubectl create secret generic auth0-secret \
  --from-literal=AUTH0_DOMAIN=your-tenant.auth0.com \
  --from-literal=AUTH0_CLIENT_ID=your-client-id \
  --from-literal=AUTH0_CLIENT_SECRET=your-client-secret \
  --from-literal=AUTH0_CALLBACK_URL=https://sit.llmexpert.io/api/auth/callback \
  --from-literal=AUTH0_AUDIENCE=your-audience \
  --from-literal=SESSION_KEY=your-32-char-session-key \
  -n rag-widget-sit

# API Keys Secret
kubectl delete secret api-keys-secret -n rag-widget-sit
kubectl create secret generic api-keys-secret \
  --from-literal=YOUTUBE_API_KEY=your-youtube-api-key \
  --from-literal=FIRECRAWL_API_KEY=your-firecrawl-api-key \
  -n rag-widget-sit

# Stripe Secret
kubectl delete secret stripe-secret -n rag-widget-sit
kubectl create secret generic stripe-secret \
  --from-literal=STRIPE_SECRET_KEY=sk_test_xxx \
  --from-literal=STRIPE_WEBHOOK_SECRET=whsec_xxx \
  --from-literal=STRIPE_PUBLISHABLE_KEY=pk_test_xxx \
  --from-literal=STRIPE_PRICE_STARTER_MONTHLY=price_xxx \
  --from-literal=STRIPE_PRICE_PRO_MONTHLY=price_xxx \
  --from-literal=STRIPE_PRICE_BUSINESS_MONTHLY=price_xxx \
  -n rag-widget-sit

# Transcription Secret
kubectl delete secret transcription-secrets -n rag-widget-sit
kubectl create secret generic transcription-secrets \
  --from-literal=replicate-api-token=your-replicate-token \
  -n rag-widget-sit

# Restart deployments to pick up new secrets
kubectl rollout restart deployment -n rag-widget-sit
```

## Testing Without DNS

Use nip.io for automatic DNS resolution:

```
https://34.57.112.95.nip.io
```

Note: This will show certificate warnings due to hostname mismatch.

## TLS Certificates

The environment uses cert-manager with Let's Encrypt staging. Once DNS is configured:

1. The certificate will automatically be issued
2. Check certificate status:
   ```bash
   kubectl get certificate -n rag-widget-sit
   kubectl describe certificate sit-tls-secret -n rag-widget-sit
   ```

For production TLS, update the ClusterIssuer to use the production Let's Encrypt server:
```yaml
server: https://acme-v02.api.letsencrypt.org/directory
```

## Artifact Registry

Images are stored in:
```
us-central1-docker.pkg.dev/rag-widget/sit-images/
```

Available images:
- `api-service:latest`
- `frontend:latest`
- `chat-copilot-webapi:latest`
- `youtube-video-transcriptor:latest`

### Push Updated Images

```bash
# Configure Docker
gcloud auth configure-docker us-central1-docker.pkg.dev --quiet

# Tag and push
docker tag my-image:latest us-central1-docker.pkg.dev/rag-widget/sit-images/my-image:latest
docker push us-central1-docker.pkg.dev/rag-widget/sit-images/my-image:latest

# Restart deployment
kubectl rollout restart deployment/my-deployment -n rag-widget-sit
```

## Database Management

### Connect to PostgreSQL
```bash
kubectl exec -it deployment/postgres -n rag-widget-sit -- psql -U postgres -d youtube_rag
```

### Run Migrations
Migrations run automatically via init container. To manually run:
```bash
kubectl exec -it deployment/api-service -n rag-widget-sit -- npm run db:migrate
```

### Initialize Database Schema
If starting fresh, apply the init.sql:
```bash
kubectl cp database/init.sql rag-widget-sit/$(kubectl get pods -n rag-widget-sit -l app=postgres -o jsonpath='{.items[0].metadata.name}'):/tmp/init.sql
kubectl exec deployment/postgres -n rag-widget-sit -- psql -U postgres -d youtube_rag -f /tmp/init.sql
```

## Troubleshooting

### Pod Issues
```bash
# Describe pod for events
kubectl describe pod <pod-name> -n rag-widget-sit

# Check logs
kubectl logs <pod-name> -n rag-widget-sit

# Check init container logs
kubectl logs <pod-name> -n rag-widget-sit -c <init-container-name>
```

### Common Issues

**ImagePullBackOff:**
- Verify image exists in Artifact Registry
- Check image name/tag in deployment

**CreateContainerConfigError:**
- Usually a missing secret or configmap reference
- Check events: `kubectl get events -n rag-widget-sit`

**Postgres "lost+found" error:**
- PGDATA env variable must point to a subdirectory
- Already configured in SIT overlay

**Init container failing:**
- Check database connectivity
- Verify init.sql has been applied

## Environment Teardown

To completely remove the SIT environment:

```bash
./scripts/sit/sit-down.sh
```

This will:
1. Delete all Kubernetes resources
2. Destroy Terraform-managed infrastructure
3. Clean up GCP resources (buckets, topics, etc.)

## Cost Management

Estimated costs (24/7 operation):
- GKE Control Plane: $0 (zonal free tier)
- Spot VMs (3x e2-standard-4): ~$45/month
- Cloud NAT: ~$5/month
- Persistent Disks: ~$10/month
- Load Balancer: ~$18/month
- Total: ~$80/month

To reduce costs:
- Tear down when not in use
- Use only during work hours (~$25/month)

## Related Documentation

- [SIT Environment Guide](./SITEnvironmentGuide.md) - Full environment setup and architecture
- [CLAUDE.md](../CLAUDE.md) - Development guide and architecture overview
