# Widget Demo App

A standalone React application that demonstrates the RAG Widget (`@rag-widget/chat-widget`) installation experience. Use this app to test widget functionality against your minikube cluster or Cloud Run deployment.

## Quick Start

### Local Development

1. **Build the widget package first:**
   ```bash
   cd ../widget
   npm install
   npm run build
   cd ../widget-demo-app
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```

3. **Configure environment variables:**
   Create a `.env.local` file:
   ```env
   VITE_API_URL=https://rag-widget.local
   VITE_WIDGET_ID=your-widget-id
   VITE_API_KEY=your-api-key
   VITE_ENVIRONMENT=development
   ```

4. **Start the development server:**
   ```bash
   npm run dev
   ```

   Open http://localhost:3003 in your browser.

### Docker

**Build the image** (from the rag-widget root directory):
```bash
docker build -f widget-demo-app/Dockerfile -t widget-demo-app:latest .
```

**Run locally:**
```bash
docker run -p 8080:8080 \
  -e VITE_API_URL=https://rag-widget.local \
  -e VITE_WIDGET_ID=your-widget-id \
  -e VITE_API_KEY=your-api-key \
  -e ENVIRONMENT=development \
  widget-demo-app:latest
```

Open http://localhost:8080 in your browser.

### Minikube Deployment

1. **Build the image in minikube's Docker:**
   ```bash
   eval $(minikube docker-env)
   docker build -f widget-demo-app/Dockerfile -t widget-demo-app:latest .
   ```

2. **Update the ConfigMap** with your widget credentials:
   ```bash
   kubectl edit configmap widget-demo-config
   ```

3. **Deploy:**
   ```bash
   kubectl apply -f widget-demo-app/kubernetes/
   ```

4. **Add host entry** (if using separate ingress):
   ```bash
   echo "$(minikube ip) widget-demo.local" | sudo tee -a /etc/hosts
   ```

5. **Access:** https://widget-demo.local

### Cloud Run Deployment

```bash
# Set your GCP project
export PROJECT_ID=your-gcp-project
export REGION=us-central1

# Build and push
gcloud builds submit \
  --tag gcr.io/$PROJECT_ID/widget-demo-app:latest \
  .

# Deploy
gcloud run deploy widget-demo-app \
  --image gcr.io/$PROJECT_ID/widget-demo-app:latest \
  --platform managed \
  --region $REGION \
  --port 8080 \
  --allow-unauthenticated \
  --set-env-vars="VITE_API_URL=https://your-api-url,VITE_WIDGET_ID=your-widget-id,VITE_API_KEY=your-api-key,ENVIRONMENT=production"
```

## Configuration

| Variable | Description | Default |
|----------|-------------|---------|
| `VITE_API_URL` | RAG Widget API base URL | `http://localhost:3001` |
| `VITE_WIDGET_ID` | Widget ID from your dashboard | `demo-widget` |
| `VITE_API_KEY` | API key for authentication | *(required)* |
| `VITE_ENVIRONMENT` / `ENVIRONMENT` | Environment indicator | `development` |

## Project Structure

```
widget-demo-app/
├── src/
│   ├── App.tsx           # Main application
│   ├── config.ts         # Runtime configuration
│   ├── main.tsx          # Entry point
│   ├── index.css         # Styles
│   └── vite-env.d.ts     # TypeScript declarations
├── public/
│   ├── config.js         # Local dev config placeholder
│   ├── config.js.template # Runtime config template
│   └── vite.svg          # Favicon
├── kubernetes/           # K8s manifests
│   ├── deployment.yaml
│   ├── service.yaml
│   ├── configmap.yaml
│   └── ingress.yaml
├── index.html            # HTML entry point
├── Dockerfile            # Multi-stage Docker build
├── nginx.conf            # Nginx configuration
├── docker-entrypoint.sh  # Runtime env injection
├── vite.config.ts        # Vite configuration
├── tsconfig.json         # TypeScript configuration
└── package.json          # Dependencies
```

## How It Works

### Runtime Configuration

The app supports both build-time and runtime configuration:

1. **Build-time**: Vite environment variables (`import.meta.env.VITE_*`)
2. **Runtime**: Injected via `window.RUNTIME_ENV` object

In Docker, the `docker-entrypoint.sh` script generates `/config.js` from environment variables at container startup, allowing the same image to be used in different environments.

### Widget vs Dashboard Architecture

The widget and dashboard UI use different communication patterns with the chat-copilot service:

| Aspect | Dashboard UI | Widget |
|--------|--------------|--------|
| **Message delivery** | HTTP POST (fire-and-forget) | HTTP POST (waits for response) |
| **Response delivery** | SignalR WebSocket events | HTTP response body |
| **Response format** | Pre-formatted `message.content` | Raw Semantic Kernel format |
| **Connection type** | Persistent WebSocket | Stateless HTTP |

**Why this matters:**
- The dashboard receives responses through SignalR's `ReceiveMessageUpdate` event, which provides `message.content` directly
- The widget receives the raw HTTP response in Semantic Kernel format: `{ value: "...", variables: [{ key: "input", value: "answer" }] }`
- The widget service must extract answers from `variables.find(v => v.key === 'input')?.value`

### Widget Integration

The app imports `ChatWidget` from `@rag-widget/chat-widget` and renders it with the configured credentials:

```tsx
import { ChatWidget } from '@rag-widget/chat-widget';

<ChatWidget
  apiKey={config.apiKey}
  widgetId={config.widgetId}
  apiBaseUrl={config.apiUrl}
  position="bottom-right"
  primaryColor="#007bff"
/>
```

## Development

### Available Scripts

- `npm run dev` - Start development server
- `npm run build` - Build for production
- `npm run preview` - Preview production build
- `npm run lint` - Run ESLint

### Prerequisites

- Node.js 18+
- The widget package must be built first (`../widget/dist` must exist)
- For minikube: working minikube cluster with API service deployed
- For Cloud Run: GCP project with Cloud Run enabled

## Troubleshooting

### Widget not loading

1. Check browser console for errors
2. Verify API URL is accessible from browser
3. Check API key is valid

### Widget bubble not visible (no errors)

**Problem:** The widget component renders without errors but nothing appears on screen.

**Cause:** The widget CSS is extracted to a separate file and must be imported manually.

**Solution:** Import the widget styles in your app:
```tsx
import { ChatWidget } from '@rag-widget/chat-widget';
import '@rag-widget/chat-widget/dist/styles.css';  // Required!
```

### 403 Forbidden on widget config

**Error:** `Failed to fetch config: 403` or `Widget ID does not match API key`

This occurs when using the widget **name** instead of the widget **UUID**.

**Solution:** Use the widget's UUID, not its human-readable name:
```env
# Wrong - using widget name
VITE_WIDGET_ID="My Widget Name"

# Correct - using widget UUID
VITE_WIDGET_ID=44cd6e27-ba9a-4e8e-b45d-95d2d0c62f53
```

To find your widget's UUID, query the database or check the URL in the dashboard when viewing the widget.

### CORS errors

**Error:** `Access to fetch blocked by CORS policy: No 'Access-Control-Allow-Origin' header`

The widget API endpoints (`/api/v1/widget/*`) are designed for cross-origin requests and should allow any origin. If you see CORS errors:

1. **Ensure API service is updated**: The API service must have permissive CORS configured for widget endpoints. This was added in commit [X] - if running an older version, update and redeploy.

2. **Check the endpoint path**: Only `/api/v1/widget/*` endpoints have permissive CORS. Other API endpoints require the origin to be in the allowlist.

3. **Verify preflight requests**: The browser sends an OPTIONS request first. Check that OPTIONS requests return proper CORS headers.

### React version mismatch errors

**Error:** `Cannot read properties of undefined (reading 'recentlyCreatedOwnerStacks')`

This error occurs when the widget package bundles its own React instance instead of using the host application's React.

**Solution:** Ensure the widget's `rollup.config.mjs` externalizes all React modules:
```javascript
external: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime']
```

Then rebuild the widget: `cd ../widget && npm run build`

### Config not updating in Docker

The `config.js` file is generated at container startup. To change config:
- Stop and restart the container with new env vars, OR
- Rebuild the image with new build args

### Docker entrypoint permission errors

**Error:** `exec /docker-entrypoint.sh: no such file or directory` or permission denied

This usually indicates Windows-style line endings (CRLF) in the entrypoint script.

**Solution:**
```bash
sed -i 's/\r$//' docker-entrypoint.sh
```

### 403 Forbidden on /config.js

**Error:** Nginx returns 403 when fetching `/config.js`

The `envsubst` command may create the file with restrictive permissions.

**Solution:** Ensure `docker-entrypoint.sh` includes:
```bash
chmod 644 /usr/share/nginx/html/config.js
```

### Chat response shows "Microsoft.SemanticKernel.KernelArguments"

**Error:** The widget displays `Microsoft.SemanticKernel.KernelArguments` instead of the actual AI response.

**Cause:** The chat-copilot API returns responses in Semantic Kernel's raw format where the actual answer is nested inside a `variables` array, not in a direct `content` field.

**Response format:**
```json
{
  "value": "Microsoft.SemanticKernel.KernelArguments",
  "variables": [
    {"key": "input", "value": "The actual AI response here..."},
    {"key": "tokenUsage", "value": "{...}"}
  ]
}
```

**Solution:** The widget service must extract the answer from `variables.find(v => v.key === 'input')?.value` instead of `data.value` or `data.content`.

**Why this happens:** The dashboard UI uses SignalR for receiving responses, which formats the content before delivery. The widget uses HTTP-only communication and receives the raw Semantic Kernel response format.

### HTTPS certificate errors in minikube

If using self-signed certificates:
- Accept the certificate warning in browser
- Or install the CA certificate locally using mkcert
