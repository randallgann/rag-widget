// Builds an MCP server instance for a single request. The shim is stateless:
// there is no shared server, no session store, no per-session memory. A fresh
// McpServer is created per HTTP request, with the caller's credential and the
// incoming correlation id captured in the tool handlers' closure, then torn
// down when the request completes.
//
// Capabilities advertised: tools only. No resources/prompts/sampling — those
// are the "promote to a full stateful MCP server" milestone, not this one.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { TOOLS } from './tools';
import { V1Client, V1Credential } from './v1Client';
import { toToolResult, transportErrorResult, ToolResult } from './result';

export const SERVER_NAME = 'llmexpert-mcp-shim';
export const SERVER_VERSION = '0.1.0';

export interface BuildServerOptions {
  v1Client: V1Client;
  /**
   * Credential from the MCP request's `Authorization: Bearer <value>`: an API key (forwarded to
   * /v1 as X-API-Key) or a `ct_` collection token (forwarded as Authorization: Bearer).
   */
  credential?: V1Credential;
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
        'forwarded unchanged so the same scopes, rate limits, and spend caps apply. A ' +
        '`ct_` collection token (returned once by `transcribe` or `create_collection`) is ' +
        'accepted the same way for `get_status` and `get_transcript`. `transcribe`, ' +
        '`add_sources` and `query_collection` are charged: call `quote` first for the exact ' +
        'price, then poll `get_status` every 10–30 s until the job is completed, partial or failed.',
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
            credential: opts.credential,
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
