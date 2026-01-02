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
3. Ensure CORS is configured on API service
4. Check API key is valid

### Config not updating in Docker

The `config.js` file is generated at container startup. To change config:
- Stop and restart the container with new env vars, OR
- Rebuild the image with new build args

### HTTPS certificate errors in minikube

If using self-signed certificates:
- Accept the certificate warning in browser
- Or install the CA certificate locally using mkcert
