# =============================================================================
# Widget Demo App - Multi-stage Docker Build
# Run from the rag-widget root directory:
#   docker build -f widget-demo-app/Dockerfile -t widget-demo-app:latest .
# =============================================================================

# Stage 1: Build the React application
# =============================================================================
FROM node:20-alpine AS build

WORKDIR /app

# Copy the widget package first (for local linking)
COPY widget/ ./widget/

# Build the widget package
WORKDIR /app/widget
RUN npm ci && npm run build

# Now set up the demo app
WORKDIR /app/demo

# Copy package files and install dependencies
COPY widget-demo-app/package.json widget-demo-app/package-lock.json* ./

RUN npm install

# Copy demo app source (including index.html which is now in root)
COPY widget-demo-app/ ./

# Build arguments for compile-time defaults (can be overridden at runtime)
ARG VITE_API_URL=http://localhost:3001
ARG VITE_WIDGET_ID=demo-widget
ARG VITE_API_KEY=
ARG ENVIRONMENT=development

ENV VITE_API_URL=$VITE_API_URL
ENV VITE_WIDGET_ID=$VITE_WIDGET_ID
ENV VITE_API_KEY=$VITE_API_KEY
ENV ENVIRONMENT=$ENVIRONMENT

# Build the application
RUN npm run build

# =============================================================================
# Stage 2: Production with nginx
# =============================================================================
FROM nginx:1.25-alpine AS production

# Install envsubst for runtime config injection
RUN apk add --no-cache gettext

# Remove default nginx content
RUN rm -rf /usr/share/nginx/html/*

# Copy custom nginx configuration
COPY widget-demo-app/nginx.conf /etc/nginx/conf.d/default.conf

# Copy built assets from build stage
COPY --from=build /app/demo/dist /usr/share/nginx/html

# Copy config template for runtime env substitution
COPY widget-demo-app/public/config.js.template /usr/share/nginx/html/config.js.template

# Copy and set up entrypoint
COPY widget-demo-app/docker-entrypoint.sh /docker-entrypoint.sh
RUN chmod +x /docker-entrypoint.sh

# Cloud Run expects port 8080
EXPOSE 8080

# Health check
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget --quiet --tries=1 --spider http://localhost:8080/health || exit 1

ENTRYPOINT ["/docker-entrypoint.sh"]
CMD ["nginx", "-g", "daemon off;"]
