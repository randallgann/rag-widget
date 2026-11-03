import express, { Application, NextFunction, Request, Response } from 'express';
import session from 'express-session';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import path from 'path';
import cookieParser from 'cookie-parser';
import http from 'http';
import { config } from './config/environment';
import { logger } from './config/logger';
import { errorHandler } from './api/middlewares/errorHandler';
import { sessionStore, initializeSessionStore } from './config/sessionStore';
import { testDbConnection } from './config/db';
import fs from 'fs';
import { videoProcStatusSubscriber } from './services/processing/videoProcStatusSubscriber';
import { transcriptMemoryService } from './services/transcription/transcriptMemoryService';
import { documentProcessorService } from './services/processing/documentPubSubHandler';
import { urlContentProcessorService } from './services/processing/urlContentProcessor';
import { setupWebSocketServer } from './api/controllers/statusController';
import { kernelStatusMonitor } from './services/kernel/kernelStatusMonitor';
import { seedStripePriceIds } from './services/billing/stripeService';
import { startUSPWorker, stopUSPWorker } from './services/usp';
import { demoCleanupJob } from './services/demo/demoCleanupJob';
import { staleVideoSweep } from './services/transcription/staleVideoSweep';
import { x402RetentionSweep } from './services/x402/x402RetentionSweep';
import { startCacheImportWorker, stopCacheImportWorker } from './services/transcription/cacheImportWorker';
import { cacheImportQueue } from './services/transcription/cacheImportQueue';

// Initialize GCP environment for authentication
try {
  // Check if Google credentials are already set
  if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    // Try to locate the service account key file in standard locations
    const possibleKeyLocations = [
      // Docker container location (mounted in docker-compose.yml)
      path.join(process.cwd(), 'rag-widget-1b0f63fa8b77.json'),
      // Development environment location
      path.join(__dirname, '../rag-widget-1b0f63fa8b77.json'),
    ];

    // Use the first key file that exists
    for (const keyPath of possibleKeyLocations) {
      if (fs.existsSync(keyPath)) {
        process.env.GOOGLE_APPLICATION_CREDENTIALS = keyPath;
        logger.info(`Set GOOGLE_APPLICATION_CREDENTIALS to: ${keyPath}`);
        break;
      }
    }

    // If still not set, log warning
    if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) {
      logger.warn('Could not find GCP service account key file in standard locations');
      logger.warn('GCP services like Pub/Sub may not function properly');
    }
  } else {
    logger.info(`Using existing GOOGLE_APPLICATION_CREDENTIALS: ${process.env.GOOGLE_APPLICATION_CREDENTIALS}`);
  }
} catch (error) {
  logger.error('Failed to initialize GCP environment:', error);
}

// Import models for association initialization
import Channel from './db/models/Channel';
import Video from './db/models/Video';
import User from './db/models/User';
import Widget from './db/models/Widget';
import ChatSession from './db/models/ChatSession';
import ChatMessage from './db/models/ChatMessage';
import Upload from './db/models/Upload';
import Folder from './db/models/Folder';
import Transcript from './db/models/Transcript';
import ApiKey from './db/models/ApiKey';
import UserApiKey from './db/models/UserApiKey';
import ContentSource from './db/models/ContentSource';
import UserActivityLog from './db/models/UserActivityLog';
import WidgetUsp from './db/models/WidgetUsp';
import _ChatTelemetry from './db/models/ChatTelemetry';
import GuardrailEvent from './db/models/GuardrailEvent';
import EvalSuite from './db/models/EvalSuite';
import EvalScenario from './db/models/EvalScenario';
import EvalRun from './db/models/EvalRun';
import EvalRunResult from './db/models/EvalRunResult';
import ProgrammaticApiKey from './db/models/ProgrammaticApiKey';
import ApiKeyChannel from './db/models/ApiKeyChannel';
import ProgrammaticApiKeyAudit from './db/models/ProgrammaticApiKeyAudit';
import KnowledgeContext from './db/models/KnowledgeContext';
import IngestJob from './db/models/IngestJob';
import TranscriptCache from './db/models/TranscriptCache';
import X402Payment from './db/models/X402Payment';
import CollectionToken from './db/models/CollectionToken';
import { evalRunnerService } from './services/eval/evalRunnerService';

// Import routes
import authRoutes from './api/routes/authRoutes';
import dashboardRoutes from './api/routes/dashboardRoutes';
import channelRoutes from './api/routes/channelRoutes';
import collectionRoutes from './api/routes/collectionRoutes';
import widgetRoutes from './api/routes/widgetRoutes';
import overviewRoutes from './api/routes/overviewRoutes';
import queryRoutes from './api/routes/queryRoutes';
import videoRoutes from './api/routes/videoRoutes';
import proxyRoutes from './api/routes/proxyRoutes';
import webhookRoutes from './api/routes/webhookRoutes';
import chatRoutes from './api/routes/chatRoutes';
import billingRoutes from './api/routes/billingRoutes';
import configRoutes from './api/routes/configRoutes';
import studioAccessRequestRoutes from './api/routes/studioAccessRequestRoutes';
import uploadRoutes from './api/routes/uploadRoutes';
import folderRoutes from './api/routes/folderRoutes';
import libraryRoutes from './api/routes/libraryRoutes';
import apiKeyRoutes, { widgetApiKeyRoutes } from './api/routes/apiKeyRoutes';
import publicWidgetRoutes from './api/routes/publicWidgetRoutes';
import userApiKeyRoutes from './api/routes/userApiKeyRoutes';
import healthRoutes from './api/routes/healthRoutes';
import widgetChatRoutes from './api/routes/widgetChatRoutes';
import userActivityRoutes from './api/routes/userActivityRoutes';
import uspRoutes from './api/routes/uspRoutes';
import telemetryRoutes from './api/routes/telemetryRoutes';
import guardrailRoutes from './api/routes/guardrailRoutes';
import evalRoutes from './api/routes/evalRoutes';
import demoRoutes from './api/routes/demoRoutes';
import publicSearchRoutes from './api/routes/publicSearchRoutes';
import internalRoutes from './api/routes/internalRoutes';
import v1Routes from './api/routes/v1Routes';
import { wellKnownX402 } from './api/controllers/x402WellKnownController';
import internalV1Routes from './api/routes/internalV1Routes';
import programmaticKeyRoutes from './api/routes/programmaticKeyRoutes';


const app: Application = express();
// Always use port 3001 unless explicitly set via PORT env variable
const PORT = parseInt(process.env.PORT || '3001', 10);

// Determine if running in a deployed (non-development) environment
const isDeployed = process.env.NODE_ENV !== 'development';

// Trust reverse proxy (nginx ingress) so Express correctly reads
// X-Forwarded-Proto/For headers. Required for secure session cookies
// behind TLS-terminating proxies.
if (isDeployed) {
  app.set('trust proxy', 1);
}

// Session configuration - extract domain from callback URL for cookie domain
const getSessionCookieDomain = (): string | undefined => {
  if (!isDeployed) {
    return undefined; // No domain restriction in development
  }
  
  // Extract domain from AUTH0_CALLBACK_URL or fallback to environment variable
  const callbackUrl = process.env.AUTH0_CALLBACK_URL || config.auth.auth0.callbackUrl;
  if (callbackUrl) {
    try {
      const url = new URL(callbackUrl);
      // Return domain without leading dot for better compatibility
      return url.hostname;
    } catch (error) {
      logger.warn('Failed to parse AUTH0_CALLBACK_URL for cookie domain', error);
    }
  }
  
  // Fallback to environment variable or undefined
  return process.env.SESSION_COOKIE_DOMAIN || undefined;
};

const sessionConfig: session.SessionOptions = {
  store: sessionStore,
  secret: config.session.secret || 'your-secret-key',
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: isDeployed,
    httpOnly: true,
    maxAge: 24 * 60 * 60 * 1000, // 24 hours
    sameSite: 'lax',
    path: '/',
    domain: getSessionCookieDomain()
  },
  name: 'rag-widget.sid',
  proxy: isDeployed // Trust proxy in deployed environments (SIT, production, etc.)
};

// Log session configuration for debugging
logger.info('Session configuration', {
  cookieDomain: sessionConfig.cookie?.domain || 'undefined',
  cookieSecure: sessionConfig.cookie?.secure,
  cookieSameSite: sessionConfig.cookie?.sameSite,
  trustProxy: sessionConfig.proxy,
  sessionName: sessionConfig.name,
  storeType: sessionStore.constructor.name
});

// Clear stale domainless session cookies that conflict with domain-scoped ones.
// When the session cookie domain configuration changed (e.g., from no domain to
// Domain=sit.llmexpert.io), browsers may retain both cookies and send duplicates.
// Express picks the first (stale) one, causing auth failures.
app.use((req: Request, res: Response, next: NextFunction) => {
  const cookies = req.headers.cookie || '';
  const matches = cookies.match(/rag-widget\.sid/g);
  if (matches && matches.length > 1) {
    logger.info('Clearing duplicate session cookies', { count: matches.length });
    // Expire the domainless cookie; the session middleware will set the correct domain-scoped one
    res.clearCookie('rag-widget.sid', { path: '/' });
  }
  next();
});

// Middleware
app.use(session(sessionConfig));
// Configure CORS with specific options for chat-copilot
const apiServiceUrl = process.env.API_SERVICE_URL || 'http://localhost:3001';
const allowedOrigins = ['http://localhost:3000', 'http://localhost:3001', 'http://localhost:3080'];

// Add the API_SERVICE_URL to allowed origins if it's different from defaults
if (!allowedOrigins.includes(apiServiceUrl)) {
  allowedOrigins.push(apiServiceUrl);
}

// Add environment-specific origins for Kubernetes deployments
if (process.env.KUBERNETES_SERVICE_HOST) {
  // Extract the base URL (remove /api path if present)
  const baseUrl = new URL(apiServiceUrl).origin;
  if (!allowedOrigins.includes(baseUrl)) {
    allowedOrigins.push(baseUrl);
  }
  
  // Also add both http and https versions of the domain for production compatibility
  const url = new URL(apiServiceUrl);
  const httpOrigin = `http://${url.hostname}`;
  const httpsOrigin = `https://${url.hostname}`;
  
  if (!allowedOrigins.includes(httpOrigin)) {
    allowedOrigins.push(httpOrigin);
  }
  if (!allowedOrigins.includes(httpsOrigin)) {
    allowedOrigins.push(httpsOrigin);
  }
}

// Widget API needs permissive CORS - must be applied BEFORE general CORS middleware
// This allows the widget to be embedded on any third-party website
app.use('/api/v1/widget', cors({
  origin: true, // Allow any origin
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Key'],
  credentials: false
}));

// General CORS for all other routes (restrictive)
app.use(cors({
  origin: allowedOrigins,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-User-Id', 'X-User-Name'],
  credentials: true
}));

// Build dynamic CSP connectSrc based on environment
const connectSrcList = ["'self'", "https://*.auth0.com", "http://localhost:3080", "ws://localhost:3080"];

// Add current domain for WebSocket connections in Kubernetes
if (process.env.KUBERNETES_SERVICE_HOST) {
  const url = new URL(apiServiceUrl);
  const httpWs = `http://${url.hostname}`;
  const httpsWs = `https://${url.hostname}`;
  const wsHttp = `ws://${url.hostname}`;
  const wsHttps = `wss://${url.hostname}`;
  
  connectSrcList.push(httpWs, httpsWs, wsHttp, wsHttps);
}

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "https://js.stripe.com", "https://*.stripe.com"], // Allow Stripe JavaScript SDK
      styleSrc: ["'self'", "'unsafe-inline'"], // Allow inline styles for React-generated styles
      imgSrc: ["'self'", "data:", "https://s.gravatar.com", "https://*.gravatar.com", "https://*.auth0.com", "https://cdn.auth0.com", "https://*.wp.com", "https://i0.wp.com", "https://i1.wp.com", "https://i2.wp.com", "https://i3.wp.com", "https://i.ytimg.com", "https://*.googleusercontent.com", "https://lh3.googleusercontent.com"],
      connectSrc: [...connectSrcList, "https://api.stripe.com", "http://rag-widget.local", "ws://rag-widget.local"], // Dynamic list based on environment plus Stripe and Kubernetes
      frameSrc: ["'self'", "https://js.stripe.com", "https://*.stripe.com"], // Allow Stripe iframe for payment elements
      // Disable upgrade-insecure-requests in development to allow HTTP access via LAN IP
      ...(process.env.NODE_ENV !== 'production' ? { upgradeInsecureRequests: null } : {})
    }
  }
}));
app.use(morgan('dev'));

// Mount webhook routes BEFORE global JSON parser so Stripe receives the raw body for signature verification
app.use('/api/webhooks', webhookRoutes);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser()); // Add cookie parser middleware

// Serve static files
app.use(express.static(path.join(__dirname, '../public')));

// Serve the widget files from the public directory
app.use('/widget', express.static(path.join(__dirname, '../public/widget')));

// Serve vanilla widget files for embedding (cross-origin allowed)
app.use('/widget-embed', express.static(path.join(__dirname, '../widget-vanilla/dist'), {
  maxAge: '1d',
  setHeaders: (res, filePath) => {
    // Allow cross-origin requests for widget embedding on any domain
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    // Set appropriate content types and cache headers
    if (filePath.endsWith('.js')) {
      res.setHeader('Content-Type', 'application/javascript');
      res.setHeader('Cache-Control', 'public, max-age=86400'); // 1 day
    } else if (filePath.endsWith('.css')) {
      res.setHeader('Content-Type', 'text/css');
      res.setHeader('Cache-Control', 'public, max-age=86400');
    } else if (filePath.endsWith('.map')) {
      res.setHeader('Content-Type', 'application/json');
    }
  }
}));

// API configuration endpoint
app.get('/api/config/chat', (req: Request, res: Response) => {
  // For frontend SignalR connections, use external URL that browser can reach
  let chatApiUrl;
  
  if (process.env.KUBERNETES_SERVICE_HOST) {
    // In Kubernetes, frontend must connect through external ingress
    // Extract the domain from the request host instead of hardcoding rag-widget.local
    const host = req.get('host') || req.get('x-forwarded-host') || 'rag-widget.local';
    const protocol = req.get('x-forwarded-proto') || (req.secure ? 'https' : 'http');
    chatApiUrl = `${protocol}://${host}/chat-copilot`;
  } else {
    // In development, frontend connects directly to localhost
    chatApiUrl = 'http://localhost:3080';
  }
  
  res.json({ chatApiUrl });
});

// Health check routes (for Kubernetes probes - no auth required)
app.use('/api/health', healthRoutes);

// API routes
app.use('/api/auth', authRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/channels', channelRoutes);
app.use('/api/collections', collectionRoutes);
app.use('/api/widgets', widgetRoutes);
app.use('/api/widgets', uspRoutes);  // USP routes are widget-specific
app.use('/api/widgets', guardrailRoutes);  // Guardrail routes are widget-specific
app.use('/api/widgets', evalRoutes);  // Eval routes are widget-specific
app.use('/api/overview', overviewRoutes);  // KC-20: the unified ownership surface
app.use('/api/query', queryRoutes);
app.use('/api/videos', videoRoutes);
app.use('/api/proxy', proxyRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/billing', billingRoutes);
app.use('/api/config', configRoutes);
app.use('/api/studio-access-request', studioAccessRequestRoutes);
app.use('/api/uploads', uploadRoutes);
app.use('/api/folders', folderRoutes);
app.use('/api/library', libraryRoutes);
app.use('/api/api-keys', apiKeyRoutes);
app.use('/api/widgets/:widgetId/api-keys', widgetApiKeyRoutes);
app.use('/api/widget-chat', widgetChatRoutes);
app.use('/api/user-keys', userApiKeyRoutes);
app.use('/api/keys', programmaticKeyRoutes);  // Programmatic /v1 API key management
app.use('/api/user', userActivityRoutes);
app.use('/api/telemetry', telemetryRoutes);

// Public Widget API (no Auth0 - uses API key authentication)
// Note: CORS for this route is handled earlier in the middleware chain (before general CORS)
app.use('/api/v1/widget', publicWidgetRoutes);

// Public Demo API (no Auth0, no API key - per-IP rate limited anonymous endpoint)
// Mounted AFTER express.json() so the JSON body is parsed for POST /paste-url
app.use('/api/v1/demo', demoRoutes);

// The public search page's API (#51): same-origin, no API key (anonymous or the session's Bearer)
app.use('/api/public/search', publicSearchRoutes);

// Internal service routes — authenticated via X-Internal-Service header (controller enforces)
// NOT in the SPA fallback array — this is an API route for server-to-server calls
app.use('/api/internal', internalRoutes);

// Programmatic /v1 API (contract: openapi/openapi-v1.yaml) — API-key auth via
// X-API-Key, RFC 9457 problem+json errors. Separate surface from the session
// /api path; will sit behind the APISIX gateway once it lands (B2)
app.use('/v1', v1Routes);

// x402 discovery (T3, R9): unauthenticated, before the SPA fallback; GET only (405 otherwise)
app.all('/.well-known/x402', wellKnownX402);

// Forward-auth endpoint for the APISIX gateway (M3) — authenticated via
// X-Gateway-Secret (controller enforces). Cluster-internal: the ingress
// never routes /internal, and the NetworkPolicy restricts pod-level access
app.use('/internal/v1', internalV1Routes);

// SPA fallback routes
// This sends the index.html for any route except API and static files,
// allowing React Router to handle client-side routing
app.get(['/', '/dashboard', '/dashboard/*', '/channels', '/channels/*', '/collections', '/collections/*', '/widgets', '/widgets/*', '/knowledge', '/knowledge/*', '/settings', '/settings/*', '/user-api-keys', '/user-api-keys/*', '/library', '/library/*', '/upload', '/upload/*', '/telemetry', '/telemetry/*', '/talks', '/talks/*', '/ai-career', '/ai-career/*'], (req: Request, res: Response) => {
  res.sendFile(path.join(__dirname, '../public/index.html'));
});

// Universal fallback for React Router
// This should be placed after all API routes but before the error handler
app.get('*', (req: Request, res: Response, next: NextFunction) => {
  // Skip API routes, widget embed files, and static files
  if (req.path.startsWith('/api/') || req.path.startsWith('/widget/') || req.path.startsWith('/widget-embed/') || req.path.includes('.')) {
    return next();
  }
  // For all other routes, serve the index.html file
  res.sendFile(path.join(__dirname, '../public/index.html'));
});

// Error handler middleware (should be last)
app.use(errorHandler);

// Initialize model associations
// eslint-disable-next-line @typescript-eslint/no-explicit-any
// KC-16: KnowledgeContext MUST be in this record — a model absent from it never gets
// associate() called, so its belongsTo/hasMany edges (and Channel's/Widget's
// `knowledgeContext` association) would silently never load.
const models: Record<string, any> = { User, Channel, Video, Widget, KnowledgeContext, ChatSession, ChatMessage, Upload, Folder, Transcript, ApiKey, UserApiKey, ContentSource, UserActivityLog, WidgetUsp, GuardrailEvent, EvalSuite, EvalScenario, EvalRun, EvalRunResult, ProgrammaticApiKey, ApiKeyChannel, ProgrammaticApiKeyAudit, IngestJob, TranscriptCache, X402Payment, CollectionToken };
Object.values(models).forEach(model => {
  if ('associate' in model && typeof model.associate === 'function') {
    model.associate(models);
  }
});

// Create HTTP server instance explicitly for WebSocket support
const server = http.createServer(app);

// Start server
if (process.env.NODE_ENV !== 'test') {
  // Test database connection before starting server - no migrations needed as init.sql handles table creation
  testDbConnection()
    .then(async () => {
      // Initialize session store (creates express_sessions table if needed)
      // This must succeed before the server can accept requests
      try {
        await initializeSessionStore();
      } catch (error) {
        logger.error('Application startup failed due to session store initialization error');
        process.exit(1);
      }

      // Seed Stripe price IDs from environment variables (non-blocking)
      try {
        await seedStripePriceIds();
      } catch (error) {
        logger.error('Failed to seed Stripe price IDs:', error);
        // Continue application execution - Stripe price IDs can be configured manually
      }

      // Recover stuck eval runs from previous restart (must complete before serving traffic)
      try {
        await evalRunnerService.recoverStuckRuns();
      } catch (err) {
        logger.warn('Crash recovery failed -- stuck runs will be recovered on next restart:', err);
      }

      // Start the server after successful database connection and session store init
      server.listen(PORT, () => {
        logger.info(`Server running on port ${PORT}`);
        logger.info(`Auth routes enabled - Auth0 integration active`);
      });
      
      // Set up WebSocket server for status updates
      setupWebSocketServer(server);
      
      // Start the video processing status subscriber
      try {
        await videoProcStatusSubscriber.start();
        logger.info('Video processing status subscriber started');
      } catch (error) {
        logger.error('Failed to start video processing status subscriber:', error);
        // Continue application execution even if subscriber fails
      }
      
      // Start the transcript memory service
      try {
        await transcriptMemoryService.start();
        logger.info('Transcript memory service started');
      } catch (error) {
        logger.error('Failed to start transcript memory service:', error);
        // Continue application execution even if service fails
      }

      // Start the document processor service
      try {
        await documentProcessorService.start();
        logger.info('Document processor service started');
      } catch (error) {
        logger.error('Failed to start document processor service:', error);
        // Continue application execution even if service fails
      }

      // Start the URL content processor service
      try {
        await urlContentProcessorService.start();
        logger.info('URL content processor service started');
      } catch (error) {
        logger.error('Failed to start URL content processor service:', error);
        // Continue application execution even if service fails
      }

      // Start kernel status monitor
      try {
        kernelStatusMonitor.start();
        logger.info('Kernel status monitor started');
      } catch (error) {
        logger.error('Failed to start kernel status monitor:', error);
        // Continue application execution even if monitor fails
      }

      // Start demo widget cleanup job (hourly TTL sweep)
      try {
        demoCleanupJob.start();
        logger.info('Demo cleanup job started');
      } catch (error) {
        logger.error('Failed to start demo cleanup job:', error);
        // Continue application execution even if job fails
      }

      // Stale video sweep (T2-P3): nothing paid for stays processing/waiting forever
      try {
        staleVideoSweep.start();
      } catch (error) {
        logger.error('Failed to start stale video sweep:', error);
      }

      // x402 retention sweep (T3-P3, R4): unused payer collections after X402_RETENTION_DAYS
      try {
        x402RetentionSweep.start();
      } catch (error) {
        logger.error('Failed to start x402 retention sweep:', error);
      }

      // Periodic eval run retention purge (every 24 hours)
      const RETENTION_PURGE_INTERVAL = 24 * 60 * 60 * 1000;
      setInterval(() => {
        evalRunnerService.purgeOldRuns().catch(err => {
          logger.warn('Failed to purge old eval runs:', err);
        });
      }, RETENTION_PURGE_INTERVAL);

      // Start USP worker (only if Redis is configured)
      if (process.env.REDIS_HOST || process.env.NODE_ENV === 'production') {
        try {
          startUSPWorker();
          logger.info('USP worker started');
        } catch (error) {
          logger.error('Failed to start USP worker:', error);
          // Continue application execution even if worker fails
        }
        // Transcript cache imports (T2-P3), same Redis as USP
        try {
          startCacheImportWorker();
        } catch (error) {
          logger.error('Failed to start cache import worker:', error);
        }
      } else {
        logger.info('USP worker not started (REDIS_HOST not configured)');
      }
    })
    .catch(err => {
      // Log the error but continue in development mode
      logger.error('Failed to connect to the database.', err);
      
      if (process.env.NODE_ENV === 'production') {
        logger.error('Terminating server in production mode.');
        process.exit(1);
      } else {
        logger.warn('Continuing in development mode without database connection.');
        // Still start the server for UI testing purposes
        server.listen(PORT, () => {
          logger.info(`Server running on port ${PORT} (WITHOUT DATABASE CONNECTION)`);
          logger.info(`Auth routes enabled - Auth0 integration active (UI only)`);
        });
      }
    });
}

// Add cleanup handlers for graceful shutdown
process.on('SIGTERM', () => {
  logger.info('SIGTERM signal received. Shutting down gracefully...');

  // Stop kernel status monitor
  kernelStatusMonitor.stop();

  // Stop USP worker
  stopUSPWorker().catch(err => logger.error('Error stopping USP worker:', err));

  // Stop transcript cache imports and the stale video sweep (T2-P3)
  stopCacheImportWorker().catch(err => logger.error('Error stopping cache import worker:', err));
  cacheImportQueue.close().catch(err => logger.error('Error closing cache import queue:', err));
  staleVideoSweep.stop();
  x402RetentionSweep.stop();

  // Stop video processing status subscriber
  if (videoProcStatusSubscriber && typeof videoProcStatusSubscriber.stop === 'function') {
    videoProcStatusSubscriber.stop();
  }

  // Stop transcript memory service
  if (transcriptMemoryService && typeof transcriptMemoryService.stop === 'function') {
    transcriptMemoryService.stop();
  }

  // Stop document processor service
  if (documentProcessorService && typeof documentProcessorService.stop === 'function') {
    documentProcessorService.stop();
  }

  // Close server and exit
  server.close(() => {
    logger.info('Server closed. Exiting process.');
    process.exit(0);
  });
});

process.on('SIGINT', () => {
  logger.info('SIGINT signal received. Shutting down gracefully...');

  // Stop kernel status monitor
  kernelStatusMonitor.stop();

  // Stop USP worker
  stopUSPWorker().catch(err => logger.error('Error stopping USP worker:', err));

  // Stop transcript cache imports and the stale video sweep (T2-P3)
  stopCacheImportWorker().catch(err => logger.error('Error stopping cache import worker:', err));
  cacheImportQueue.close().catch(err => logger.error('Error closing cache import queue:', err));
  staleVideoSweep.stop();
  x402RetentionSweep.stop();

  // Stop video processing status subscriber
  if (videoProcStatusSubscriber && typeof videoProcStatusSubscriber.stop === 'function') {
    videoProcStatusSubscriber.stop();
  }

  // Stop transcript memory service
  if (transcriptMemoryService && typeof transcriptMemoryService.stop === 'function') {
    transcriptMemoryService.stop();
  }

  // Stop document processor service
  if (documentProcessorService && typeof documentProcessorService.stop === 'function') {
    documentProcessorService.stop();
  }

  // Close server and exit
  server.close(() => {
    logger.info('Server closed. Exiting process.');
    process.exit(0);
  });
});

export default app;