// Test harness: starts the real stateless HTTP app on an ephemeral port with a
// stubbed V1Client, and connects a real MCP client over Streamable HTTP. This
// exercises the true protocol + transport path end-to-end while letting each
// test script the /v1 responses and inspect what the shim forwarded.

import { AddressInfo } from 'net';
import { Server } from 'http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/httpServer';
import { loadConfig } from '../src/config';
import { V1Client, V1Request, V1Response } from '../src/v1Client';

export type RecordedCall = V1Request;

export type V1Handler = (req: V1Request) => V1Response | Promise<V1Response>;

export interface Harness {
  url: URL;
  server: Server;
  /** Every /v1 request the shim made (to assert key/path/body forwarding). */
  calls: RecordedCall[];
  close(): Promise<void>;
}

/** Build a stub V1Client that records calls and returns scripted responses. */
export function stubV1Client(handler: V1Handler): { client: V1Client; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const client: V1Client = {
    async request(req: V1Request): Promise<V1Response> {
      calls.push(req);
      return handler(req);
    },
  };
  return { client, calls };
}

export function jsonResponse(status: number, body: unknown): V1Response {
  return { ok: status >= 200 && status < 300, status, body, isJson: true };
}

/** Start the app with a stubbed v1 client. */
export async function startHarness(handler: V1Handler): Promise<Harness> {
  const { client, calls } = stubV1Client(handler);
  const app = createApp({ config: loadConfig({}), v1Client: client });
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  const url = new URL(`http://127.0.0.1:${port}/mcp`);
  return {
    url,
    server,
    calls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** Connect an MCP client to the harness, optionally presenting a bearer key and extra headers. */
export async function connectClient(url: URL, apiKey?: string, extraHeaders?: Record<string, string>): Promise<Client> {
  const headers: Record<string, string> = { ...(extraHeaders ?? {}) };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const requestInit = Object.keys(headers).length ? { headers } : undefined;
  const transport = new StreamableHTTPClientTransport(url, { requestInit });
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await client.connect(transport);
  return client;
}
