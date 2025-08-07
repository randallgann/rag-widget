# Kubernetes Ingress and SSL Certificate Learning Guide

## Introduction

This guide explains the Kubernetes concepts and patterns we used while setting up HTTPS ingress for your application, focusing on the differences between cloud and on-premise deployments.

## Table of Contents

1. [Understanding Kubernetes Services](#understanding-kubernetes-services)
2. [LoadBalancer vs NodePort](#loadbalancer-vs-nodeport)
3. [Ingress Controllers](#ingress-controllers)
4. [Certificate Management with cert-manager](#certificate-management-with-cert-manager)
5. [Our Implementation Journey](#our-implementation-journey)
6. [Key Kubernetes Resources](#key-kubernetes-resources)
7. [Common Patterns and Best Practices](#common-patterns-and-best-practices)

## Understanding Kubernetes Services

### What is a Service?

A Kubernetes Service is an abstraction that defines a logical set of Pods and a policy to access them. Services enable loose coupling between microservices.

### Service Types

```yaml
apiVersion: v1
kind: Service
metadata:
  name: my-service
spec:
  type: ClusterIP | NodePort | LoadBalancer | ExternalName
  selector:
    app: my-app
  ports:
    - port: 80
      targetPort: 8080
```

#### 1. ClusterIP (Default)
- **Purpose**: Internal cluster communication only
- **Access**: Only from within the cluster
- **Use case**: Microservice-to-microservice communication

```yaml
spec:
  type: ClusterIP
  ports:
    - port: 80
      targetPort: 8080
```

#### 2. NodePort
- **Purpose**: Expose service on each node's IP at a static port
- **Access**: `<NodeIP>:<NodePort>`
- **Port range**: 30000-32767 (default)
- **Use case**: Development, on-premise deployments

```yaml
spec:
  type: NodePort
  ports:
    - port: 80
      targetPort: 8080
      nodePort: 30080  # Optional, auto-assigned if not specified
```

#### 3. LoadBalancer
- **Purpose**: Expose service externally using cloud provider's load balancer
- **Access**: External IP provided by cloud provider
- **Use case**: Production cloud deployments

```yaml
spec:
  type: LoadBalancer
  ports:
    - port: 80
      targetPort: 8080
```

## LoadBalancer vs NodePort

### LoadBalancer Service Type

**How it works in the cloud:**
```
Internet → Cloud Load Balancer (External IP) → Kubernetes Nodes → Pods
```

**Advantages:**
- Automatic external IP assignment
- Cloud provider handles load balancing
- Built-in health checks
- SSL termination at load balancer (optional)

**Limitations:**
- Only works with cloud providers (AWS, GCP, Azure)
- Costs money (cloud load balancer charges)
- On bare metal, external IP stays `<pending>`

### NodePort Service Type

**How it works:**
```
Internet → Router → Node IP:NodePort → Kubernetes Service → Pods
```

**What we implemented:**
```bash
# Changed ingress-nginx service to NodePort
kubectl patch svc ingress-nginx-controller -n ingress-nginx --type='json' -p='[
  {"op": "replace", "path": "/spec/type", "value": "NodePort"},
  {"op": "replace", "path": "/spec/ports/0/nodePort", "value": 30080},
  {"op": "replace", "path": "/spec/ports/1/nodePort", "value": 30443}
]'
```

**Router configuration:**
```
External Port 80  → Internal 192.168.4.85:30080
External Port 443 → Internal 192.168.4.85:30443
```

**Advantages:**
- Works on any infrastructure (bare metal, VMs)
- No cloud provider required
- Direct node access

**Limitations:**
- Must manage port forwarding manually
- Limited port range (30000-32767)
- Must know node IPs

## Ingress Controllers

### What is an Ingress?

Ingress manages external access to services in a cluster, typically HTTP/HTTPS. It provides:
- Load balancing
- SSL termination
- Name-based virtual hosting

### NGINX Ingress Controller

We used NGINX Ingress Controller, which acts as a reverse proxy and load balancer.

**Our Ingress Configuration:**
```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: rag-widget-ingress
  annotations:
    kubernetes.io/ingress.class: "nginx"
    cert-manager.io/cluster-issuer: "letsencrypt-prod"
    nginx.ingress.kubernetes.io/ssl-redirect: "true"
spec:
  tls:
  - hosts:
    - llmexpert.io
    - www.llmexpert.io
    secretName: llmexpert-tls
  rules:
  - host: llmexpert.io
    http:
      paths:
      - path: /
        pathType: Prefix
        backend:
          service:
            name: frontend
            port:
              number: 3003
```

### How Ingress Works with Services

```
Internet Request → Ingress Controller (NodePort) → Ingress Rules → Backend Services → Pods

llmexpert.io:443 → NGINX (30443) → Check Ingress Rules → Route to frontend:3003 → Frontend Pods
```

## Certificate Management with cert-manager

### What is cert-manager?

cert-manager is a Kubernetes addon that automates the management and issuance of TLS certificates from various Certificate Authorities (CAs).

### Key Components

#### 1. ClusterIssuer
Defines how certificates should be obtained:

```yaml
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: letsencrypt-prod
spec:
  acme:
    server: https://acme-v02.api.letsencrypt.org/directory
    email: your-email@example.com
    privateKeySecretRef:
      name: letsencrypt-prod
    solvers:
    - http01:
        ingress:
          class: nginx
```

**ClusterIssuer vs Issuer:**
- **Issuer**: Namespace-scoped, can only issue certificates in its namespace
- **ClusterIssuer**: Cluster-scoped, can issue certificates in any namespace

#### 2. Certificate Resource

Describes the desired certificate:

```yaml
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: llmexpert-tls
  namespace: rag-widget
spec:
  secretName: llmexpert-tls
  issuerRef:
    name: letsencrypt-prod
    kind: ClusterIssuer
  dnsNames:
  - llmexpert.io
  - www.llmexpert.io
```

#### 3. Certificate Lifecycle

```
Ingress Created → cert-manager detects TLS → Creates Certificate → Creates Order → 
Creates Challenge → Validates Domain → Issues Certificate → Stores in Secret
```

### ACME Challenges

#### HTTP-01 Challenge (Failed for us)
```
Let's Encrypt → HTTP GET → yourdomain.com/.well-known/acme-challenge/TOKEN
                              ↑
                        ISP BLOCKS PORT 80
```

**Resources created:**
```bash
kubectl get challenges -n rag-widget
kubectl get orders -n rag-widget
kubectl get certificaterequests -n rag-widget
```

#### DNS-01 Challenge (Our solution)
```
Let's Encrypt → DNS Query → _acme-challenge.yourdomain.com TXT record
                                ↑
                          No port restrictions!
```

### Challenge Resource

When cert-manager requests a certificate, it creates a Challenge:

```yaml
apiVersion: acme.cert-manager.io/v1
kind: Challenge
metadata:
  name: llmexpert-tls-1-32809514-414137365
spec:
  authorizationURL: https://acme-v02.api.letsencrypt.org/acme/authz/...
  dnsName: llmexpert.io
  type: DNS-01
  solver:
    dns01:
      webhook:
        groupName: acme.namecheap.com
        solverName: namecheap
```

**Challenge States:**
- `pending`: Waiting for validation
- `processing`: Validation in progress
- `valid`: Successfully validated
- `invalid`: Validation failed

## Our Implementation Journey

### 1. Initial Setup (Cloud Pattern)
```bash
# Default NGINX Ingress expects LoadBalancer
kubectl apply -f ingress-nginx-controller.yaml

# Service stays pending on bare metal
kubectl get svc -n ingress-nginx
# NAME                       TYPE           EXTERNAL-IP   
# ingress-nginx-controller   LoadBalancer   <pending>
```

### 2. Adaptation for On-Premise (NodePort)
```bash
# Change to NodePort
kubectl patch svc ingress-nginx-controller -n ingress-nginx \
  --type='json' -p='[{"op": "replace", "path": "/spec/type", "value": "NodePort"}]'

# Result
# NAME                       TYPE       EXTERNAL-IP   PORT(S)
# ingress-nginx-controller   NodePort   <none>        80:30080/TCP,443:30443/TCP
```

### 3. Certificate Automation Attempt
```bash
# cert-manager with HTTP-01
kubectl apply -f letsencrypt-prod-issuer.yaml

# Failed due to ISP blocking
kubectl describe challenge
# Error: Timeout during connect (likely firewall problem)
```

### 4. Manual Certificate Solution
```bash
# Manual DNS-01 with acme.sh
acme.sh --issue --dns -d llmexpert.io

# Create Kubernetes secret
kubectl create secret tls llmexpert-tls \
  --cert=fullchain.cer --key=domain.key -n rag-widget
```

## Key Kubernetes Resources

### Viewing Certificate Status

```bash
# List all certificates
kubectl get certificates -A

# Detailed certificate info
kubectl describe certificate llmexpert-tls -n rag-widget

# View the actual secret
kubectl get secret llmexpert-tls -n rag-widget -o yaml
```

### Certificate Secret Structure

```yaml
apiVersion: v1
kind: Secret
type: kubernetes.io/tls
metadata:
  name: llmexpert-tls
  namespace: rag-widget
data:
  tls.crt: LS0tLS1CRUdJTi... # base64 encoded certificate
  tls.key: LS0tLS1CRUdJTi... # base64 encoded private key
```

### Debugging Commands

```bash
# Check cert-manager logs
kubectl logs -n cert-manager deployment/cert-manager

# View all cert-manager resources
kubectl get certificates,certificaterequests,orders,challenges -A

# Check ingress status
kubectl describe ingress -n rag-widget

# Test certificate
openssl s_client -connect llmexpert.io:443 -servername llmexpert.io
```

## Common Patterns and Best Practices

### 1. Cloud vs On-Premise Patterns

**Cloud Pattern:**
```yaml
# Automatic everything
Service: LoadBalancer → External IP → cert-manager HTTP-01 → Done
```

**On-Premise Pattern:**
```yaml
# Manual configuration required
Service: NodePort → Router Config → DNS-01 or Manual Cert → Done
```

### 2. Service Exposure Strategies

#### For Development
- Use NodePort with port-forward
- Self-signed certificates
- Local DNS entries (/etc/hosts)

#### For Production Cloud
- LoadBalancer service
- cert-manager with HTTP-01
- Cloud DNS integration

#### For Production On-Premise
- NodePort with router/firewall rules
- DNS-01 challenges or manual certificates
- Consider MetalLB for LoadBalancer-like experience

### 3. Certificate Management Strategies

#### Automated (cert-manager)
**Pros:**
- Automatic renewal
- Kubernetes-native
- Multiple issuer support

**Cons:**
- Complex troubleshooting
- Webhook dependencies
- Silent failures possible

#### Manual (acme.sh, certbot)
**Pros:**
- Direct control
- Clear error messages
- Works everywhere

**Cons:**
- Manual renewal needed
- Outside Kubernetes management
- Requires cron jobs

### 4. Ingress Patterns

#### Single Ingress
```yaml
# One ingress for all services
spec:
  rules:
  - host: app.com
    paths:
    - path: /api
      backend: api-service
    - path: /
      backend: frontend
```

#### Multiple Ingresses
```yaml
# Separate ingress per service/domain
# Useful for different TLS requirements
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: api-ingress
spec:
  tls:
  - hosts: [api.app.com]
  rules:
  - host: api.app.com
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: frontend-ingress
spec:
  tls:
  - hosts: [app.com]
  rules:
  - host: app.com
```

## Lessons Learned

### 1. Service Type Selection
- **Start with your infrastructure**: Cloud → LoadBalancer, Bare Metal → NodePort
- **Consider costs**: LoadBalancers cost money in cloud
- **Plan for growth**: NodePort has port limitations

### 2. Certificate Automation
- **Test your challenge method first**: Can Let's Encrypt reach you?
- **Have a manual backup plan**: Automation can fail
- **Monitor expiration**: Set up alerts

### 3. Ingress Design
- **Keep it simple**: Start with one ingress
- **Use annotations wisely**: They control NGINX behavior
- **Test configuration**: `nginx -t` in the controller pod

### 4. Troubleshooting Order
1. **Service accessibility**: Can you reach the NodePort?
2. **Ingress rules**: Is traffic routing correctly?
3. **Certificate validity**: Is TLS working?
4. **Application health**: Are your pods running?

## Conclusion

Kubernetes provides flexible patterns for exposing services, but the "right" approach depends on your infrastructure:

- **Cloud environments**: Use LoadBalancer services and HTTP-01 challenges
- **On-premise/bare metal**: Use NodePort with router configuration and DNS-01 challenges
- **Development**: Use port-forward or NodePort with self-signed certificates

Understanding these patterns helps you:
- Choose the right service type for your environment
- Troubleshoot connection issues systematically
- Implement proper certificate management
- Design scalable ingress architectures

The journey from "it works in the cloud" to "it works on my server" taught us valuable lessons about Kubernetes networking, service exposure, and certificate management that apply to any deployment scenario.