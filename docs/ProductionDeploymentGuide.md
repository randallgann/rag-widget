# Production Deployment Guide

This comprehensive guide covers deploying the RAG Widget application to production on either Vultr Cloud infrastructure or a local on-premise server. This guide assumes you are working as a non-root user with sudo privileges.

**Note**: This guide includes instructions for both:
- **Vultr Cloud Deployment**: Using Vultr's cloud infrastructure with block storage
- **Local Server Deployment**: Using an on-premise Ubuntu server (like your business server at 192.168.4.85)

## Table of Contents

1. [Infrastructure Setup](#infrastructure-setup)
2. [Server Configuration](#server-configuration)
3. [Kubernetes Cluster Setup](#kubernetes-cluster-setup)
4. [Application Deployment](#application-deployment)
5. [Post-Deployment Configuration](#post-deployment-configuration)
6. [Monitoring and Maintenance](#monitoring-and-maintenance)
7. [Troubleshooting](#troubleshooting)

## Infrastructure Setup

### 1. Server Specifications

#### Option A: Vultr Cloud Server

**Recommended Configuration for Production:**
- **Instance Type**: Regular Performance
- **vCPUs**: 8
- **RAM**: 16GB
- **Storage**: 320GB NVMe SSD
- **OS**: Ubuntu 22.04 LTS
- **Additional Storage**: 100GB Block Storage for persistent data
- **Estimated Cost**: ~$90/month

#### Option B: Local On-Premise Server

**Recommended Configuration for Production:**
- **CPU**: 8+ cores (Intel/AMD x86_64)
- **RAM**: 16GB minimum (32GB recommended)
- **Storage**: 500GB+ SSD for OS and persistent volumes
- **OS**: Ubuntu 22.04 LTS
- **Network**: Gigabit Ethernet with static IP (e.g., 192.168.4.85)
- **Additional Requirements**: 
  - UPS for power protection
  - Adequate cooling
  - Reliable internet connection with static public IP

### 2. DNS Configuration

Before deployment, configure your DNS:

```bash
# For Vultr Cloud Deployment:
llmexpert.io          A    <VULTR_SERVER_IP>
www.llmexpert.io      A    <VULTR_SERVER_IP>

# For Local Server Deployment:
llmexpert.io          A    <YOUR_PUBLIC_IP>
www.llmexpert.io      A    <YOUR_PUBLIC_IP>

# Optional CNAME for www redirect (for either deployment)
www.llmexpert.io      CNAME llmexpert.io
```

**Note for Local Server**: Ensure your router/firewall is configured to forward ports 80 and 443 to your server's local IP (e.g., 192.168.4.85).

## Server Configuration

### 1. Initial Server Setup

First, create a non-root user if you don't already have one:

```bash
# Connect to your Vultr server as root initially
ssh root@<VULTR_SERVER_IP>

# Create a new user (replace 'deploy' with your preferred username)
adduser rgann

# Add user to sudo group
usermod -aG sudo rgann

# Copy SSH keys to new user (optional but recommended)
rsync --archive --chown=rgann:rgann ~/.ssh /home/rgann

# Exit and reconnect as the new user
exit
ssh rgann@<VULTR_SERVER_IP>
```

Now continue with the setup as the non-root user:

```bash
# Update system
sudo apt update && sudo apt upgrade -y

# Install essential packages
sudo apt install -y curl wget vim ufw fail2ban dos2unix

# Configure firewall
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow ssh
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 6443/tcp  # Kubernetes API
sudo ufw --force enable

# Configure fail2ban
sudo systemctl enable fail2ban
sudo systemctl start fail2ban
```

### 2. Docker Installation

```bash
# Install Docker
curl -fsSL https://get.docker.com -o get-docker.sh
sudo sh get-docker.sh

# Add your user to docker group to run docker without sudo
sudo usermod -aG docker $USER

# Configure Docker daemon
sudo tee /etc/docker/daemon.json <<EOF
{
  "log-driver": "json-file",
  "log-opts": {
    "max-size": "10m",
    "max-file": "3"
  },
  "storage-driver": "overlay2"
}
EOF

sudo systemctl restart docker
sudo systemctl enable docker

# Log out and back in for group changes to take effect
exit
ssh deploy@<VULTR_SERVER_IP>

# Verify docker works without sudo
docker ps
```

### 3. GitHub SSH Authentication Setup

Set up SSH authentication for cloning private repositories:

```bash
# Generate SSH key for the server
ssh-keygen -t ed25519 -C "production-server@llmexpert.io" -f ~/.ssh/id_ed25519 -N ""

# Display the public key
cat ~/.ssh/id_ed25519.pub

# Copy the output above, then add it to your GitHub account:
# 1. Go to https://github.com/settings/keys
# 2. Click "New SSH key"
# 3. Title: "Production Server - Vultr"
# 4. Key type: Authentication key
# 5. Paste the public key
# 6. Click "Add SSH key"

# Test the connection
ssh -T git@github.com
# Should see: "Hi username! You've successfully authenticated..."

# Configure Git to use SSH for GitHub
git config --global url."git@github.com:".insteadOf "https://github.com/"
```

## Kubernetes Cluster Setup

### 1. K3s Installation

```bash
# Install K3s (lightweight Kubernetes)
curl -sfL https://get.k3s.io | INSTALL_K3S_EXEC="--disable traefik" sh -s - --write-kubeconfig-mode 644

# Make k3s kubeconfig accessible to your user
mkdir -p ~/.kube
sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config
sudo chown $(id -u):$(id -g) ~/.kube/config
chmod 600 ~/.kube/config

# Install kubectl (if not already available)
curl -LO "https://dl.k8s.io/release/$(curl -L -s https://dl.k8s.io/release/stable.txt)/bin/linux/amd64/kubectl"
chmod +x kubectl
sudo mv kubectl /usr/local/bin/

# Install Helm package manager
curl https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-3 | bash

# Verify installations
kubectl get nodes
helm version
```

### 2. Install Required Controllers

```bash
# Install NGINX Ingress Controller
kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/controller-v1.8.2/deploy/static/provider/baremetal/deploy.yaml

# Install cert-manager for TLS certificates
kubectl apply -f https://github.com/cert-manager/cert-manager/releases/download/v1.13.3/cert-manager.yaml

# Install metrics-server for HPA
kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml

# Patch metrics-server for self-signed certificates
kubectl patch deployment metrics-server -n kube-system --type='json' -p='[{"op": "add", "path": "/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]'

# Configure NGINX Ingress Controller as LoadBalancer (required for external IP)
kubectl patch svc ingress-nginx-controller -n ingress-nginx -p '{"spec":{"type":"LoadBalancer"}}'
```

### 3. Configure Storage Class

#### For Vultr Cloud Deployment:

If you're deploying on Vultr Cloud with block storage:

```bash
# Create Vultr Block Storage class
cat <<EOF | kubectl apply -f -
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: vultr-block-storage
  annotations:
    storageclass.kubernetes.io/is-default-class: "true"
provisioner: kubernetes.io/no-provisioner
volumeBindingMode: WaitForFirstConsumer
allowVolumeExpansion: true
EOF
```

#### For Local Server Deployment:

If you're deploying on a local server (like your business Ubuntu server), K3s includes a default local storage provisioner:

```bash
# Verify local-path storage class is available (comes with K3s by default)
kubectl get storageclass

# You should see:
# NAME                   PROVISIONER             RECLAIMPOLICY   VOLUMEBINDINGMODE      
# local-path (default)   rancher.io/local-path   Delete          WaitForFirstConsumer   

# If you need to make local-path the default storage class:
kubectl patch storageclass local-path -p '{"metadata": {"annotations":{"storageclass.kubernetes.io/is-default-class":"true"}}}'

# No additional storage configuration needed for local deployments
# K3s will automatically create persistent volumes on the local disk
```

**Note**: For production local server deployments, ensure you have adequate disk space on your server's local storage. The persistent volumes will be created under `/var/lib/rancher/k3s/storage/` by default.

## Application Deployment

### 1. Clone the Repository

First, clone the repository to your server:

```bash
# Navigate to your home directory
cd ~

# Clone the repository using SSH (assumes you completed GitHub SSH setup above)
git clone git@github.com:randallgann/rag-widget.git
git clone git@github.com:randallgann/rag-widget-chat-copilot.git
git clone git@github.com:randallgann/rag-widget-landing-page.git
git clone git@github.com:randallgann/video-processing-service.git
cd rag-widget

# Make sure you're in the project root directory
pwd  # Should show /home/deploy/rag-widget or similar

# If you haven't set up SSH authentication, use HTTPS with a Personal Access Token:
# git clone https://github.com/randallgann/rag-widget.git
# Username: your-github-username
# Password: your-personal-access-token
```

### 2. Prepare Secrets

Create your production secrets file:

```bash
# Copy the template
cp kubernetes/production/secrets-template.yml kubernetes/production/secrets.yml

# Edit the secrets file and replace all placeholder values
# Use base64 encoding for all secret values:
echo -n "your-secret-value" | base64

# Edit the file with your preferred editor
vim kubernetes/production/secrets.yml
```

**Required Secrets:**
- Auth0 configuration (domain, client ID, client secret, audience, session key)
- YouTube API key
- GCP service account key (JSON format)
- Replicate API token
- PostgreSQL passwords

### 3. Container Registry Setup

#### Option A: Using Docker Hub

If you're using Docker Hub with Google authentication, you need an access token:

```bash
# First, create a Docker Hub access token:
# 1. Go to https://hub.docker.com/settings/security
# 2. Click "New Access Token"
# 3. Give it a description (e.g., "rag-widget-production")
# 4. Set permissions to "Read, Write, Delete"
# 5. Generate and copy the token

# Login to Docker Hub
docker login -u your-dockerhub-username
# Username: your-dockerhub-username
# Password: <your-docker-hub-access-token>

# Or login with one command:
echo "YOUR_ACCESS_TOKEN" | docker login -u YOUR_USERNAME --password-stdin
```

#### Option B: Using a Private Registry

```bash
# Login to your private registry
docker login registry.llmexpert.io
# Enter credentials as prompted
```

#### Build and Push Images

```bash
# Update the build script with your registry URL if needed
# Edit scripts/build-production-images.sh to use your registry

# Build and push images
chmod +x scripts/build-production-images.sh
dos2unix scripts/build-production-images.sh
./scripts/build-production-images.sh
```

### 4. Deploy Application

```bash
# Make deployment script executable
chmod +x scripts/production-deploy.sh
dos2unix scripts/production-deploy.sh

# Create the namespace first
kubectl apply -f kubernetes/production/namespace.yml


# Apply secrets
kubectl apply -f kubernetes/production/secrets.yml

# Run the production deployment
./scripts/production-deploy.sh
```

### 5. Verify Deployment

```bash
# Check all pods are running
kubectl get pods -n rag-widget

# Check services
kubectl get services -n rag-widget

# Check ingress
kubectl get ingress -n rag-widget

# Check certificates
kubectl get certificates -n rag-widget
```

## Post-Deployment Configuration

### 1. Update Auth0 Configuration

Update your Auth0 application settings:

```
Allowed Callback URLs: https://llmexpert.io/api/auth/callback
Allowed Logout URLs: https://llmexpert.io
Allowed Web Origins: https://llmexpert.io
```

### 2. Configure GCP Resources

Ensure your GCP project has the required resources:

```bash
# Pub/Sub Topics
gcloud pubsub topics create video-processing-requests
gcloud pubsub topics create video-processing-progress
gcloud pubsub topics create video-processing-results

# Cloud Storage Buckets
gsutil mb gs://rag-widget-transcription-outputs
gsutil mb gs://rag-widget-video-processing-temp
gsutil mb gs://rag-widget-processing-logs
```

### 3. SSL Certificate Verification

```bash
# Check certificate status
kubectl describe certificate llmexpert-tls -n rag-widget

# If certificate isn't issued automatically, check cert-manager logs
kubectl logs -n cert-manager deployment/cert-manager
```

## Monitoring and Maintenance

### 1. Set Up Monitoring

```bash
# Deploy monitoring stack
kubectl apply -f kubernetes/production/monitoring.yml

# Install Prometheus (optional, if not using external monitoring)
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm install prometheus prometheus-community/kube-prometheus-stack -n monitoring --create-namespace
```

### 2. Configure Backups

**Important for Local Server Deployments**: 
If you're using a local server instead of Vultr, you'll need to update the storage class in `backup-restore.yml`:

```bash
# For local deployments, first update the storage class
sed -i 's/storageClassName: vultr-block-storage/storageClassName: local-path/g' kubernetes/production/backup-restore.yml

# Then deploy backup infrastructure
kubectl apply -f kubernetes/production/backup-restore.yml

# Verify backup jobs
kubectl get cronjobs -n rag-widget
```

For Vultr deployments, you can apply the file directly without modifications.

### 3. Regular Maintenance Tasks

**Daily:**
- Check pod status: `kubectl get pods -n rag-widget`
- Review application logs: `kubectl logs -l app=api-service -n rag-widget --tail=100`
- Monitor resource usage: `kubectl top pods -n rag-widget`

**Weekly:**
- Check backup status: `kubectl get jobs -l app=postgres-backup -n rag-widget`
- Review security updates: `sudo apt list --upgradable`
- Monitor disk usage: `df -h`

**Monthly:**
- Update system packages: `sudo apt update && sudo apt upgrade`
- Review and rotate logs
- Performance optimization review

### 4. Scaling Considerations

**Horizontal Scaling:**
```bash
# Scale API service
kubectl scale deployment api-service --replicas=4 -n rag-widget

# Scale frontend
kubectl scale deployment frontend --replicas=3 -n rag-widget
```

**Vertical Scaling:**
```bash
# Update resource limits in manifests and apply
kubectl apply -f kubernetes/production/api-service-prod.yml
```

## SSL Certificate Setup and Troubleshooting

### Dealing with ISP Port 80 Blocking

Many residential ISPs block inbound connections on port 80 to prevent customers from running web servers. This causes Let's Encrypt HTTP-01 challenges to fail. Here's how to diagnose and resolve this issue:

#### Symptoms
- Certificate stuck in `READY = False` state
- Challenge errors showing: "Timeout during connect (likely firewall problem)"
- Port checker tools show port 80 as closed but port 443 as open
- HTTP to HTTPS redirect works but uses self-signed certificate

#### Testing for Port 80 Blocking

```bash
# Test if port 80 is accessible from outside
# From another network (e.g., mobile phone on cellular):
curl http://YOUR_PUBLIC_IP

# Use online port checker
# Go to portchecker.co and test port 80 on your public IP

# Test with alternative port
# In router, forward external port 8080 to internal port 30080
# Then test: http://YOUR_PUBLIC_IP:8080
# If this works but port 80 doesn't, your ISP is blocking port 80
```

#### Solution: Manual DNS-01 Challenge with acme.sh

When port 80 is blocked, use DNS-01 challenge which validates domain ownership through DNS TXT records:

##### Step 1: Install acme.sh

```bash
# Install acme.sh
curl https://get.acme.sh | sh
source ~/.bashrc

# Configure for Let's Encrypt
~/.acme.sh/acme.sh --register-account -m your-email@example.com --server letsencrypt
~/.acme.sh/acme.sh --set-default-ca --server letsencrypt
```

##### Step 2: Generate Certificate Request

```bash
# Request certificate with manual DNS mode
~/.acme.sh/acme.sh --issue --dns -d llmexpert.io -d www.llmexpert.io \
  --yes-I-know-dns-manual-mode-enough-go-ahead-please --server letsencrypt
```

This will output TXT records to add to your DNS.

##### Step 3: Add DNS Records

Add the TXT records to your DNS provider (e.g., Namecheap):

1. Log into your DNS provider
2. Go to DNS management for your domain
3. Add TXT records:
   - Host: `_acme-challenge`
   - Value: `[value provided by acme.sh]`
   - TTL: 300 or Automatic

4. If you have www subdomain, add:
   - Host: `_acme-challenge.www`
   - Value: `[value provided by acme.sh]`

##### Step 4: Verify DNS Propagation

```bash
# Check if records are visible
dig TXT _acme-challenge.yourdomain.com

# Check directly with your DNS provider's nameservers
dig @dns1.registrar-servers.com TXT _acme-challenge.yourdomain.com
```

##### Step 5: Complete Certificate Generation

```bash
# Once DNS records are propagated (5-15 minutes)
~/.acme.sh/acme.sh --renew -d llmexpert.io -d www.llmexpert.io \
  --yes-I-know-dns-manual-mode-enough-go-ahead-please --server letsencrypt
```

##### Step 6: Create Kubernetes Secret

```bash
# Create or update the TLS secret
kubectl create secret tls llmexpert-tls \
  --cert=/home/YOUR_USER/.acme.sh/yourdomain.com_ecc/fullchain.cer \
  --key=/home/YOUR_USER/.acme.sh/yourdomain.com_ecc/yourdomain.com.key \
  -n rag-widget --dry-run=client -o yaml | kubectl apply -f -

# Restart ingress to pick up new certificate
kubectl rollout restart deployment ingress-nginx-controller -n ingress-nginx

# Test HTTPS
curl -I https://yourdomain.com
```

### Alternative Solutions

#### Using Cloudflare (Recommended for ISP Blocking)

If your domain can use Cloudflare's DNS:

1. **Transfer DNS to Cloudflare** (free tier available)
2. **Enable Cloudflare Proxy** - This hides your origin IP and handles SSL
3. **Use Cloudflare Origin Certificates** or continue with cert-manager using Cloudflare DNS-01

#### Using Alternative Ports

Some ISPs only block port 80 but allow other ports:

```bash
# Configure cert-manager to use port 8080 for challenges
# Update router to forward port 8080 to your server
# This requires custom cert-manager configuration
```

## Troubleshooting

### Common Issues and Solutions

#### 1. Pods Stuck in Pending State

```bash
# Check events
kubectl get events -n rag-widget --sort-by=.metadata.creationTimestamp

# Check resource constraints
kubectl describe pod <pod-name> -n rag-widget

# Common causes:
# - Insufficient resources (CPU/memory)
# - Storage class issues
# - Node selector constraints
```

#### 2. TLS Certificate Issues

```bash
# Check certificate status
kubectl describe certificate llmexpert-tls -n rag-widget

# Check cert-manager logs
kubectl logs -n cert-manager deployment/cert-manager

# Check challenge status
kubectl describe challenges -n rag-widget

# Manual certificate troubleshooting
kubectl delete certificate llmexpert-tls -n rag-widget
kubectl apply -f kubernetes/production/ingress-prod.yml
```

#### 3. Application Health Issues

```bash
# Check API service logs
kubectl logs -f deployment/api-service -n rag-widget

# Check database connectivity
kubectl exec -it deployment/postgres -n rag-widget -- psql -U postgres -d youtube_rag -c "SELECT 1;"

# Check Qdrant connectivity
kubectl port-forward svc/qdrant 6333:6333 -n rag-widget &
curl http://localhost:6333/healthz
```

#### 4. Performance Issues

```bash
# Check resource usage
kubectl top pods -n rag-widget

# Check HPA status
kubectl get hpa -n rag-widget

# Check for resource constraints
kubectl describe nodes

# Review application metrics
kubectl port-forward svc/api-service 8080:3001 -n rag-widget &
curl http://localhost:8080/api/metrics
```

### Emergency Procedures

#### 1. Rollback Deployment

```bash
# Check rollout history
kubectl rollout history deployment/api-service -n rag-widget

# Rollback to previous version
kubectl rollout undo deployment/api-service -n rag-widget

# Rollback to specific revision
kubectl rollout undo deployment/api-service --to-revision=2 -n rag-widget
```

#### 2. Database Recovery

```bash
# List available backups
kubectl exec -it deployment/postgres -n rag-widget -- ls -la /backup/

# Restore from backup (see backup-restore.yml for detailed instructions)
kubectl create job postgres-restore-$(date +%s) \
  --from=job/postgres-restore-template -n rag-widget
```

#### 3. Complete System Recovery

```bash
# Redeploy entire application
./scripts/production-deploy.sh

# If DNS is affected, update records and wait for propagation
# If persistent data is lost, restore from backups
```

## Security Considerations

1. **Regular Updates**: Keep the system and all components updated
2. **Access Control**: Use strong passwords and key-based SSH authentication
3. **Network Security**: Configure firewall rules and network policies
4. **Secret Management**: Rotate secrets regularly
5. **Monitoring**: Set up alerting for security events
6. **Backup Security**: Encrypt backups and secure backup storage

## Performance Optimization

1. **Resource Tuning**: Adjust CPU and memory limits based on actual usage
2. **Database Optimization**: Tune PostgreSQL settings for your workload
3. **CDN**: Consider using a CDN for static assets
4. **Caching**: Implement application-level caching where appropriate
5. **Connection Pooling**: Configure database connection pooling

## Additional Non-Root User Considerations

### File Permissions
When working as a non-root user, be aware of file permissions:

```bash
# If you encounter permission issues with volumes or config files
# Example: fixing permissions for a persistent volume
sudo chown -R $(id -u):$(id -g) /path/to/volume

# For k3s related files that need specific permissions
sudo chmod 644 /etc/rancher/k3s/k3s.yaml
```

### Systemd Services
If you need to manage systemd services:

```bash
# Check service status
sudo systemctl status k3s

# Restart services
sudo systemctl restart k3s

# View logs
sudo journalctl -u k3s -f
```

### Docker Registry Credentials
Store Docker credentials securely:

```bash
# Credentials are stored in your home directory
ls -la ~/.docker/config.json

# Ensure proper permissions
chmod 600 ~/.docker/config.json
```

This guide provides a comprehensive foundation for deploying and maintaining your RAG Widget application in production on Vultr Cloud. Remember to adapt the configurations to your specific needs and always test changes in a staging environment first.