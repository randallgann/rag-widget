# SignalR Connection Issue Analysis - Kubernetes Minikube Deployment

## Issue Summary
The RAG Widget application is experiencing SignalR connection failures in the Kubernetes minikube deployment. The browser console shows the error:
```
POST http://localhost:3080/messageRelayHub/negotiate?negotiateVersion=1 net::ERR_CONNECTION_REFUSED
```

This occurs when the api-service attempts to establish a SignalR connection to the chat-copilot-webapi service.

## Root Cause Analysis

### 1. **Hardcoded URL in SignalR Service**
The primary issue is in `/home/rgann/rag-widget/src/services/chat/signalRService.ts` at line 12:
```typescript
this.hubUrl = 'http://localhost:3080/messageRelayHub';
```

This hardcoded URL works in local development but fails in containerized environments where:
- Services communicate via Kubernetes service names, not localhost
- The browser cannot resolve localhost:3080 to the correct service

### 2. **Missing Environment Configuration in Kubernetes**
The Kubernetes deployment manifest (`kubernetes/api-service.yml`) does not include the `KERNEL_API_URL` environment variable, which is present in the Docker-compose configuration:
```yaml
# Docker-compose has:
KERNEL_API_URL: http://chat-copilot-webapi:8080

# Kubernetes deployment is missing this configuration
```

### 3. **Unused Configuration Infrastructure**
The application already has infrastructure for dynamic configuration:
- `src/config/environment.ts` contains `kernelApi.baseUrl` that reads from `KERNEL_API_URL`
- However, the SignalR service doesn't utilize this configuration

### 4. **Architecture Context**
The application architecture involves:
- **api-service**: Serves both API endpoints and the dashboard UI (React frontend)
- **chat-copilot-webapi**: Provides the SignalR hub at `/messageRelayHub`
- **Browser**: Runs the React app which needs to connect to the SignalR hub

In Kubernetes:
- Internal service communication uses service names (e.g., `http://chat-copilot-webapi:8080`)
- Browser-based connections must use the ingress URL or exposed service URLs

## Impact
1. Users cannot use the chat functionality in the Kubernetes deployment
2. The SignalR connection fails immediately, preventing real-time chat updates
3. This breaks a core feature of the application

## Proposed Solution

### Phase 1: Quick Fix (Minimal Changes)
1. **Update SignalR Service to use configuration**:
   - Modify `signalRService.ts` to use the existing configuration infrastructure
   - Change from hardcoded URL to dynamic configuration

2. **Add environment variable to Kubernetes deployment**:
   - Update `kubernetes/api-service.yml` to include `KERNEL_API_URL`
   - For minikube with ingress: Use `https://rag-widget.local/chat-copilot`
   - For direct service access: Use `http://$(minikube ip):30080`

### Phase 2: Proper Solution (Recommended)
1. **Implement browser-aware URL configuration**:
   - Create an API endpoint that returns the appropriate chat-copilot URL based on the request origin
   - Update the frontend to fetch this configuration dynamically
   - This allows the same deployment to work in multiple environments

2. **Update ingress configuration**:
   - Add path routing for chat-copilot-webapi in the ingress
   - Route `/chat-copilot/*` to the chat-copilot-webapi service
   - This provides a consistent URL regardless of deployment type

## Detailed Implementation Steps

### Step 1: Update SignalR Service (Phase 1)
```typescript
// src/services/chat/signalRService.ts
import config from '../../config/environment';

class SignalRService {
  constructor() {
    // Change from:
    // this.hubUrl = 'http://localhost:3080/messageRelayHub';
    
    // To:
    this.hubUrl = `${config.kernelApi.baseUrl}/messageRelayHub`;
  }
}
```

### Step 2: Update Kubernetes Deployment (Phase 1)
```yaml
# kubernetes/api-service.yml
env:
  - name: KERNEL_API_URL
    value: "https://rag-widget.local/chat-copilot"  # For ingress
    # OR for NodePort: value: "http://192.168.x.x:30080"
```

### Step 3: Update Ingress (Phase 2)
```yaml
# kubernetes/ingress-updated.yml
- path: /chat-copilot
  pathType: Prefix
  backend:
    service:
      name: chat-copilot-webapi
      port:
        number: 8080
```

### Step 4: Dynamic Configuration Endpoint (Phase 2)
```typescript
// New endpoint in api-service
app.get('/api/config/chat', (req, res) => {
  const origin = req.headers.origin || req.headers.referer;
  let chatUrl;
  
  if (origin?.includes('rag-widget.local')) {
    chatUrl = 'https://rag-widget.local/chat-copilot';
  } else if (origin?.includes('localhost')) {
    chatUrl = 'http://localhost:3080';
  } else {
    // Default or production URL
    chatUrl = process.env.KERNEL_API_URL || 'http://chat-copilot-webapi:8080';
  }
  
  res.json({ chatApiUrl: chatUrl });
});
```

## Testing Plan
1. **Local Development**: Ensure SignalR still connects to localhost:3080
2. **Docker-compose**: Verify connection to chat-copilot-webapi:8080
3. **Kubernetes**: Test with both ingress and NodePort access methods
4. **Browser Console**: Confirm no connection refused errors
5. **Chat Functionality**: Verify real-time message updates work

## Risk Assessment
- **Low Risk**: Phase 1 changes are minimal and use existing patterns
- **Medium Risk**: Phase 2 requires ingress changes that could affect routing
- **Mitigation**: Test thoroughly in minikube before production deployment

## Alternative Approaches Considered
1. **WebSocket Proxy**: Implement a proxy in api-service - rejected due to added complexity
2. **Direct Browser Config**: Pass URL via window object - rejected as less maintainable
3. **Service Mesh**: Use Istio/Linkerd - rejected as overkill for this issue

## Conclusion
The issue stems from a hardcoded localhost URL that doesn't work in containerized environments. The proposed solution leverages existing configuration infrastructure while providing a path to a more robust, environment-aware solution. Phase 1 can be implemented immediately with minimal risk, while Phase 2 provides a long-term solution for multi-environment deployments.