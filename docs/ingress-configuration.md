# Ingress Configuration Reference

## Overview

This document explains the differences between non-prod and production ingress configurations and why certain routes exist.

## File Organization

| Environment | Files | Notes |
|-------------|-------|-------|
| Non-prod | `kubernetes/ingress.yml` | Main routing |
| Non-prod | `kubernetes/ingress-chat-copilot.yml` | Chat/SignalR routing (separate file) |
| Production | `kubernetes/production/ingress-prod.yml` | All ingress + NetworkPolicy combined |

## Why Chat-Copilot Needs a Separate Ingress

The chat-copilot service requires a **separate Ingress resource** because it needs the `rewrite-target` annotation to strip the `/chat-copilot` prefix from paths:

```yaml
nginx.ingress.kubernetes.io/rewrite-target: /$2
```

**Problem**: You cannot mix routes with `rewrite-target` and routes without it in the same Ingress. The annotation applies to ALL paths in that Ingress.

**Solution**: Create a separate Ingress for chat-copilot with path rewriting enabled.

### Request Flow Example
```
Browser request: GET /chat-copilot/hub/negotiate
                        ↓
Ingress matches: /chat-copilot(/|$)(.*)  → captures "hub/negotiate" as $2
                        ↓
Rewrite-target: /$2 → /hub/negotiate
                        ↓
Chat-copilot receives: GET /hub/negotiate
```

## Production-Only Configuration

### www Subdomain Handling

Production includes routing for `www.llmexpert.io`:

```yaml
- host: www.llmexpert.io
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

**Purpose**: Redirects www traffic to the landing page. Users typing `www.llmexpert.io` get the same experience as `llmexpert.io`.

### NetworkPolicy Resources

Production includes NetworkPolicy resources to restrict pod-to-pod communication:

- `allow-ingress`: Controls traffic to frontend pods
- `allow-backend-ingress`: Controls traffic to backend pods

**Purpose**: Security hardening - limits which pods can communicate in the cluster. Not needed in local development.

## Route Order (Critical)

Routes are evaluated in order. **Specific routes must come before the catch-all `/`**.

### Correct Order
```yaml
paths:
  - path: /api          # Specific routes first
  - path: /dashboard
  - path: /channels
  - path: /widgets
  - path: /settings
  - path: /upload
  - path: /library
  - path: /api-keys
  - path: /user-api-keys
  - path: /js
  - path: /css
  - path: /widget
  - path: /             # Catch-all MUST be last
```

### What Happens If Order Is Wrong

If `/` comes before `/upload`:
1. User navigates to `/upload`
2. Ingress matches `/` first (it's a prefix match)
3. Request goes to landing page (frontend:3003) instead of api-service
4. User sees landing page instead of upload page

## Adding New Routes

When adding a new dashboard route (e.g., `/reports`):

1. **Add to non-prod** `kubernetes/ingress.yml`:
   ```yaml
   - path: /reports
     pathType: Prefix
     backend:
       service:
         name: api-service
         port:
           number: 3001
   ```

2. **Add to production** `kubernetes/production/ingress-prod.yml` in the same position

3. **Add to Express SPA fallback** in `src/app.ts`

4. **Add React route** in `src/views/App.tsx`

See `CLAUDE.md` section "Adding New Pages Checklist" for complete steps.

## Quick Reference: Service Ports

| Service | Port | Purpose |
|---------|------|---------|
| api-service | 3001 | API + Dashboard UI |
| frontend | 3003 | Landing page |
| chat-copilot-webapi | 3080 | SignalR/Chat API |

---

## Follow-Up Action Items

### 1. Consolidate non-prod ingress files

**Current state**: Non-prod has two separate files:
- `kubernetes/ingress.yml`
- `kubernetes/ingress-chat-copilot.yml`

**Recommended**: Combine into a single file with multiple YAML documents (separated by `---`), matching the production pattern:

```yaml
# Single file: kubernetes/dev/ingress-dev.yml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: rag-widget-ingress
  # NO rewrite-target annotation
spec:
  # ... main routes ...
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: rag-widget-chat-copilot-ingress
  annotations:
    nginx.ingress.kubernetes.io/rewrite-target: /$2  # Only applies to this Ingress
spec:
  # ... chat-copilot route ...
```

**Note**: The two Ingress resources must remain separate (cannot be combined into one) because `rewrite-target` applies to all paths in an Ingress. However, they can live in the same file.

### 2. Rename and reorganize to match production convention

**Current structure**:
```
kubernetes/
  ingress.yml
  ingress-chat-copilot.yml
  production/
    ingress-prod.yml
```

**Recommended structure**:
```
kubernetes/
  dev/
    ingress-dev.yml          # Combined main + chat-copilot ingress
  production/
    ingress-prod.yml         # Keep as-is
```

This improves consistency between environments and makes it clearer which files belong to which environment.
