# Minikube Deployment Guide

This guide provides step-by-step instructions for deploying the RAG Widget application with YouTube Video Transcription service on Minikube for local development and testing.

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

The application uses a consolidated secrets template for easier management in non-production environments.

### 1. Set up GCP Resources (New for Transcription Service)

First, set up the required GCP resources for the transcription service:

```bash
cd /home/rgann/rag-widget
bash scripts/setup-gcp-transcription-resources.sh
```

This creates:
- Pub/Sub topics and subscriptions for video processing
- Cloud Storage buckets for transcripts and temporary files
- Service account with proper IAM roles

### 2. Configure Consolidated Secrets Template

The new deployment uses a consolidated secrets template that includes all required secrets:

```bash
cd /home/rgann/rag-widget
cp kubernetes/secrets-template.yml kubernetes/secrets-configured.yml
```

### 3. Update Secret Values

Edit `kubernetes/secrets-configured.yml` and replace the placeholder values:

**Required Values to Replace:**
- `REPLACE_WITH_BASE64_ENCODED_AUTH0_DOMAIN` - Your Auth0 tenant domain
- `REPLACE_WITH_BASE64_ENCODED_AUTH0_CLIENT_ID` - Auth0 application client ID
- `REPLACE_WITH_BASE64_ENCODED_AUTH0_CLIENT_SECRET` - Auth0 application client secret
- `REPLACE_WITH_BASE64_ENCODED_AUTH0_AUDIENCE` - Auth0 API audience
- `REPLACE_WITH_BASE64_ENCODED_32_BYTE_SESSION_KEY` - Generate: `openssl rand -hex 32 | base64`
- `REPLACE_WITH_BASE64_ENCODED_YOUTUBE_API_KEY` - YouTube Data API v3 key
- `REPLACE_WITH_BASE64_ENCODED_REPLICATE_API_TOKEN` - Replicate API token for transcription
- `REPLACE_WITH_BASE64_ENCODED_GCP_SERVICE_ACCOUNT_KEY` - GCP service account JSON (base64 encoded)
- `REPLACE_WITH_BASE64_ENCODED_STRIPE_SECRET_KEY` - Stripe test secret key (sk_test_...)
- `REPLACE_WITH_BASE64_ENCODED_STRIPE_WEBHOOK_SECRET` - Stripe webhook signing secret

**Base64 Encoding Helper:**
```bash
# For single values:
echo -n "your-value" | base64

# For JSON files (like GCP service account):
cat service-account-key.json | base64 -w 0
```

### 4. Apply All Secrets

Apply the configured secrets template:

```bash
kubectl apply -f kubernetes/secrets-configured.yml
```

This single command creates all required secrets:
- `auth0-secret` - Authentication configuration
- `postgres-secret` - Database credentials (defaults included)
- `api-keys-secret` - YouTube API key
- `transcription-secrets` - Replicate API token
- `gcp-secrets` - GCP service account key
- `stripe-secret` - Stripe payment processing credentials
- `chat-copilot-secret` - Chat service API key (if needed)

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
docker build -t rag-widget-frontend:latest -f /home/rgann/test-landing-page/Dockerfile /home/rgann/test-landing-page

# Build transcription service image (optimized build)
cd /home/rgann/youtube-video-transcriptor
docker build -t youtube-video-transcriptor:optimized -f Dockerfile.optimized .

# Build chat-copilot image
docker build -t chat-copilot-webapi:latest -f /home/rgann/chat-copilot/docker/webapi/Dockerfile /home/rgann/chat-copilot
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

2. **Apply the Kubernetes manifests for each component**:

```bash
kubectl apply -f kubernetes/postgres.yml
kubectl apply -f kubernetes/api-service.yml
kubectl apply -f kubernetes/frontend.yml
kubectl apply -f kubernetes/chat-copilot-secret.yml
kubectl apply -f kubernetes/chat-copilot-webapi.yml
kubectl apply -f kubernetes/qdrant.yml
kubectl apply -f kubernetes/gcp-config-transcription-only.yml
kubectl apply -f kubernetes/youtube-video-transcriptor.yml
kubectl apply -f kubernetes/ingress.yml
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

With hosts entry:
- Main Application: http://rag-widget.local/
- API Service: http://rag-widget.local/api
- Chat Service: http://rag-widget.local/chat

With Minikube IP directly:
- Main Application: http://<minikube-ip>/
- API Service: http://<minikube-ip>/api
- Chat Service: http://<minikube-ip>/chat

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

3. Access the application at http://rag-widget.local

Without the tunnel, you will experience connection timeouts when trying to access the Minikube IP directly from WSL.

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
   - **Missing Replicate Token**: Ensure the transcription-secrets secret contains a valid Replicate API token
   - **GCP Permission Errors**: Verify the service account has Pub/Sub and Cloud Storage permissions
   - **Image Size Issues**: The optimized image should be ~971MB, not 6+ GB
   - **Resource Limits**: Transcription requires 2-4GB RAM and temporary storage for video processing

## Cleaning Up

To stop the application and clean up resources:

1. Stop the Minikube tunnel (Ctrl+C in the tunnel terminal)
2. Delete all resources:

```bash
kubectl delete -f kubernetes/frontend.yml
kubectl delete -f kubernetes/api-service.yml
kubectl delete -f kubernetes/chat-copilot-webapi.yml
kubectl delete -f kubernetes/postgres.yml
kubectl delete -f kubernetes/qdrant.yml
kubectl delete -f kubernetes/youtube-video-transcriptor.yml
kubectl delete -f kubernetes/gcp-config-transcription-only.yml
kubectl delete -f kubernetes/secrets-configured.yml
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