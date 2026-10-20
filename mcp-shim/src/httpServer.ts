// Stateless Streamable HTTP transport for the MCP shim.
//
// Statelessness (B6): every POST /mcp builds a brand-new McpServer +
// transport with `sessionIdGenerator: undefined` (no server-managed session,
// no SSE), handles the single JSON-RPC message, and tears both down. Nothing
// is shared between requests, so the Deployment is horizontally scalable with
// no session affinity — two concurrent requests (even on different replicas)
// are fully independent.
//
// GET/DELETE /mcp are rejected: without sessions there is no SSE stream to
// open and no session to terminate.

import express, { Express, Request, Response } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ShimConfig } from './config';
import { V1Client, V1Credential } from './v1Client';
import { buildMcpServer } from './mcpServer';
import { AuthState } from './result';

export interface AppDeps {
  config: ShimConfig;
  v1Client: V1Client;
}

/**
 * Extract the bearer from `Authorization: Bearer <value>` (scheme case-insensitive) and classify
 * it by prefix only: `ct_…` is a collection token, anything else an API key (T4 R10).
 */
export function extractCredential(header: string | undefined): V1Credential | undefined {
  if (!header) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return undefined;
  const value = match[1].trim();
  return { kind: value.startsWith('ct_') ? 'collection_token' : 'api_key', value };
}

/**
 * How the request authenticated, for wording auth failures (issue #24, D2): no header, a header that
 * is not a non-empty Bearer (`Bearer ` alone, another scheme), or the credential's kind.
 */
export function authStateOf(header: string | undefined, credential: V1Credential | undefined): AuthState {
  if (credential) return credential.kind;
  return header === undefined ? 'none' : 'malformed';
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

/** JSON-RPC error body for method-not-allowed on the stateless transport. */
function methodNotAllowed(res: Response): void {
  res.status(405).json({
    jsonrpc: '2.0',
    error: {
      code: -32000,
      message: 'Method not allowed. This MCP shim is stateless (no SSE / no sessions); use POST.',
    },
    id: null,
  });
}

export function createApp(deps: AppDeps): Express {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // Liveness/readiness — the shim has no backing store, so ready == live.
  app.get(['/healthz', '/mcp/healthz'], (_req: Request, res: Response) => {
    res.status(200).json({ status: 'ok', service: 'mcp-shim' });
  });

  app.post('/mcp', async (req: Request, res: Response) => {
    const authorization = firstHeader(req.headers.authorization);
    const credential = extractCredential(authorization);
    const authState = authStateOf(authorization, credential);
    const requestId = firstHeader(req.headers['x-request-id']);
    // The chain the gateway sent, verbatim; the shim never composes an address itself (T4 R3).
    const forwardedFor = firstHeader(req.headers['x-forwarded-for']);

    // Fresh, isolated server + transport for this request only.
    const server = buildMcpServer({ v1Client: deps.v1Client, credential, authState, requestId, forwardedFor });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // stateless
      enableJsonResponse: true, // plain application/json responses, no SSE
    });

    res.on('close', () => {
      // Tear down per-request resources; nothing persists.
      void transport.close();
      void server.close();
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal error handling MCP request.' },
          id: null,
        });
      }
      // eslint-disable-next-line no-console
      console.error('[mcp-shim] request handling failed:', err);
    }
  });

  // No session-based SSE stream (GET) or session teardown (DELETE) in stateless mode.
  app.get('/mcp', (_req: Request, res: Response) => methodNotAllowed(res));
  app.delete('/mcp', (_req: Request, res: Response) => methodNotAllowed(res));

  return app;
}
