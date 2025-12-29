# Widget API Service - Test Plan

**Created**: 2025-12-29
**Feature**: Embeddable Widget API Service
**Environment**: Minikube

---

## Overview

This document provides a comprehensive test plan for the Widget API Service implementation. The service allows website owners to embed a chat widget on their websites that queries their curated content channels via API keys.

---

## Current State Summary

| Resource | Status | Details |
|----------|--------|---------|
| Channels | 3 channels | Stanford Online, Mikey and Me, AI News |
| Widgets | 1 test widget | Linked to Stanford Online channel |
| API Keys | 1 test key | `rw_live_aqMiXp0i...` (active) |
| Qdrant Collections | Indexed | `cc-...-stanford-online-default` has content |
| Ingress | Configured | `/api/*`, `/widget/*` routes active |

### Key IDs for Testing

- **Widget ID**: `a1b2c3d4-e5f6-7890-abcd-ef1234567890`
- **Channel ID**: `83588869-dc09-4067-a29c-16b54a73e240` (Stanford Online)
- **User ID**: `00dc8fa4-6755-41f8-ac70-608ca5975c6d`

---

## Prerequisites

Before testing, ensure:

1. Minikube cluster is running with all pods healthy
2. `rag-widget.local` is in `/etc/hosts` pointing to minikube IP
3. You have a valid API key (full key, not just prefix)
4. The channel has indexed content in Qdrant

### Verify Cluster Health

```bash
kubectl get pods
# All pods should be Running

kubectl get ingress
# Should show rag-widget-ingress with address
```

---

## Test Categories

## 1. Dashboard UI Testing (Manual)

### 1.1 Widget Management (`/widgets`)

| Test | Steps | Expected Result |
|------|-------|-----------------|
| View widgets list | Navigate to `https://rag-widget.local/widgets` | Shows existing "Test Widget" |
| Create new widget | Click "Create Widget", fill form, select channel | Widget created, appears in list |
| Edit widget config | Click edit, modify greeting/colors | Changes saved, reflected in embed code |
| Toggle "Powered by" | Edit widget, toggle branding setting | Setting persists |
| View embed code | Click embed code button | Shows both Script tag and React code snippets |
| Delete widget | Click delete, confirm | Widget removed from list |

### 1.2 API Key Management

| Test | Steps | Expected Result |
|------|-------|-----------------|
| View API keys | Navigate to API keys section | Shows existing "Test API Key" |
| Create new key | Click "Create", provide name, select widget | **Key shown ONCE** - copy it! |
| Set allowed domains | Add domains like `example.com`, `*.test.org` | Domains saved to key |
| Set rate limits | Configure requests/min and daily token limits | Limits saved |
| Revoke key | Click revoke button | Key marked inactive |
| Regenerate key | Click regenerate | New key generated, old one invalidated |
| Delete key | Click delete | Key permanently removed |

---

## 2. Public Widget API Testing

**Base URL:** `https://rag-widget.local/api/v1/widget`
**Widget ID:** `a1b2c3d4-e5f6-7890-abcd-ef1234567890`

> **Note**: Replace `YOUR_API_KEY` with your actual full API key in all commands below.

### 2.1 Get Widget Config

```bash
curl -k -X GET \
  "https://rag-widget.local/api/v1/widget/a1b2c3d4-e5f6-7890-abcd-ef1234567890/config" \
  -H "X-API-Key: YOUR_API_KEY"
```

**Expected Response (200):**
```json
{
  "success": true,
  "data": {
    "widgetId": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
    "name": "Test Widget",
    "config": {
      "greeting": "Hello! How can I help you?",
      "placeholder": "Type your question...",
      "theme": "light"
    },
    "branding": {
      "primaryColor": "#007bff",
      "position": "bottom-right"
    },
    "showPoweredBy": true
  }
}
```

### 2.2 One-Shot Query

```bash
curl -k -X POST \
  "https://rag-widget.local/api/v1/widget/a1b2c3d4-e5f6-7890-abcd-ef1234567890/query" \
  -H "X-API-Key: YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"question": "What is machine learning?"}'
```

**Expected Response (200):**
```json
{
  "success": true,
  "data": {
    "answer": "Based on the content...",
    "sources": [...],
    "tokenUsage": {
      "promptTokens": 150,
      "completionTokens": 200
    }
  }
}
```

### 2.3 Create Session

```bash
curl -k -X POST \
  "https://rag-widget.local/api/v1/widget/a1b2c3d4-e5f6-7890-abcd-ef1234567890/sessions" \
  -H "X-API-Key: YOUR_API_KEY"
```

**Expected Response (200):**
```json
{
  "success": true,
  "data": {
    "sessionId": "uuid-session-id-here",
    "expiresAt": "2025-12-29T12:00:00.000Z"
  }
}
```

### 2.4 Send Message in Session (Streaming)

```bash
curl -k -X POST \
  "https://rag-widget.local/api/v1/widget/a1b2c3d4-e5f6-7890-abcd-ef1234567890/sessions/SESSION_ID_HERE/messages" \
  -H "X-API-Key: YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"message": "Tell me about neural networks", "stream": true}' \
  --no-buffer
```

**Expected Response (SSE Stream):**
```
data: {"content": "Neural"}
data: {"content": " networks"}
data: {"content": " are"}
...
data: [DONE]
```

### 2.5 Send Message (Non-Streaming)

```bash
curl -k -X POST \
  "https://rag-widget.local/api/v1/widget/a1b2c3d4-e5f6-7890-abcd-ef1234567890/sessions/SESSION_ID_HERE/messages" \
  -H "X-API-Key: YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"message": "What are the types of neural networks?", "stream": false}'
```

**Expected Response (200):**
```json
{
  "success": true,
  "data": {
    "response": "There are several types of neural networks...",
    "tokenUsage": {...}
  }
}
```

---

## 3. Security Controls Testing

### 3.1 Authentication Tests

| Test | Command | Expected |
|------|---------|----------|
| No API key | `curl -k "https://rag-widget.local/api/v1/widget/WIDGET_ID/config"` | 401 "API key required" |
| Invalid format | `curl -k -H "X-API-Key: invalid" "https://..."` | 401 "Invalid API key format" |
| Wrong key | `curl -k -H "X-API-Key: rw_live_wrongkey123456789012345678901234567890" "https://..."` | 401 "Invalid API key" |
| Revoked key | Use a revoked key | 401 "expired or inactive" |

**Test Commands:**

```bash
# No API key
curl -k -X GET \
  "https://rag-widget.local/api/v1/widget/a1b2c3d4-e5f6-7890-abcd-ef1234567890/config"

# Invalid format
curl -k -X GET \
  "https://rag-widget.local/api/v1/widget/a1b2c3d4-e5f6-7890-abcd-ef1234567890/config" \
  -H "X-API-Key: invalid_key"

# Wrong key (valid format but doesn't exist)
curl -k -X GET \
  "https://rag-widget.local/api/v1/widget/a1b2c3d4-e5f6-7890-abcd-ef1234567890/config" \
  -H "X-API-Key: rw_live_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
```

### 3.2 Domain Whitelisting Tests

First, create an API key with restricted domains through the dashboard (e.g., allowed domains: `example.com`).

```bash
# Test from unauthorized domain - should fail
curl -k -X GET \
  "https://rag-widget.local/api/v1/widget/WIDGET_ID/config" \
  -H "X-API-Key: YOUR_RESTRICTED_KEY" \
  -H "Origin: https://unauthorized.com"
# Expected: 403 "Domain not authorized"

# Test from authorized domain - should succeed
curl -k -X GET \
  "https://rag-widget.local/api/v1/widget/WIDGET_ID/config" \
  -H "X-API-Key: YOUR_RESTRICTED_KEY" \
  -H "Origin: https://example.com"
# Expected: 200 success
```

**Wildcard Domain Testing:**

Create key with allowed domain `*.example.com`:

```bash
# Subdomain - should succeed
curl -k -X GET "https://..." \
  -H "X-API-Key: YOUR_KEY" \
  -H "Origin: https://sub.example.com"
# Expected: 200

# Root domain - should fail (wildcard doesn't match root)
curl -k -X GET "https://..." \
  -H "X-API-Key: YOUR_KEY" \
  -H "Origin: https://example.com"
# Expected: 403
```

### 3.3 Rate Limiting Tests

1. Create an API key with `rateLimitPerMinute: 5`
2. Run rapid requests:

```bash
# Send 6 rapid requests
for i in {1..6}; do
  echo "Request $i:"
  curl -k -s -o /dev/null -w "HTTP %{http_code}\n" \
    "https://rag-widget.local/api/v1/widget/a1b2c3d4-e5f6-7890-abcd-ef1234567890/config" \
    -H "X-API-Key: YOUR_RATE_LIMITED_KEY"
done
```

**Expected:** First 5 requests return `HTTP 200`, 6th returns `HTTP 429`

---

## 4. Widget-Channel Access Control

### 4.1 Widget ID Mismatch

Use an API key for one widget but try to access a different widget:

```bash
curl -k -X GET \
  "https://rag-widget.local/api/v1/widget/DIFFERENT_WIDGET_ID/config" \
  -H "X-API-Key: KEY_FOR_ORIGINAL_WIDGET"
```

**Expected:** 403 or 401 error (API key not associated with requested widget)

### 4.2 Inactive Widget Test

1. Set widget status to `inactive` in database:
```bash
kubectl exec postgres-7c844965ff-bjhzz -- psql -U postgres -d youtube_rag -c \
  "UPDATE widgets SET status = 'inactive' WHERE id = 'WIDGET_ID';"
```

2. Try to query the widget
3. Reset status:
```bash
kubectl exec postgres-7c844965ff-bjhzz -- psql -U postgres -d youtube_rag -c \
  "UPDATE widgets SET status = 'active' WHERE id = 'WIDGET_ID';"
```

**Expected:** Request should fail when widget is inactive

---

## 5. Error Handling Tests

| Scenario | Request | Expected Response |
|----------|---------|-------------------|
| Empty question | `{"question": ""}` | 400 Bad Request |
| Missing question | `{}` | 400 Bad Request |
| Invalid session ID | Random UUID for session | 404 Session not found |
| Invalid widget ID | Non-existent widget UUID | 404 Widget not found |
| Malformed JSON | `{invalid json}` | 400 Bad Request |

**Test Commands:**

```bash
# Empty question
curl -k -X POST \
  "https://rag-widget.local/api/v1/widget/a1b2c3d4-e5f6-7890-abcd-ef1234567890/query" \
  -H "X-API-Key: YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"question": ""}'

# Missing question field
curl -k -X POST \
  "https://rag-widget.local/api/v1/widget/a1b2c3d4-e5f6-7890-abcd-ef1234567890/query" \
  -H "X-API-Key: YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'

# Invalid session ID
curl -k -X POST \
  "https://rag-widget.local/api/v1/widget/a1b2c3d4-e5f6-7890-abcd-ef1234567890/sessions/invalid-session-id/messages" \
  -H "X-API-Key: YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"message": "test"}'

# Invalid widget ID
curl -k -X GET \
  "https://rag-widget.local/api/v1/widget/00000000-0000-0000-0000-000000000000/config" \
  -H "X-API-Key: YOUR_API_KEY"
```

---

## 6. Usage Tracking Verification

After running queries, verify usage is being logged:

```bash
kubectl exec postgres-7c844965ff-bjhzz -- psql -U postgres -d youtube_rag -c \
  "SELECT id, api_key_id, prompt_tokens, completion_tokens, response_time_ms, origin_domain, created_at
   FROM usage_logs ORDER BY created_at DESC LIMIT 10;"
```

**Expected:** New entries appear for each query with:
- Correct `api_key_id`
- Token counts populated
- Response time recorded
- Origin domain (if provided)

---

## 7. Session Management Tests

### 7.1 Session Creation and Persistence

```bash
# Create session
SESSION_RESPONSE=$(curl -k -s -X POST \
  "https://rag-widget.local/api/v1/widget/a1b2c3d4-e5f6-7890-abcd-ef1234567890/sessions" \
  -H "X-API-Key: YOUR_API_KEY")

echo $SESSION_RESPONSE
# Extract session ID and use for subsequent messages
```

### 7.2 Conversation Context

Send multiple messages in the same session and verify context is maintained:

```bash
# First message
curl -k -X POST \
  "https://rag-widget.local/api/v1/widget/WIDGET_ID/sessions/SESSION_ID/messages" \
  -H "X-API-Key: YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"message": "What is deep learning?", "stream": false}'

# Follow-up message (should have context from first)
curl -k -X POST \
  "https://rag-widget.local/api/v1/widget/WIDGET_ID/sessions/SESSION_ID/messages" \
  -H "X-API-Key: YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"message": "How does it differ from traditional ML?", "stream": false}'
```

**Expected:** Second response should reference the context from the first question.

---

## 8. Streaming Response Verification

### 8.1 SSE Format Verification

```bash
curl -k -X POST \
  "https://rag-widget.local/api/v1/widget/a1b2c3d4-e5f6-7890-abcd-ef1234567890/sessions/SESSION_ID/messages" \
  -H "X-API-Key: YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"message": "Explain transformers in AI", "stream": true}' \
  --no-buffer 2>&1 | head -20
```

**Expected Output Format:**
```
data: {"content": "Transformers"}
data: {"content": " are"}
data: {"content": " a"}
data: {"content": " type"}
...
data: [DONE]
```

---

## Quick Reference: Database Queries

### Check Widgets
```bash
kubectl exec postgres-7c844965ff-bjhzz -- psql -U postgres -d youtube_rag -c \
  "SELECT id, name, channel_id, status FROM widgets;"
```

### Check API Keys
```bash
kubectl exec postgres-7c844965ff-bjhzz -- psql -U postgres -d youtube_rag -c \
  "SELECT id, name, key_prefix, widget_id, is_active, allowed_domains FROM api_keys;"
```

### Check Usage Logs
```bash
kubectl exec postgres-7c844965ff-bjhzz -- psql -U postgres -d youtube_rag -c \
  "SELECT * FROM usage_logs ORDER BY created_at DESC LIMIT 5;"
```

### Check Qdrant Collections
```bash
kubectl exec api-service-654b659f94-9522x -- wget -qO- http://qdrant:6333/collections
```

---

## Test Results Tracking

| Test Category | Test Name | Pass/Fail | Notes |
|---------------|-----------|-----------|-------|
| Dashboard UI | Widget list view | | |
| Dashboard UI | Create widget | | |
| Dashboard UI | Edit widget | | |
| Dashboard UI | Delete widget | | |
| Dashboard UI | Create API key | | |
| Dashboard UI | Revoke API key | | |
| Public API | Get config | | |
| Public API | One-shot query | | |
| Public API | Create session | | |
| Public API | Send message (stream) | | |
| Public API | Send message (non-stream) | | |
| Security | No API key | | |
| Security | Invalid API key | | |
| Security | Domain whitelist block | | |
| Security | Domain whitelist allow | | |
| Security | Rate limiting | | |
| Error Handling | Empty question | | |
| Error Handling | Invalid session | | |
| Error Handling | Invalid widget | | |
| Usage Tracking | Logs created | | |

---

## Troubleshooting

### API Service Logs
```bash
kubectl logs -l app=api-service --tail=100 -f
```

### Chat Copilot Logs
```bash
kubectl logs -l app=chat-copilot-webapi --tail=100 -f
```

### Check Ingress Configuration
```bash
kubectl describe ingress rag-widget-ingress
```

### Verify Service Connectivity
```bash
kubectl exec api-service-654b659f94-9522x -- wget -qO- http://chat-copilot-webapi:3080/healthz
```
