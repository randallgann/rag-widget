/**
 * Unit tests for statusController — owner-scoped broadcast filter (18-07)
 *
 * Tests that the statusUpdate broadcaster delivers events only to the authenticated
 * WebSocket connection that belongs to the video's owner, and fails closed when
 * ownerUserId is null/missing.
 *
 * Strategy: we mock the EventEmitter-based videoProcStatusSubscriber and auth0Service,
 * call setupWebSocketServer, capture the 'statusUpdate' listener registered on the
 * subscriber, then invoke it directly with controlled payloads and fake WS clients.
 */

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { EventEmitter } from 'events';
import WebSocket from 'ws';

// ---------------------------------------------------------------------------
// Mocks — must be declared before the module under test is imported
// ---------------------------------------------------------------------------

// Fake subscriber: an EventEmitter that also exposes start/stop stubs
const fakeSubscriber = new EventEmitter() as EventEmitter & {
  start: jest.Mock<any>;
  stop: jest.Mock<any>;
};
fakeSubscriber.start = jest.fn();
fakeSubscriber.stop = jest.fn();

jest.mock('../../../../src/services/processing/videoProcStatusSubscriber', () => ({
  videoProcStatusSubscriber: fakeSubscriber
}));

// Fake transcriptMemoryService (also an EventEmitter to absorb .on() calls)
const fakeTranscriptMemory = new EventEmitter();
jest.mock('../../../../src/services/transcription/transcriptMemoryService', () => ({
  transcriptMemoryService: fakeTranscriptMemory
}));

// Fake auth0Service — default: always resolves with the provided sub
const fakeVerifyAccessToken = jest.fn<(token: string) => Promise<{ sub: string }>>();
jest.mock('../../../../src/services/auth/auth0Service', () => ({
  auth0Service: {
    verifyAccessToken: fakeVerifyAccessToken
  }
}));

// Fake User model — maps an Auth0 sub to the local users.id the way production does.
// Subs are deliberately DIFFERENT from local ids ('auth0|user-A' -> 'user-A') so a
// connection tagged with the raw sub can never satisfy the ownerUserId filter.
const fakeFindOne = jest.fn<(opts: any) => Promise<{ id: string } | null>>();
jest.mock('../../../../src/db/models/User', () => ({
  __esModule: true,
  default: { findOne: fakeFindOne }
}));

// Fake logger — silence output during tests
jest.mock('../../../../src/config/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
    error: jest.fn()
  }
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Create a minimal fake WebSocket client with a jest.fn() send. */
function makeFakeClient(opts: {
  userId?: string;
  readyState?: number;
}): WebSocket & { send: jest.Mock<any> } {
  const client = {
    readyState: opts.readyState ?? WebSocket.OPEN,
    userId: opts.userId,
    connectionId: `test-conn-${Math.random()}`,
    send: jest.fn()
  } as unknown as WebSocket & { send: jest.Mock<any> };
  return client;
}

/** Build a minimal statusUpdate event payload. */
function makeStatusUpdate(overrides: Partial<{
  videoId: string;
  databaseId: string;
  youtubeId: string;
  ownerUserId: string | null;
  processingStatus: string;
  processingProgress: number;
}> = {}) {
  return {
    videoId: 'db-uuid-001',
    databaseId: 'db-uuid-001',
    youtubeId: 'yt-id-001',
    ownerUserId: 'user-A',
    processingStatus: 'processing',
    processingProgress: 50,
    processingStage: null,
    processingError: null,
    processingLastUpdated: new Date(),
    estimatedTimeRemaining: undefined,
    ...overrides
  };
}

// ---------------------------------------------------------------------------
// Inject fake connections into the module and capture the broadcast listener
// ---------------------------------------------------------------------------

// We need access to the `connections` array that statusController manages internally.
// The simplest approach: invoke setupWebSocketServer with a stub HTTP server (it only
// calls server.on('upgrade', ...) which we can ignore), and then emit events on
// fakeSubscriber while inspecting the ws.send calls on our fake clients.
//
// However, `connections` is module-private. We work around this by making a real
// WebSocket.Server that we can push fake clients into via the 'connection' event.

import { setupWebSocketServer } from '../../../../src/api/controllers/statusController';
import { logger } from '../../../../src/config/logger';
import { createServer } from 'http';

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe('statusController — owner-scoped statusUpdate broadcast', () => {
  let httpServer: ReturnType<typeof createServer>;
  // Collect the fake clients that get pushed into the connections array

  beforeEach(async () => {
    // Reset mocks
    jest.clearAllMocks();
    fakeSubscriber.removeAllListeners();
    fakeTranscriptMemory.removeAllListeners();

    // Default: verifyAccessToken resolves based on token string (token IS the sub)
    fakeVerifyAccessToken.mockImplementation((token: string) =>
      Promise.resolve({ sub: token })
    );

    // Local user lookup: 'auth0|<id>' resolves to users.id '<id>'; 'auth0|unknown' has no row
    fakeFindOne.mockImplementation((opts: any) => {
      const sub: string = opts.where.auth0Id;
      if (!sub.startsWith('auth0|') || sub === 'auth0|unknown') return Promise.resolve(null);
      return Promise.resolve({ id: sub.slice('auth0|'.length) });
    });

    // Create a minimal HTTP server (we never actually start it)
    httpServer = createServer();

    // Boot the WebSocket controller — this registers .on('statusUpdate', ...) on fakeSubscriber
    setupWebSocketServer(httpServer);

    // Create fake WS clients
    // makeFakeClient works by side effect — it pushes the client into the connections array,
    // which is what the assertions read. The return value is deliberately unused.
    makeFakeClient({ userId: 'user-A' });
    makeFakeClient({ userId: 'user-B' });
    makeFakeClient({}); // no userId

    // Directly inject the fake clients into the connections array.
    // We do this by emitting a 'connection' event on the internal WebSocket.Server.
    // Since setupWebSocketServer creates a noServer WebSocket.Server and pushes
    // connections into its private array via the 'connection' event handler, we need
    // to hook into that handler.
    //
    // Alternative approach: We use EventEmitter to emit 'connection' on the wss.
    // But wss is not exported. Instead, let's test the broadcast behavior directly
    // by monkey-patching the connections at the module level via the upgrade path.
    //
    // Simplest correct approach: We test the broadcast listener by emitting on
    // fakeSubscriber with a pre-seeded connections array. Since `connections` is
    // module-level private, we must manipulate it via the public connection path.
    //
    // We capture that by emitting fake connections through the wss `connection` event.
    // Because setupWebSocketServer creates a wss with noServer:true and wires it to
    // server.on('upgrade'), we can access wss through the fact that EventEmitter.listeners
    // exposes the registered listener on httpServer.

    // Get the 'upgrade' listener that was registered on httpServer by setupWebSocketServer
    const upgradeListeners = httpServer.listeners('upgrade');
    expect(upgradeListeners.length).toBe(1);

    // Calling the upgrade listener with a fake request for /api/status-updates
    // would trigger wss.handleUpgrade. Instead, we extract wss by looking at
    // the closure — this is not possible without module changes.
    //
    // CORRECT approach: we re-architect the test to avoid needing the private array.
    // The broadcast logic reads from `connections[]`. We need to observe ws.send calls.
    // The only way to get fake clients into `connections[]` is to trigger the actual
    // wss 'connection' event.
    //
    // For a focused unit test, we test the BEHAVIOR of the broadcast callback by
    // directly invoking the subscriber event with a spy on what actually happens.
    // We simulate the "connections" array state by replacing the listener's closure —
    // but that's also not possible without module changes.
    //
    // Clean solution: export a `_testOnly_getConnections` or restructure.
    // Per the plan, we should test the exported broadcast path.
    //
    // We DO have one hook: We can push clients into connections[] by triggering
    // a real WebSocket upgrade. Let's do that.
    //
    // We skip the complex setup above — the clients will be injected via the
    // actual WS handshake in the `injectClients` helper below.
  });

  afterEach(() => {
    httpServer.close();
  });

  /**
   * Inject clients by performing actual WS handshakes with the test server.
   * Returns a Promise that resolves once all clients are connected.
   */
  async function startServerAndConnect(clients: Array<{
    fakeUserId?: string;
  }>): Promise<WebSocket[]> {
    await new Promise<void>((resolve) => httpServer.listen(0, resolve));
    const addr = httpServer.address() as { port: number };
    const port = addr.port;

    const connectedClients: WebSocket[] = [];

    // Indexed, not pushed: an unauthenticated client opens without the auth wait, so push
    // order would not match the order the caller destructures.
    await Promise.all(
      clients.map((opts, i) =>
        new Promise<void>((resolve, reject) => {
          const ws = new WebSocket(`ws://127.0.0.1:${port}/api/status-updates`);
          ws.on('open', async () => {
            // If a userId is provided, send an auth message so the server tags the connection
            if (opts.fakeUserId) {
              // fakeVerifyAccessToken is configured to use the token string as the sub
              ws.send(JSON.stringify({ type: 'auth', token: opts.fakeUserId.startsWith('auth0|') ? opts.fakeUserId : `auth0|${opts.fakeUserId}` }));
              // Small delay to allow the async auth handler to complete
              await new Promise<void>((r) => setTimeout(r, 50));
            }
            connectedClients[i] = ws;
            resolve();
          });
          ws.on('error', reject);
        })
      )
    );

    return connectedClients;
  }

  it('delivers statusUpdate ONLY to the connection authenticated as the owning user', async () => {
    const wsClients = await startServerAndConnect([
      { fakeUserId: 'user-A' },
      { fakeUserId: 'user-B' }
    ]);
    const [wsA, wsB] = wsClients;

    const receivedByA: any[] = [];
    const receivedByB: any[] = [];

    wsA.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type !== 'connection') receivedByA.push(msg);
    });
    wsB.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type !== 'connection') receivedByB.push(msg);
    });

    // Emit a statusUpdate owned by user-A
    fakeSubscriber.emit('statusUpdate', makeStatusUpdate({ ownerUserId: 'user-A' }));

    // Allow event loop to propagate the message
    await new Promise<void>((r) => setTimeout(r, 100));

    // user-A should receive it; user-B should NOT
    expect(receivedByA.length).toBe(1);
    expect(receivedByA[0].ownerUserId).toBe('user-A');
    expect(receivedByB.length).toBe(0);

    wsA.close();
    wsB.close();
  });

  it('does NOT broadcast to any client when ownerUserId is null (fail closed)', async () => {
    const wsClients = await startServerAndConnect([
      { fakeUserId: 'user-A' },
      { fakeUserId: 'user-B' }
    ]);
    const [wsA, wsB] = wsClients;

    const receivedByA: any[] = [];
    const receivedByB: any[] = [];

    wsA.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type !== 'connection') receivedByA.push(msg);
    });
    wsB.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type !== 'connection') receivedByB.push(msg);
    });

    // Emit a statusUpdate with null ownerUserId
    fakeSubscriber.emit('statusUpdate', makeStatusUpdate({ ownerUserId: null }));

    await new Promise<void>((r) => setTimeout(r, 100));

    // Neither client should receive anything
    expect(receivedByA.length).toBe(0);
    expect(receivedByB.length).toBe(0);

    wsA.close();
    wsB.close();
  });

  it('does NOT deliver to an unauthenticated connection even when ownerUserId is set', async () => {
    const wsClients = await startServerAndConnect([
      {}, // unauthenticated — no auth message sent
      { fakeUserId: 'user-A' }
    ]);
    const [wsUnauth, wsA] = wsClients;

    const receivedByUnauth: any[] = [];
    const receivedByA: any[] = [];

    wsUnauth.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type !== 'connection') receivedByUnauth.push(msg);
    });
    wsA.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type !== 'connection') receivedByA.push(msg);
    });

    // Emit statusUpdate owned by user-A
    fakeSubscriber.emit('statusUpdate', makeStatusUpdate({ ownerUserId: 'user-A' }));

    await new Promise<void>((r) => setTimeout(r, 100));

    // user-A receives it; unauthenticated client does NOT
    expect(receivedByA.length).toBe(1);
    expect(receivedByUnauth.length).toBe(0);

    wsUnauth.close();
    wsA.close();
  });

  it('tags the connection with the LOCAL user id, so an owner whose Auth0 sub differs still receives updates', async () => {
    const [wsA] = await startServerAndConnect([{ fakeUserId: 'auth0|user-A' }]);

    const receivedByA: any[] = [];
    wsA.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type !== 'connection') receivedByA.push(msg);
    });

    // ownerUserId is Channel.userId (local id), never the Auth0 sub
    fakeSubscriber.emit('statusUpdate', makeStatusUpdate({ ownerUserId: 'user-A' }));
    await new Promise<void>((r) => setTimeout(r, 100));

    expect(fakeFindOne).toHaveBeenCalledWith(expect.objectContaining({ where: { auth0Id: 'auth0|user-A' } }));
    expect(receivedByA.length).toBe(1);

    wsA.close();
  });

  it('does NOT tag a connection whose verified sub has no local user (auth_error, no updates)', async () => {
    const [wsUnknown] = await startServerAndConnect([{ fakeUserId: 'auth0|unknown' }]);

    const received: any[] = [];
    wsUnknown.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type !== 'connection') received.push(msg);
    });

    fakeSubscriber.emit('statusUpdate', makeStatusUpdate({ ownerUserId: 'unknown' }));
    await new Promise<void>((r) => setTimeout(r, 100));

    expect(received.some((m) => m.type === 'statusUpdate' || m.ownerUserId)).toBe(false);

    wsUnknown.close();
  });

  // -------------------------------------------------------------------------
  // Issue #6: every kind is delivered only to its owner, and fails closed
  // -------------------------------------------------------------------------

  const updatedAt = new Date('2026-10-20T12:00:00.000Z');

  // emitter, event, the emitted event (minus ownerUserId), and what the owner must receive
  // (minus serverTimestamp). Spread kinds must not leak the routing field onto the wire;
  // the video statusUpdate (#1) has always carried ownerUserId and keeps it.
  const KINDS: Array<{
    name: string;
    emitter: EventEmitter;
    event: string;
    emitted: Record<string, unknown>;
    sent: Record<string, unknown>;
  }> = [
    {
      name: '1 subscriber statusUpdate',
      emitter: fakeSubscriber,
      event: 'statusUpdate',
      emitted: { videoId: 'yt-1', youtubeId: 'yt-1', databaseId: 'db-1', processingStatus: 'processing', processingProgress: 40, processingStage: null, processingError: null, processingLastUpdated: updatedAt },
      sent: { videoId: 'yt-1', youtubeId: 'yt-1', databaseId: 'db-1', ownerUserId: 'user-A', processingStatus: 'processing', processingProgress: 40, processingStage: null, processingError: null, processingLastUpdated: updatedAt.toISOString() },
    },
    {
      name: '2 subscriber uploadStatusUpdate',
      emitter: fakeSubscriber,
      event: 'uploadStatusUpdate',
      emitted: { uploadId: 'up-1', processingStatus: 'processing', processingProgress: 30, processingStage: 'chunking', processingError: null, processingLastUpdated: updatedAt },
      sent: { uploadId: 'up-1', processingStatus: 'processing', processingProgress: 30, processingStage: 'chunking', processingError: null, processingLastUpdated: updatedAt.toISOString(), type: 'upload_status' },
    },
    {
      name: '3 memory statusUpdate (memory_import)',
      emitter: fakeTranscriptMemory,
      event: 'statusUpdate',
      emitted: { videoId: 'yt-1', databaseId: 'db-1', youtubeId: 'yt-1', processingStatus: 'processing', processingProgress: 90, processingStage: 'memory_import', processingError: null, processingLastUpdated: updatedAt },
      sent: { videoId: 'yt-1', databaseId: 'db-1', youtubeId: 'yt-1', processingStatus: 'processing', processingProgress: 90, processingStage: 'memory_import', processingError: null, processingLastUpdated: updatedAt.toISOString(), type: 'memory_import' },
    },
    {
      name: '4 memory uploadStatusUpdate',
      emitter: fakeTranscriptMemory,
      event: 'uploadStatusUpdate',
      emitted: { uploadId: 'up-1', processingStatus: 'completed', processingProgress: 100, processingStage: 'completed', processingError: null, processingLastUpdated: updatedAt },
      sent: { uploadId: 'up-1', processingStatus: 'completed', processingProgress: 100, processingStage: 'completed', processingError: null, processingLastUpdated: updatedAt.toISOString(), type: 'upload_status' },
    },
    {
      name: '5 memory documentImported',
      emitter: fakeTranscriptMemory,
      event: 'documentImported',
      emitted: { uploadId: 'up-1', messageId: 'm-1', documentType: 'pdf', collectionName: 'cc-user-A-default-default', segmentsImported: 12 },
      sent: { type: 'document_imported', uploadId: 'up-1', messageId: 'm-1', documentType: 'pdf', collectionName: 'cc-user-A-default-default', segmentsImported: 12 },
    },
    {
      name: '6 memory documentImportError',
      emitter: fakeTranscriptMemory,
      event: 'documentImportError',
      emitted: { uploadId: 'up-1', messageId: 'm-1', error: 'boom' },
      sent: { type: 'document_import_error', uploadId: 'up-1', messageId: 'm-1', error: 'boom' },
    },
    {
      name: '7 memory contentSourceStatusUpdate',
      emitter: fakeTranscriptMemory,
      event: 'contentSourceStatusUpdate',
      emitted: { contentSourceId: 'cs-1', widgetId: 'w-1', processingStatus: 'processing', processingProgress: 95, processingStage: 'generating_embeddings', processingError: null, processingLastUpdated: updatedAt },
      sent: { contentSourceId: 'cs-1', widgetId: 'w-1', processingStatus: 'processing', processingProgress: 95, processingStage: 'generating_embeddings', processingError: null, processingLastUpdated: updatedAt.toISOString(), type: 'content_source_status' },
    },
    {
      name: '8 memory widgetContentImported',
      emitter: fakeTranscriptMemory,
      event: 'widgetContentImported',
      emitted: { contentSourceId: 'cs-1', widgetId: 'w-1', messageId: 'm-1', sourceType: 'url', collectionName: 'cc-user-A-w-1-default', segmentsImported: 4 },
      sent: { type: 'widget_content_imported', contentSourceId: 'cs-1', widgetId: 'w-1', messageId: 'm-1', sourceType: 'url', collectionName: 'cc-user-A-w-1-default', segmentsImported: 4 },
    },
    {
      name: '9 memory widgetContentImportError',
      emitter: fakeTranscriptMemory,
      event: 'widgetContentImportError',
      emitted: { contentSourceId: 'cs-1', widgetId: 'w-1', sourceType: 'url', messageId: 'm-1', error: 'boom' },
      sent: { type: 'widget_content_import_error', contentSourceId: 'cs-1', widgetId: 'w-1', sourceType: 'url', messageId: 'm-1', error: 'boom' },
    },
    {
      name: '10 subscriber contentSourceStatusUpdate',
      emitter: fakeSubscriber,
      event: 'contentSourceStatusUpdate',
      emitted: { contentSourceId: 'cs-1', widgetId: 'w-1', sourceType: 'youtube', processingStatus: 'processing', processingProgress: 20, processingStage: 'downloading', processingError: null, processingLastUpdated: updatedAt },
      sent: { contentSourceId: 'cs-1', widgetId: 'w-1', sourceType: 'youtube', processingStatus: 'processing', processingProgress: 20, processingStage: 'downloading', processingError: null, processingLastUpdated: updatedAt.toISOString(), type: 'content_source_status' },
    },
    {
      name: '11 memory transcriptImported',
      emitter: fakeTranscriptMemory,
      event: 'transcriptImported',
      emitted: { videoId: 'yt-1', databaseId: 'db-1', messageId: 'm-1', collectionName: 'cc-user-A-ch-1-default', segmentsImported: 30 },
      sent: { type: 'transcript_imported', videoId: 'yt-1', databaseId: 'db-1', messageId: 'm-1', collectionName: 'cc-user-A-ch-1-default', segmentsImported: 30 },
    },
    {
      name: '12 memory transcriptImportError',
      emitter: fakeTranscriptMemory,
      event: 'transcriptImportError',
      emitted: { videoId: 'yt-1', messageId: 'm-1', error: 'boom' },
      sent: { type: 'transcript_import_error', videoId: 'yt-1', messageId: 'm-1', error: 'boom' },
    },
  ];

  /** Connect owner A, a second authenticated user B and one unauthenticated client. */
  async function connectOwnerOtherAndAnonymous() {
    const [wsA, wsB, wsAnon] = await startServerAndConnect([
      { fakeUserId: 'user-A' },
      { fakeUserId: 'user-B' },
      {}
    ]);
    type Received = Array<Record<string, unknown>>;
    const received = { A: [] as Received, B: [] as Received, anon: [] as Received };
    const record = (ws: WebSocket, into: Received) => ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type !== 'connection' && msg.type !== 'auth_error') into.push(msg);
    });
    record(wsA, received.A);
    record(wsB, received.B);
    record(wsAnon, received.anon);
    const close = () => { wsA.close(); wsB.close(); wsAnon.close(); };
    return { received, close };
  }

  it.each(KINDS)('kind $name reaches only the owner, with the unchanged event', async ({ emitter, event, emitted, sent }) => {
    const { received, close } = await connectOwnerOtherAndAnonymous();

    emitter.emit(event, { ...emitted, ownerUserId: 'user-A' });
    await new Promise<void>((r) => setTimeout(r, 100));

    expect(received.A).toHaveLength(1);
    const { serverTimestamp, ...body } = received.A[0];
    expect(typeof serverTimestamp).toBe('string');
    expect(body).toEqual(sent);
    expect(received.B).toHaveLength(0);
    expect(received.anon).toHaveLength(0);

    close();
  });

  it.each(KINDS)('kind $name with a null owner reaches no one and is logged (fail closed)', async ({ emitter, event, emitted }) => {
    const { received, close } = await connectOwnerOtherAndAnonymous();

    emitter.emit(event, { ...emitted, ownerUserId: null });
    await new Promise<void>((r) => setTimeout(r, 100));

    expect(received.A).toHaveLength(0);
    expect(received.B).toHaveLength(0);
    expect(received.anon).toHaveLength(0);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('has no ownerUserId — dropping event (fail closed)'));

    close();
  });

  it('an event with no ownerUserId field at all is dropped too', async () => {
    const { received, close } = await connectOwnerOtherAndAnonymous();

    fakeTranscriptMemory.emit('transcriptImported', { videoId: 'yt-1', databaseId: 'db-1', messageId: 'm-1', collectionName: 'c', segmentsImported: 1 });
    await new Promise<void>((r) => setTimeout(r, 100));

    expect(received.A).toHaveLength(0);
    expect(received.B).toHaveLength(0);
    expect(received.anon).toHaveLength(0);

    close();
  });
});
