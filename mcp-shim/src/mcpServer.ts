// Builds an MCP server instance for a single request. The shim is stateless:
// there is no shared server, no session store, no per-session memory. A fresh
// McpServer is created per HTTP request, with the caller's API key and the
// incoming correlation id captured in the tool handlers' closure, then torn
// down when the request completes.
//
// Capabilities advertised: tools only. No resources/prompts/sampling — those
// are the "promote to a full stateful MCP server" milestone, not this one.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { TOOLS } from './tools';
import { V1Client } from './v1Client';
import { toToolResult, transportErrorResult, ToolResult } from './result';

export const SERVER_NAME = 'llmexpert-mcp-shim';
export const SERVER_VERSION = '0.1.0';

export interface BuildServerOptions {
  v1Client: V1Client;
  /** API key from the MCP request's `Authorization: Bearer <key>` (forwarded to /v1 as X-API-Key). */
  apiKey?: string;
  /** Correlation id from the /mcp gateway hop, propagated to the /v1 call. */
  requestId?: string;
}

export function buildMcpServer(opts: BuildServerOptions): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      capabilities: { tools: {} },
      instructions:
        'Thin, stateless bridge to the LLMExpert.io /v1 API. Each tool maps 1:1 onto a ' +
        '/v1 endpoint. Present your /v1 API key as `Authorization: Bearer <key>`; it is ' +
        'forwarded unchanged so the same scopes, rate limits, and spend caps apply.',
    },
  );

  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputShape,
        annotations: {
          title: tool.title,
          readOnlyHint: tool.readOnly,
          // Every tool reaches the public /v1 API over the network.
          openWorldHint: true,
        },
      },
      async (args: Record<string, unknown>): Promise<ToolResult> => {
        const mapped = tool.toRequest(args ?? {});
        try {
          const res = await opts.v1Client.request({
            ...mapped,
            apiKey: opts.apiKey,
            requestId: opts.requestId,
          });
          return toToolResult(res);
        } catch (err) {
          return transportErrorResult(err);
        }
      },
    );
  }

  return server;
}
