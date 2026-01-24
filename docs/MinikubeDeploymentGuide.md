# Minikube Deployment Guide

This guide provides step-by-step instructions for deploying the RAG Widget application with YouTube Video Transcription service on Minikube for local development and testing.

> **📝 Updated Secret Management**: This guide now uses the consolidated secrets approach in `kubernetes/dev/`. The old scattered secret files (auth0-secrets.yml, api-keys-secret.yml, etc.) are deprecated in favor of the single `secrets-applied.yml` file for easier management.

## Application Architecture

The RAG Widget consists of 6 microservices:
1. **Frontend Service** - Marketing/landing page (port 3003)
2. **API Service** - Backend API + Dashboard UI (port 3001)  
3. **Chat Copilot WebAPI** - Semantic kernel service (port 3080)
4. **PostgreSQL** - Primary database (port 5432)
5. **Qdrant** - Vector database (port 6333)
6. **YouTube Video Transcriptor** - Video transcription service (auto-scaling)

## Prerequisites

- [Minikube](https://minikube.sigs.k8s.io/docs/start/) installed
- [kubectl](https://kubernetes.io/docs/tasks/tools/) installed
- [Docker](https://docs.docker.com/get-docker/) installed
- [gcloud CLI](https://cloud.google.com/sdk/docs/install) installed and authenticated
- Access to the project repository
- **New**: Replicate API token for video transcription (get from [Replicate](https://replicate.com/account))

## Starting Minikube

Start Minikube with the Docker driver:

```bash
minikube start
```

If you encounter API server issues or other errors, a complete reset often resolves them:

```bash
minikube delete && minikube start
```

Verify Minikube is running properly:

```bash
minikube status
```

## Setting Up Secrets

The application uses a consolidated secrets approach for easier management in development environments. All secrets are now managed through a single YAML file.

### 1. Set up GCP Resources (Required for Transcription Service)

First, set up the required GCP resources for the transcription service:

```bash
cd /home/rgann/rag-widget

# Step 1: Create base GCP resources (production topics, buckets, service account)
bash scripts/setup-gcp-transcription-resources.sh

# Step 2: Create DEVELOPMENT-specific topics and subscriptions
bash scripts/setup-gcp-dev-subscriptions.sh
```

This creates:
- **Production** Pub/Sub topics: `video-processing-requests`, `video-processing-progress`, `video-processing-results`
- **Development** Pub/Sub topics: `video-processing-requests-dev`, `video-processing-progress-dev`, `video-processing-results-dev`
- Corresponding subscriptions for each environment
- Cloud Storage buckets for transcripts and temporary files
- Service account with proper IAM roles

> **Dev vs Production Isolation**
>
> Development and production use **completely separate** Pub/Sub topics.
> This ensures that actions in dev (processing videos, etc.) do NOT affect production,
> and vice versa. Each environment has its own message queue.
>
> | Environment | Topics | Subscriptions |
> |-------------|--------|---------------|
> | Dev (Minikube) | `*-dev` | `*-dev-sub` |
> | Production | No suffix | `*-sub` |

### 2. Configure Consolidated Secrets

The deployment uses a consolidated secrets structure in the `kubernetes/dev/` directory:

```bash
cd /home/rgann/rag-widget
```

**Two approaches available:**

#### Option A: Use Pre-configured Secrets (Recommended for existing deployments)
If you have an existing deployment with working secrets, use the pre-populated file:

```bash
kubectl apply -f kubernetes/dev/secrets-applied.yml
kubectl apply -f kubernetes/dev/gcp-config.yml
```

#### Option B: Configure From Template (For new deployments)
If setting up from scratch, copy the template and configure:

```bash
cp kubernetes/dev/secrets-template.yml kubernetes/dev/secrets-applied.yml
```

Then edit `kubernetes/dev/secrets-applied.yml` and replace the placeholder values:

**Required Values to Replace:**
- `REPLACE_WITH_BASE64_ENCODED_AUTH0_DOMAIN` - Your Auth0 tenant domain
- `REPLACE_WITH_BASE64_ENCODED_AUTH0_CLIENT_ID` - Auth0 application client ID
- `REPLACE_WITH_BASE64_ENCODED_AUTH0_CLIENT_SECRET` - Auth0 application client secret
- `REPLACE_WITH_BASE64_ENCODED_AUTH0_AUDIENCE` - Auth0 API audience
- `REPLACE_WITH_BASE64_ENCODED_32_BYTE_SESSION_KEY` - Generate: `openssl rand -hex 32 | base64`
- `REPLACE_WITH_BASE64_ENCODED_YOUTUBE_API_KEY` - YouTube Data API v3 key
- `REPLACE_WITH_BASE64_ENCODED_REPLICATE_API_TOKEN` - Replicate API token for transcription
- `REPLACE_WITH_BASE64_ENCODED_GCP_SERVICE_ACCOUNT_KEY` - GCP service account JSON (base64 encoded)
- `REPLACE_WITH_BASE64_ENCODED_STRIPE_PUBLISHABLE_KEY` - Stripe test publishable key (pk_test_...)
- `REPLACE_WITH_BASE64_ENCODED_STRIPE_SECRET_KEY` - Stripe test secret key (sk_test_...)
- `REPLACE_WITH_BASE64_ENCODED_STRIPE_WEBHOOK_SECRET` - Stripe webhook signing secret (whsec_...)

**Base64 Encoding Helper:**
```bash
# For single values:
echo -n "your-value" | base64

# For JSON files (like GCP service account):
cat service-account-key.json | base64 -w 0
```

### 3. Apply Consolidated Secrets and Configuration

Apply the secrets and configuration:

```bash
kubectl apply -f kubernetes/dev/secrets-applied.yml
kubectl apply -f kubernetes/dev/gcp-config.yml
```

This creates all required secrets:
- `auth0-secret` - Authentication configuration (6 keys)
- `postgres-secret` - Database credentials (2 keys)
- `api-keys-secret` - YouTube API key (1 key)
- `transcription-secrets` - Replicate API token (1 key)
- `gcp-secrets` - GCP service account key (1 key)
- `stripe-secret` - Stripe payment processing credentials (3 keys)
- `chat-copilot-secret` - Chat service API key (1 key)

Plus GCP configuration ConfigMap with 17 settings for transcription service.

### 4. Verify Secrets Deployment

Verify all secrets are properly deployed:

```bash
kubectl get secrets
kubectl get configmap gcp-config
```

**Expected Output:**
```
NAME                    TYPE                DATA   AGE
auth0-secret            Opaque              6      1m
postgres-secret         Opaque              2      1m
api-keys-secret         Opaque              1      1m
transcription-secrets   Opaque              1      1m
gcp-secrets             Opaque              1      1m
stripe-secret           Opaque              3      1m
chat-copilot-secret     Opaque              1      1m
```

## Building Docker Images for Minikube

The application consists of several components that need to be built as Docker images inside Minikube's Docker environment:

1. First, connect to Minikube's Docker environment:

```bash
eval $(minikube -p minikube docker-env)
```

2. Build all images using the provided script (may take some time):

```bash
cd /home/rgann/rag-widget
bash scripts/build-minikube-images.sh
```

If the script is interrupted or fails, you can build the images individually:

```bash
# Switch to Minikube's Docker environment
eval $(minikube -p minikube docker-env)

# Build api-service image
docker build -t rag-widget-api-service:latest --build-arg PORT=3001 --build-arg APP_TYPE=api-service -f Dockerfile .

# Build postgres image
docker build -t rag-widget-postgres:latest -f database/Dockerfile database

# Build frontend image (if you have the frontend repository)
docker build -t rag-widget-frontend:latest -f /home/rgann/rag-widget-minikube-cluster/test-landing-page/Dockerfile /home/rgann/rag-widget-minikube-cluster/test-landing-page

# Build transcription service image (optimized build)
cd /home/rgann/rag-widget-minikube-cluster/youtube-video-transcriptor
docker build -t youtube-video-transcriptor:optimized -f Dockerfile.optimized .
cd /home/rgann/rag-widget-minikube-cluster/upload-transcribe-feature  # Return to main directory

# Build chat-copilot image
docker build -t chat-copilot-webapi:latest -f /home/rgann/rag-widget-minikube-cluster/chat-copilot/docker/webapi/Dockerfile /home/rgann/rag-widget-minikube-cluster/chat-copilot
```

3. Verify that the images were successfully built:

```bash
docker images | grep rag-widget
```

## Deploying to Kubernetes

1. **Enable the Ingress addon in Minikube**:

```bash
minikube addons enable ingress
```

2. **Generate TLS Certificate for HTTPS**:

The ingress is configured to use HTTPS with a self-signed certificate. Generate and apply the TLS secret:

```bash
cd /home/rgann/rag-widget/kubernetes
bash generate-tls-cert.sh
kubectl apply -f tls-secret.yaml
```

This creates a self-signed certificate for `rag-widget.local`. When accessing the application, your browser will show a security warning that you'll need to accept.

3. **Apply the Kubernetes manifests for each component**:

> **Important**: The `gcp-config-transcription.yml` file only contains a ConfigMap, NOT secrets.
> All secrets (including `transcription-secrets` with the Replicate API token) are managed in
> `kubernetes/dev/secrets-applied.yml`. Ensure secrets are applied first (from previous step).

```bash
# Core services (secrets should already be applied from previous step)
kubectl apply -f kubernetes/postgres.yml
kubectl apply -f kubernetes/api-service.yml
kubectl apply -f kubernetes/frontend.yml

# Chat and vector services
kubectl apply -f kubernetes/chat-copilot-webapi.yml
kubectl apply -f kubernetes/qdrant.yml

# Transcription service (ConfigMap only - secrets are in secrets-applied.yml)
kubectl apply -f kubernetes/gcp-config-transcription.yml
kubectl apply -f kubernetes/youtube-video-transcriptor.yml

# Networking (both ingress files are required)
kubectl apply -f kubernetes/ingress.yml
kubectl apply -f kubernetes/ingress-chat-copilot.yml
```

Check that all pods are running:

```bash
kubectl get pods
```

You should see all pods with a "Running" status after a few minutes:

```
NAME                                       READY   STATUS    RESTARTS   AGE
api-service-xxxxxxxx-xxxxx                 1/1     Running   0          2m
frontend-xxxxxxxx-xxxxx                    1/1     Running   0          2m
postgres-xxxxxxxx-xxxxx                    1/1     Running   0          2m
chat-copilot-webapi-xxxxx-xxxxx            1/1     Running   0          2m
qdrant-xxxxxxxx-xxxxx                      1/1     Running   0          2m
youtube-video-transcriptor-xxxxx-xxxxx     1/1     Running   0          2m
```

## Accessing the Application

### Method 1: Using the Ingress (Recommended)

1. **Get the Minikube IP**:

```bash
minikube ip
```

2. **Add a hosts entry (optional)**:

```bash
sudo sh -c "echo '$(minikube ip) rag-widget.local' >> /etc/hosts"
```

3. **Access the application**:

> **Note**: The application uses HTTPS with a self-signed certificate. Your browser will show a security warning - click "Advanced" and proceed to accept the certificate.

With hosts entry:
- Main Application: https://rag-widget.local/
- API Service: https://rag-widget.local/api
- Chat Service: https://rag-widget.local/chat

With Minikube IP directly:
- Main Application: https://<minikube-ip>/
- API Service: https://<minikube-ip>/api
- Chat Service: https://<minikube-ip>/chat

### Method 2: Port Forwarding

If you prefer not to use the Ingress or need to directly access services:

```bash
# For API service
kubectl port-forward service/api-service 3001:3001

# For frontend
kubectl port-forward service/frontend 3003:3003

# For chat-copilot-webapi
kubectl port-forward service/chat-copilot-webapi 3080:3080

# For PostgreSQL database (e.g., to connect with pgAdmin)
kubectl port-forward service/postgres 5432:5432

# For Qdrant vector database dashboard
kubectl port-forward service/qdrant 6333:6333

# For YouTube Video Transcriptor service (health/metrics)
kubectl port-forward service/youtube-video-transcriptor 8080:8080
```

Then access:
- Frontend: http://127.0.0.1:3003
- API Service: http://127.0.0.1:3001
- Chat Service: http://127.0.0.1:3080
- PostgreSQL: localhost:5432 (Database: rag_widget, Username: rag_user, Password: check secrets)
- Qdrant Dashboard: http://localhost:6333/dashboard
- Transcription Service Health: http://localhost:8080/health

### Connecting pgAdmin to PostgreSQL

After running the PostgreSQL port-forward command above:

1. Open pgAdmin and create a new server connection
2. Use these connection details:
   - **Host**: `localhost`
   - **Port**: `5432`
   - **Database**: `rag_widget`
   - **Username**: `rag_user`
   - **Password**: (retrieve from Kubernetes secret)

To get the PostgreSQL password:
```bash
kubectl get secret postgres-secret -o jsonpath='{.data.POSTGRES_PASSWORD}' | base64 -d
```

## Troubleshooting

### Image Pull Errors

If pods show "ErrImageNeverPull" or "ImagePullBackOff" status, it means Kubernetes cannot find the required images. Common fixes:

1. Ensure you've built the images in Minikube's Docker environment:

```bash
eval $(minikube -p minikube docker-env)
docker images | grep rag-widget
```

2. Make sure the image names in the Kubernetes manifests match the built images

3. Verify that `imagePullPolicy: Never` is set in the Kubernetes manifests to use local images

### Pod Startup Issues

If pods are not starting properly:

1. Check detailed pod status:

```bash
kubectl describe pod <pod-name>
```

2. View pod logs:

```bash
kubectl logs <pod-name>
```

### Networking Issues

If you cannot access the services:

1. Ensure Minikube tunnel is running
2. Check service status:

```bash
kubectl get services
minikube service list
```

### WSL (Windows Subsystem for Linux) Specific Issues

**IMPORTANT**: If you're running Minikube on WSL, you cannot directly access services using the Minikube IP address due to WSL's network isolation. You MUST use `minikube tunnel`:

1. Start the tunnel in a separate terminal (keep it running):
```bash
sudo minikube tunnel
```

2. Add the hostname to your hosts file:
```bash
echo "127.0.0.1 rag-widget.local" | sudo tee -a /etc/hosts
```

3. Access the application at https://rag-widget.local (accept the self-signed certificate warning)

Without the tunnel, you will experience connection timeouts when trying to access the Minikube IP directly from WSL.

### TLS Certificate Issues

If you see 404 errors or the landing page doesn't load, the TLS certificate secret may be missing:

1. **Check if the TLS secret exists**:
```bash
kubectl get secret rag-widget-tls-secret
```

2. **If the secret is missing, generate and apply it**:
```bash
cd /home/rgann/rag-widget/kubernetes
bash generate-tls-cert.sh
kubectl apply -f tls-secret.yaml
```

3. **Verify the ingress is using the certificate**:
```bash
kubectl describe ingress rag-widget-ingress | grep -A2 "TLS:"
```

You should see:
```
TLS:
  rag-widget-tls-secret terminates rag-widget.local
```

### SignalR/Chat Connection Issues

If you see "405 Method Not Allowed" errors for SignalR negotiate requests to `/chat-copilot/messageRelayHub/negotiate`:

1. **Verify both ingress files are applied**:
```bash
kubectl get ingress
```

You should see TWO ingress resources:
```
NAME                              CLASS   HOSTS              ADDRESS        PORTS     AGE
rag-widget-chat-copilot-ingress   nginx   rag-widget.local   192.168.49.2   80, 443   1m
rag-widget-ingress                nginx   rag-widget.local   192.168.49.2   80, 443   5m
```

2. **If chat-copilot ingress is missing, apply it**:
```bash
kubectl apply -f kubernetes/ingress-chat-copilot.yml
```

3. **Verify the ingress is working**:
```bash
kubectl describe ingress rag-widget-chat-copilot-ingress
```

The `/chat-copilot` path requires a separate ingress with path rewriting to properly route SignalR WebSocket connections to the chat-copilot-webapi service.

### Transcription Service Specific Issues

If the YouTube Video Transcriptor service is not working properly:

1. **Check transcription service logs**:
```bash
kubectl logs -l app=youtube-video-transcriptor
```

2. **Verify Replicate API token**:
```bash
kubectl get secret transcription-secrets -o jsonpath='{.data.replicate-api-token}' | base64 -d
```

3. **Check GCP configuration**:
```bash
kubectl get configmap gcp-config -o yaml
```

4. **Verify GCP service account**:
```bash
kubectl get secret gcp-secrets -o jsonpath='{.data.gcp-sa-key\.json}' | base64 -d | jq .
```

5. **Test Pub/Sub connectivity**:
```bash
# Check if subscription exists
gcloud pubsub subscriptions describe video-processing-requests-sub

# Check if messages are being received
gcloud pubsub subscriptions pull video-processing-requests-sub --limit=1 --auto-ack
```

6. **Common Issues**:
   - **Missing/Invalid Replicate Token**: Ensure `transcription-secrets` contains a valid Replicate API token.
     This secret should come from `kubernetes/dev/secrets-applied.yml`, NOT from `gcp-config-transcription.yml`.
     If you see 401 Unauthorized errors from Replicate, re-apply the secrets:
     ```bash
     kubectl apply -f kubernetes/dev/secrets-applied.yml
     kubectl rollout restart deployment/youtube-video-transcriptor
     ```
   - **GCP Permission Errors**: Verify the service account has Pub/Sub and Cloud Storage permissions
   - **Image Size Issues**: The optimized image should be ~971MB, not 6+ GB
   - **Resource Limits**: Transcription requires 2-4GB RAM and temporary storage for video processing

## Database Schema Changes

Schema changes are managed through versioned SQL migrations. **Do NOT edit `init.sql` directly for schema changes.**

### For Existing Databases (with data you want to keep)

Use the migration system:

```bash
# Check migration status
npm run db:migrate:status

# Run pending migrations
npm run db:migrate
```

Migrations run automatically in Kubernetes via an init container when the API service deploys.

### For Fresh Databases (development reset)

If you need to start completely fresh (losing all data):

```bash
# Delete existing PostgreSQL deployment and persistent storage
kubectl delete -f kubernetes/postgres.yml

# Clean up any orphaned persistent volumes
kubectl get pv | grep postgres
kubectl delete pv <any-released-postgres-volumes>

# Rebuild PostgreSQL image
eval $(minikube docker-env)
docker build -t rag-widget-postgres:latest -f database/Dockerfile database

# Deploy fresh PostgreSQL
kubectl apply -f kubernetes/postgres.yml
kubectl rollout status deployment/postgres --timeout=300s

# Verify tables exist
kubectl exec -it <postgres-pod-name> -- psql -U postgres -d youtube_rag -c "\dt"
```

### Creating New Migrations

See `database/README.md` for full documentation. Quick steps:

1. Create `database/migrations/NNN_description.sql` with idempotent SQL
2. Update `database/init.sql` with the same changes (for new installations)
3. Run `npm run db:migrate`

## Docker Cleanup and Space Management

Regular Docker cleanup is important when frequently rebuilding images, as each rebuild creates dangling images that consume disk space.

```bash
# Check Docker disk usage
docker system df

# View dangling images that can be removed
docker images -f "dangling=true"

# Remove dangling images
docker image prune -f

# Remove unused containers, networks, and build cache
docker system prune -f

# Complete cleanup - removes all unused resources (use with caution)
docker system prune -a -f --volumes
```

## Cleaning Up

To stop the application and clean up resources:

1. Stop the Minikube tunnel (Ctrl+C in the tunnel terminal)
2. Delete all resources:

```bash
# Delete application services
kubectl delete -f kubernetes/frontend.yml
kubectl delete -f kubernetes/api-service.yml
kubectl delete -f kubernetes/chat-copilot-webapi.yml
kubectl delete -f kubernetes/postgres.yml
kubectl delete -f kubernetes/qdrant.yml
kubectl delete -f kubernetes/youtube-video-transcriptor.yml
kubectl delete -f kubernetes/ingress.yml
kubectl delete -f kubernetes/ingress-chat-copilot.yml

# Delete consolidated secrets and configuration
kubectl delete -f kubernetes/dev/secrets-applied.yml
kubectl delete -f kubernetes/dev/gcp-config.yml
```

3. Stop Minikube:

```bash
minikube stop
```

Or completely delete the Minikube cluster:

```bash
minikube delete
```

4. Rollout new image after rebuilding:
```bash
kubectl rollout restart deployment/api-service
```