import WebSocket from 'ws';
import { Server } from 'http';
import { logger } from '../../config/logger';
import { videoProcStatusSubscriber } from '../../services/processing/videoProcStatusSubscriber';
import { transcriptMemoryService } from '../../services/transcription/transcriptMemoryService';
import { auth0Service } from '../../services/auth/auth0Service';
import User from '../../db/models/User';

// Store WebSocket connections
let connections: WebSocket[] = [];

// Helper function to get WebSocket state as string
const getWebSocketStateString = (state: number): string => {
  switch (state) {
    case WebSocket.CONNECTING: return 'CONNECTING';
    case WebSocket.OPEN: return 'OPEN';
    case WebSocket.CLOSING: return 'CLOSING';
    case WebSocket.CLOSED: return 'CLOSED';
    default: return `UNKNOWN (${state})`;
  }
};

/**
 * Send an event ONLY to the connections authenticated as its owner (issue #6).
 * Fails closed: an event with no ownerUserId is dropped and logged, never broadcast,
 * since a missing owner must not reopen the cross-tenant information-disclosure gap.
 * ownerUserId is routing only; the caller decides what goes on the wire.
 */
const deliverToOwner = (kind: string, ownerUserId: string | null | undefined, payload: object): void => {
  if (!ownerUserId) {
    logger.warn(`${kind} has no ownerUserId — dropping event (fail closed)`);
    return;
  }

  const message = JSON.stringify(payload);
  let sentCount = 0;
  connections.forEach(client => {
    if (client.readyState === WebSocket.OPEN) {
      if ((client as any).userId === ownerUserId) {
        client.send(message);
        sentCount++;
      }
      // Unauthenticated or wrong-user connections silently skipped (no log spam at scale)
    } else {
      const clientConnId = (client as any).connectionId || 'unknown';
      logger.debug(`Skipping send to connection ${clientConnId} - state: ${getWebSocketStateString(client.readyState)}`);
    }
  });

  logger.debug(`Sent ${kind} to ${sentCount}/${connections.length} active clients (owner-only filter)`);
};

// Function to set up WebSocket server
export const setupWebSocketServer = (server: Server) => {
  const wss = new WebSocket.Server({ noServer: true });
  
  // Generate a unique ID for each connection
  const generateConnectionId = (): string => {
    return `conn_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
  };
  
  // Handle WebSocket connection
  wss.on('connection', (ws: WebSocket) => {
    // Add connection ID for tracking
    const connectionId = generateConnectionId();
    (ws as any).connectionId = connectionId;
    
    // Add new connection to array
    connections.push(ws);
    
    logger.info(`New WebSocket connection established (ID: ${connectionId}). Total connections: ${connections.length}`);
    
    // Handle auth messages — tag this connection with a verified userId.
    // No per-video status events are delivered until authentication succeeds.
    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'auth' && typeof msg.token === 'string') {
          try {
            const decoded = await auth0Service.verifyAccessToken(msg.token);
            if (decoded && typeof decoded === 'object' && 'sub' in decoded && decoded.sub) {
              // Tag the connection with the LOCAL user id (users.id UUID), not the Auth0 sub:
              // statusUpdate.ownerUserId is Channel.userId, so tagging with the sub meant the
              // owner filter never matched and no progress update ever reached the browser.
              const user = await User.findOne({ where: { auth0Id: String(decoded.sub) }, attributes: ['id'] });
              if (!user) {
                logger.warn(`WebSocket auth: no local user for sub ${String(decoded.sub).substring(0, 8)}... (ID: ${connectionId})`);
                ws.send(JSON.stringify({ type: 'auth_error', message: 'User not found' }));
                return;
              }
              (ws as any).userId = user.id;
              logger.info(`WebSocket authenticated (ID: ${connectionId}) for user ${String(user.id).substring(0, 8)}...`);
            } else {
              logger.warn(`WebSocket auth token decoded but sub missing (ID: ${connectionId})`);
              ws.send(JSON.stringify({ type: 'auth_error', message: 'Token sub missing' }));
            }
          } catch (authErr: any) {
            logger.warn(`WebSocket auth token verification failed (ID: ${connectionId}): ${authErr.message}`);
            ws.send(JSON.stringify({ type: 'auth_error', message: 'Token verification failed' }));
          }
        }
      } catch (_parseErr) {
        // Non-JSON or non-auth messages are silently ignored
      }
    });

    // Handle disconnection
    ws.on('close', (code, reason) => {
      connections = connections.filter(conn => conn !== ws);
      logger.info(`WebSocket connection closed (ID: ${connectionId}, code: ${code}, reason: ${reason || 'none'}). Remaining connections: ${connections.length}`);
    });
    
    // Track errors
    ws.on('error', (error) => {
      logger.error(`WebSocket error on connection (ID: ${connectionId}):`, error);
    });

    // Send initial ping to verify connection
    ws.send(JSON.stringify({ 
      type: 'connection', 
      connectionId: connectionId,
      message: 'Connected to video processing status updates',
      timestamp: new Date().toISOString()
    }));
  });
  
  // Handle upgrade request
  server.on('upgrade', (request, socket, head) => {
    // Check if the request is for our WebSocket endpoint
    if (request.url === '/api/status-updates') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    }
  });
  
  // Set up event listener for status updates from videoProcStatusSubscriber
  videoProcStatusSubscriber.on('statusUpdate', (statusUpdate) => {
    // Log the IDs we're working with for debugging
    const videoId = statusUpdate.videoId;
    const databaseId = statusUpdate.databaseId;
    const youtubeId = statusUpdate.youtubeId;
    const ownerUserId = statusUpdate.ownerUserId;

    logger.debug(`Processing status update with IDs - videoId: ${videoId}, databaseId: ${databaseId}, youtubeId: ${youtubeId}, ownerUserId: ${ownerUserId ? String(ownerUserId).substring(0, 8) + '...' : 'null'}`);

    // Check for completed or failed statuses to log them more prominently
    if (ownerUserId && (statusUpdate.processingStatus === 'completed' || statusUpdate.processingStatus === 'failed')) {
      logger.info(`Broadcasting ${statusUpdate.processingStatus.toUpperCase()} status for video (DB ID: ${databaseId}, YouTube ID: ${youtubeId}) to owner's clients`);
    } else if (ownerUserId) {
      logger.debug(`Broadcasting status update for video (DB ID: ${databaseId}, YouTube ID: ${youtubeId}) to owner's clients`);
    }

    // This event has always carried ownerUserId on the wire; it is kept unchanged.
    deliverToOwner(`statusUpdate for video (DB ID: ${databaseId})`, ownerUserId, {
      ...statusUpdate,
      serverTimestamp: new Date().toISOString()
    });
  });

  // Set up event listener for upload/document status updates from videoProcStatusSubscriber
  videoProcStatusSubscriber.on('uploadStatusUpdate', ({ ownerUserId, ...statusUpdate }) => {
    logger.debug(`Broadcasting upload status for ${statusUpdate.uploadId} to owner's clients`);

    deliverToOwner(`uploadStatusUpdate for upload ${statusUpdate.uploadId}`, ownerUserId, {
      ...statusUpdate,
      type: 'upload_status',
      serverTimestamp: new Date().toISOString()
    });
  });

  // Set up event listeners for transcript memory service
  transcriptMemoryService.on('statusUpdate', ({ ownerUserId, ...statusUpdate }) => {
    logger.debug(`Broadcasting memory import status for video (DB ID: ${statusUpdate.databaseId}) to owner's clients`);

    deliverToOwner(`memory import status for video (DB ID: ${statusUpdate.databaseId})`, ownerUserId, {
      ...statusUpdate,
      type: 'memory_import',
      serverTimestamp: new Date().toISOString()
    });
  });

  // Listen for document upload status updates
  transcriptMemoryService.on('uploadStatusUpdate', ({ ownerUserId, ...statusUpdate }) => {
    logger.debug(`Broadcasting upload status for upload ${statusUpdate.uploadId} to owner's clients`);

    deliverToOwner(`upload status for upload ${statusUpdate.uploadId}`, ownerUserId, {
      ...statusUpdate,
      type: 'upload_status',
      serverTimestamp: new Date().toISOString()
    });
  });

  // Listen for document import success
  transcriptMemoryService.on('documentImported', (importResult) => {
    logger.info(`Broadcasting document import success for upload ${importResult.uploadId} (${importResult.segmentsImported} segments) to owner's clients`);

    deliverToOwner(`document import success for upload ${importResult.uploadId}`, importResult.ownerUserId, {
      type: 'document_imported',
      uploadId: importResult.uploadId,
      messageId: importResult.messageId,
      documentType: importResult.documentType,
      collectionName: importResult.collectionName,
      segmentsImported: importResult.segmentsImported,
      serverTimestamp: new Date().toISOString()
    });
  });

  // Listen for document import errors
  transcriptMemoryService.on('documentImportError', (errorResult) => {
    logger.error(`Broadcasting document import error for upload ${errorResult.uploadId} to owner's clients: ${errorResult.error}`);

    deliverToOwner(`document import error for upload ${errorResult.uploadId}`, errorResult.ownerUserId, {
      type: 'document_import_error',
      uploadId: errorResult.uploadId,
      messageId: errorResult.messageId,
      error: errorResult.error,
      serverTimestamp: new Date().toISOString()
    });
  });

  // Listen for widget content status updates (URL, upload, etc.)
  transcriptMemoryService.on('contentSourceStatusUpdate', ({ ownerUserId, ...statusUpdate }) => {
    logger.debug(`Broadcasting content source status for ${statusUpdate.contentSourceId} to owner's clients`);

    deliverToOwner(`content source status for ${statusUpdate.contentSourceId}`, ownerUserId, {
      ...statusUpdate,
      type: 'content_source_status',
      serverTimestamp: new Date().toISOString()
    });
  });

  // Listen for widget content import success
  transcriptMemoryService.on('widgetContentImported', (importResult) => {
    logger.info(`Broadcasting widget content import success for ${importResult.contentSourceId} (${importResult.segmentsImported} segments) to owner's clients`);

    deliverToOwner(`widget content import success for ${importResult.contentSourceId}`, importResult.ownerUserId, {
      type: 'widget_content_imported',
      contentSourceId: importResult.contentSourceId,
      widgetId: importResult.widgetId,
      messageId: importResult.messageId,
      sourceType: importResult.sourceType,
      collectionName: importResult.collectionName,
      segmentsImported: importResult.segmentsImported,
      serverTimestamp: new Date().toISOString()
    });
  });

  // Listen for widget content import errors
  transcriptMemoryService.on('widgetContentImportError', (errorResult) => {
    logger.error(`Broadcasting widget content import error for ${errorResult.contentSourceId} to owner's clients: ${errorResult.error}`);

    deliverToOwner(`widget content import error for ${errorResult.contentSourceId}`, errorResult.ownerUserId, {
      type: 'widget_content_import_error',
      contentSourceId: errorResult.contentSourceId,
      widgetId: errorResult.widgetId,
      sourceType: errorResult.sourceType,
      messageId: errorResult.messageId,
      error: errorResult.error,
      serverTimestamp: new Date().toISOString()
    });
  });

  // Listen for content source status updates from video processing subscriber
  videoProcStatusSubscriber.on('contentSourceStatusUpdate', ({ ownerUserId, ...statusUpdate }) => {
    logger.debug(`Broadcasting content source status (video) for ${statusUpdate.contentSourceId} to owner's clients`);

    deliverToOwner(`content source status (video) for ${statusUpdate.contentSourceId}`, ownerUserId, {
      ...statusUpdate,
      type: 'content_source_status',
      serverTimestamp: new Date().toISOString()
    });
  });

  transcriptMemoryService.on('transcriptImported', (importResult) => {
    logger.info(`Broadcasting transcript import success for video ${importResult.videoId} (${importResult.segmentsImported} segments) to owner's clients`);

    deliverToOwner(`transcript import success for video ${importResult.videoId}`, importResult.ownerUserId, {
      type: 'transcript_imported',
      videoId: importResult.videoId,
      databaseId: importResult.databaseId,
      messageId: importResult.messageId,
      collectionName: importResult.collectionName,
      segmentsImported: importResult.segmentsImported,
      serverTimestamp: new Date().toISOString()
    });
  });

  transcriptMemoryService.on('transcriptImportError', (errorResult) => {
    logger.error(`Broadcasting transcript import error for video ${errorResult.videoId} to owner's clients: ${errorResult.error}`);

    deliverToOwner(`transcript import error for video ${errorResult.videoId}`, errorResult.ownerUserId, {
      type: 'transcript_import_error',
      videoId: errorResult.videoId,
      messageId: errorResult.messageId,
      error: errorResult.error,
      serverTimestamp: new Date().toISOString()
    });
  });

  logger.info('WebSocket server for status updates initialized');
};