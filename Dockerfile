# Multi-stage build for Admin Portal and Auth Server

# Accept build arguments
ARG PORT=3000
ARG APP_TYPE=admin-portal

# Build stage
FROM node:22-alpine AS build

WORKDIR /app

# Install python3 for youtube-dl-exec / yt-dlp (build stage)
RUN apk --no-cache add python3

# Copy package files and install dependencies
COPY package.json package-lock.json ./
RUN npm ci

# Copy source code
COPY . .

# Build TypeScript app
RUN npm run build

# Build vanilla widget if directory exists
RUN if [ -d "widget-vanilla" ]; then \
      cd widget-vanilla && \
      npm ci && \
      npm run build && \
      cd ..; \
    fi

# Production stage
FROM node:22-alpine

# Pass arguments to the production stage
ARG PORT
ARG APP_TYPE

WORKDIR /app

# Install curl for healthcheck and python3 for youtube-dl-exec / yt-dlp (production stage)
RUN apk --no-cache add curl python3

# Copy package files and install production dependencies
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Copy built files from build stage. node_modules is deliberately NOT copied —
# it would clobber the prod-only tree installed above and drag the whole
# devDependency toolchain (webpack, eslint, jest, typescript) into runtime.
COPY --from=build /app/dist ./dist
COPY --from=build /app/public ./public

# SQL migrations sit beside the compiled runner: migrate.js resolves them as
# path.join(__dirname, 'migrations').
COPY --from=build /app/database/migrations ./dist/database/migrations

# Copy widget-vanilla dist if it was built
COPY --from=build /app/widget-vanilla/dist ./widget-vanilla/dist

# Copy eval scenarios
COPY --from=build /app/eval-scenarios ./eval-scenarios

# Set labels to identify the image type
LABEL app.type=$APP_TYPE

# Environment variables will be provided by docker-compose or kubernetes
# No need to copy .env.production for local development

EXPOSE $PORT

# Start the Node.js application
CMD ["node", "dist/app.js"]