# Qdrant Cloud Access Configuration

## Option 1: Subdomain Approach (Recommended)

### For Cloud Deployments (AWS/GCP/Azure)

1. **DNS Configuration**:
   - Add CNAME record: `qdrant.yourdomain.com` → your load balancer/ingress IP
   - Example for AWS: Point to ELB DNS name
   - Example for GCP: Point to static IP reserved for ingress

2. **Apply the ingress**:
   ```bash
   kubectl apply -f k8s/ingress-qdrant-cloud.yml
   ```

3. **Access Qdrant**:
   - URL: `https://qdrant.yourdomain.com/dashboard`
   - API: `https://qdrant.yourdomain.com/collections`

### Benefits:
- No path rewriting issues
- Works with Qdrant's absolute asset paths
- Clean separation of services
- Easy SSL certificate management with cert-manager

## Option 2: Path-Based with Nginx Proxy

If you must use path-based routing (e.g., `https://yourdomain.com/qdrant`):

1. **Deploy the proxy**:
   ```bash
   kubectl apply -f k8s/qdrant-proxy.yml
   ```

2. **Update your main ingress** to point to `qdrant-proxy` service instead of `qdrant`

3. **Access Qdrant**:
   - URL: `https://yourdomain.com/qdrant/dashboard`

### How it works:
- Nginx proxy sits between ingress and Qdrant
- Strips `/qdrant` prefix before forwarding to Qdrant
- Rewrites HTML responses to fix asset paths

## Option 3: OAuth2 Proxy Integration

For production environments requiring authentication:

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: qdrant-ingress
  annotations:
    nginx.ingress.kubernetes.io/auth-url: "https://yourdomain.com/oauth2/auth"
    nginx.ingress.kubernetes.io/auth-signin: "https://yourdomain.com/oauth2/start?rd=$escaped_request_uri"
spec:
  # ... rest of ingress config
```

## Recommendations by Environment

- **Development (Minikube)**: Use `kubectl port-forward`
- **Staging/Production Cloud**: Use subdomain approach
- **Enterprise with existing domain structure**: Use nginx proxy solution

## Security Considerations

1. **Never expose Qdrant directly without authentication** in production
2. Consider using:
   - OAuth2 proxy for authentication
   - Network policies to restrict access
   - API keys for programmatic access
3. Enable TLS/SSL for all production deployments