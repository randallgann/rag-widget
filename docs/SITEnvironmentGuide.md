# SIT Environment Guide

## Overview

The System Integration Testing (SIT) environment is a GKE-based Kubernetes cluster that provides a production-like environment for integration testing. It sits between local Minikube development and production.

```
Local Minikube (Dev) → SIT (GKE) → Production (K3s/Vultr)
```

### Key Features

- **Quick spin-up**: ~15 minutes from command to fully operational
- **Quick teardown**: ~5 minutes for complete cleanup
- **Cost optimized**: Uses Spot VMs for 60-91% cost savings
- **Production-like**: Same architecture as production
- **Isolated**: Separate GCP resources (Pub/Sub topics, Storage buckets)

## Prerequisites

### Required Tools

```bash
# Check all prerequisites
gcloud version      # Google Cloud SDK
terraform version   # Terraform >= 1.5
kubectl version     # Kubernetes CLI
kustomize version   # Kustomize (or use kubectl kustomize)
```

### GCP Authentication

```bash
# Login to GCP
gcloud auth login
gcloud auth application-default login

# Set project
gcloud config set project rag-widget
```

## Quick Start

### Spin Up SIT Environment

```bash
cd /path/to/rag-widget
./scripts/sit/sit-up.sh
```

This will:
1. Create Terraform state bucket (if needed)
2. Provision GKE cluster with Terraform
3. Install NGINX Ingress Controller
4. Install cert-manager for TLS
5. Push Docker images to Artifact Registry
6. Sync secrets from GCP Secret Manager
7. Deploy all Kubernetes resources

### Check Status

```bash
./scripts/sit/sit-status.sh
```

### Tear Down Environment

```bash
./scripts/sit/sit-down.sh
```

## Scripts Reference

| Script | Purpose |
|--------|---------|
| `sit-up.sh` | Full environment spin-up |
| `sit-down.sh` | Complete environment teardown |
| `sit-status.sh` | Health and cost status dashboard |
| `sit-connect.sh` | Configure kubectl for SIT cluster |
| `sit-logs.sh` | Stream logs from services |
| `sit-secrets.sh` | Manage secrets from GCP Secret Manager |
| `bootstrap-terraform-state.sh` | Create Terraform state bucket |

### Script Options

```bash
# Spin-up options
./scripts/sit/sit-up.sh --skip-tf    # Skip Terraform, deploy K8s only
./scripts/sit/sit-up.sh --dry-run    # Show plan without executing

# Teardown options
./scripts/sit/sit-down.sh --force    # Skip confirmation
./scripts/sit/sit-down.sh --k8s-only # Only delete K8s resources

# Status options
./scripts/sit/sit-status.sh --brief  # One-line status
./scripts/sit/sit-status.sh --watch  # Continuous monitoring

# Logs options
./scripts/sit/sit-logs.sh api        # Stream API service logs
./scripts/sit/sit-logs.sh all        # Stream all services
```

## Architecture

### GCP Resources

| Resource | Name | Purpose |
|----------|------|---------|
| GKE Cluster | rag-widget-sit | Kubernetes cluster (zonal, free tier) |
| Node Pool | spot-pool | 1-5 e2-standard-4 Spot VMs |
| VPC | rag-widget-sit-vpc | Isolated network |
| Cloud NAT | rag-widget-sit-nat | Internet egress for private nodes |
| Artifact Registry | sit-images | Docker image storage |

### Pub/Sub Topics (SIT-specific)

- `video-processing-requests-sit`
- `video-processing-progress-sit`
- `video-processing-results-sit`
- `upload-processing-requests-sit`
- `url-processing-requests-sit`

### Cloud Storage Buckets

- `rag-widget-sit-uploads` - Document uploads
- `rag-widget-sit-transcriptions` - Transcription outputs
- `rag-widget-sit-audio-chunks` - Temporary audio chunks

### Kubernetes Resources

All resources are deployed to the `rag-widget-sit` namespace:

- **api-service** - Main API and dashboard
- **frontend** - Landing page
- **postgres** - PostgreSQL database
- **qdrant** - Vector database
- **chat-copilot-webapi** - Semantic kernel service
- **youtube-video-transcriptor** - Video transcription service
- **redis** - Job queue

## Secrets Management

Secrets are stored in GCP Secret Manager and synced to Kubernetes.

### List Required Secrets

```bash
./scripts/sit/sit-secrets.sh list
```

### Sync Secrets

```bash
./scripts/sit/sit-secrets.sh sync
```

### Create Missing Secrets

```bash
# Generate commands to create missing secrets
./scripts/sit/sit-secrets.sh template
```

### Required GCP Secrets

| Secret Name | Description |
|-------------|-------------|
| sit-auth0-domain | Auth0 tenant domain |
| sit-auth0-client-id | Auth0 client ID |
| sit-auth0-client-secret | Auth0 client secret |
| sit-auth0-callback-url | Auth0 callback URL |
| sit-auth0-audience | Auth0 API audience |
| sit-session-key | Session encryption key |
| sit-postgres-user | PostgreSQL username |
| sit-postgres-password | PostgreSQL password |
| sit-stripe-secret-key | Stripe secret key |
| sit-stripe-webhook-secret | Stripe webhook secret |
| sit-stripe-publishable-key | Stripe publishable key |
| sit-youtube-api-key | YouTube Data API key |
| sit-firecrawl-api-key | Firecrawl API key |
| sit-replicate-api-token | Replicate API token |
| sit-gcp-sa-key | GCP service account key JSON |

## DNS and TLS Configuration

### DNS Setup

Add an A record pointing to the SIT LoadBalancer IP:

```
sit.llmexpert.io → <LoadBalancer IP>
```

Get the LoadBalancer IP:
```bash
kubectl get svc -n ingress-nginx ingress-nginx-controller -o jsonpath='{.status.loadBalancer.ingress[0].ip}'
```

### TLS Certificates

cert-manager automatically provisions Let's Encrypt certificates. Check status:

```bash
kubectl get certificate -n rag-widget-sit
kubectl describe certificate sit-tls-secret -n rag-widget-sit
```

### Testing Without DNS

Use nip.io for automatic DNS:
```
https://<LoadBalancer-IP>.nip.io
```

## Auth0 Configuration

Add SIT callback URLs to Auth0:

1. Go to Auth0 Dashboard → Applications → Your App
2. Add to **Allowed Callback URLs**:
   ```
   https://sit.llmexpert.io/api/auth/callback
   ```
3. Add to **Allowed Logout URLs**:
   ```
   https://sit.llmexpert.io
   ```
4. Add to **Allowed Web Origins**:
   ```
   https://sit.llmexpert.io
   ```

## Cost Estimation

### Running Costs (24/7)

| Resource | Cost/Month |
|----------|------------|
| GKE Control Plane (Zonal) | $0 (free tier) |
| Spot VMs (3x e2-standard-4) | ~$45 |
| Cloud NAT | ~$5 |
| Persistent Disks (100GB) | ~$10 |
| Load Balancer | ~$18 |
| Cloud Storage | ~$1 |
| **Total** | **~$80/month** |

### Cost Optimization

- **Use Spot VMs**: 60-91% savings vs on-demand
- **Tear down when not in use**: `./sit-down.sh`
- **Use during work hours only**: ~$25/month (8 hrs/day, weekdays)

### Monitoring Costs

```bash
# Check estimated daily cost
./scripts/sit/sit-status.sh
```

## Troubleshooting

### Common Issues

#### Pods stuck in Pending

Check node pool scaling:
```bash
kubectl describe pod <pod-name> -n rag-widget-sit
kubectl get nodes
```

#### Spot VM Preemption

Pods will be rescheduled automatically. Check events:
```bash
kubectl get events -n rag-widget-sit --sort-by='.lastTimestamp'
```

#### TLS Certificate Not Ready

Check cert-manager logs:
```bash
kubectl logs -n cert-manager -l app=cert-manager
kubectl describe certificate -n rag-widget-sit
```

#### Database Connection Issues

Check PostgreSQL pod:
```bash
kubectl logs deployment/postgres -n rag-widget-sit
kubectl exec -it deployment/postgres -n rag-widget-sit -- psql -U postgres -c '\l'
```

### Debug Commands

```bash
# View all pods
kubectl get pods -n rag-widget-sit

# View pod logs
./scripts/sit/sit-logs.sh api

# Describe a pod
kubectl describe pod <pod-name> -n rag-widget-sit

# Get events
kubectl get events -n rag-widget-sit --sort-by='.lastTimestamp'

# Port forward to a service
kubectl port-forward svc/api-service 3001:3001 -n rag-widget-sit
```

## Terraform Management

### View Current State

```bash
cd terraform/sit
terraform show
```

### Plan Changes

```bash
terraform plan
```

### Apply Changes

```bash
terraform apply
```

### Destroy Only Specific Resources

```bash
terraform destroy -target=google_container_node_pool.spot_pool
```

### State Management

State is stored in GCS: `gs://rag-widget-terraform-state/sit/gke-cluster/`

```bash
# List state files
gsutil ls gs://rag-widget-terraform-state/sit/

# Backup state
gsutil cp gs://rag-widget-terraform-state/sit/gke-cluster/default.tfstate ./backup.tfstate
```

## Directory Structure

```
rag-widget/
├── terraform/
│   └── sit/
│       ├── main.tf           # Main resources
│       ├── variables.tf      # Input variables
│       ├── outputs.tf        # Output values
│       ├── versions.tf       # Provider versions
│       └── terraform.tfvars.example
├── kubernetes/
│   ├── base/
│   │   └── kustomization.yaml
│   └── overlays/
│       └── sit/
│           ├── kustomization.yaml
│           ├── namespace.yaml
│           ├── gcp-config.yaml
│           ├── ingress-sit.yaml
│           └── service-account.yaml
└── scripts/
    └── sit/
        ├── sit-up.sh
        ├── sit-down.sh
        ├── sit-status.sh
        ├── sit-connect.sh
        ├── sit-logs.sh
        ├── sit-secrets.sh
        └── bootstrap-terraform-state.sh
```

## Next Steps After Deployment

1. **Configure DNS**: Point `sit.llmexpert.io` to LoadBalancer IP
2. **Update Auth0**: Add SIT callback URLs
3. **Create Secrets**: Run `./sit-secrets.sh template` and create missing secrets
4. **Test Application**: Visit https://sit.llmexpert.io
5. **Run Integration Tests**: Execute your test suite against SIT
