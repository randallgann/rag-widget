# MCP shim (M4, blocker B6) — thin, stateless JSON-RPC→REST bridge over /v1.
# Multi-stage: compile TypeScript, then ship a production-only image.

# Build stage
FROM node:22-alpine AS build

WORKDIR /app

# Install all deps (incl. dev) and build
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Production stage
FROM node:22-alpine

WORKDIR /app

# curl for the container/k8s healthcheck against /healthz
RUN apk --no-cache add curl

# Production-only dependencies
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Compiled output
COPY --from=build /app/dist ./dist

LABEL app.type=mcp-shim

# Overridden by docker-compose / kubernetes
ENV PORT=8090
EXPOSE 8090

HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD curl -fsS http://localhost:8090/healthz || exit 1

CMD ["node", "dist/index.js"]
