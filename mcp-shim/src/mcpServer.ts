// Builds an MCP server instance for a single request. The shim is stateless:
// there is no shared server, no session store, no per-session memory. A fresh
// McpServer is created per HTTP request, with the caller's credential and the
// incoming correlation id captured in the tool handlers' closure, then torn
// down when the request completes.
//
// Capabilities advertised: tools only. No resources/prompts/sampling — those
// are the "promote to a full stateful MCP server" milestone, not this one.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { MCP_PAYMENT_META_KEY } from '@x402/mcp';
import { encodePaymentSignatureHeader } from '@x402/core/http';
import type { PaymentPayload } from '@x402/core/types';
import { TOOLS } from './tools';
import { V1Client, V1Credential } from './v1Client';
import { toToolResult, transportErrorResult, errorResult, ToolResult, AuthState } from './result';

export const SERVER_NAME = 'llmexpert-mcp-shim';
export const SERVER_VERSION = '0.3.2';

export interface BuildServerOptions {
  v1Client: V1Client;
  /**
   * Credential from the MCP request's `Authorization: Bearer <value>`: an API key (forwarded to
   * /v1 as X-API-Key) or a `ct_` collection token (forwarded as Authorization: Bearer).
   */
  credential?: V1Credential;
  /** How the request authenticated, used only to word 401/403 results in MCP terms (issue #24). */
  authState?: AuthState;
  /** Correlation id from the /mcp gateway hop, propagated to the /v1 call. */
  requestId?: string;
  /** The inbound `X-Forwarded-For`, forwarded verbatim on every /v1 call (T4 R3). */
  forwardedFor?: string;
}

/** A payment the shim can forward: an object claiming x402 v2. /v1 verifies everything else. */
function isV2Payload(value: unknown): value is PaymentPayload {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && (value as { x402Version?: unknown }).x402Version === 2;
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
        'accepted the same way for `get_status` and `get_transcript`. Charges come from the ' +
        "key owner's prepaid dollar balance: `transcribe`, `add_sources`, `add_source`, `query_collection`, " +
        '`search_talks` and `query_channel` are charged; call `quote` first for the exact ' +
        'price, then poll `get_status` every 10–30 s until the job is completed, partial or failed. ' +
        'Without an API key, `transcribe`, `query_collection` and `search_talks` are payable in USDC via x402: ' +
        "retry the payment-required result with `_meta['x402/payment']`; never pay again on a 409 or 502.",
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
      async (args: Record<string, unknown>, extra): Promise<ToolResult> => {
        // x402 over MCP (T4 R1/R2): the shim translates the payment into PAYMENT-SIGNATURE and
        // never verifies or settles; /v1 does. A payment it cannot forward makes no /v1 call.
        const payment = (extra?._meta as Record<string, unknown> | undefined)?.[MCP_PAYMENT_META_KEY];
        let paymentSignature: string | undefined;
        if (payment !== undefined) {
          if (!tool.payable) return errorResult(`\`${tool.name}\` is not payable by x402; present an API key.`);
          if (!isV2Payload(payment)) return errorResult("`_meta['x402/payment']` is not an x402 v2 PaymentPayload.");
          paymentSignature = encodePaymentSignatureHeader(payment);
        }
        // The same validated args serialise the same body on the unpaid call and the paid
        // retry, so /v1's quote cache (R14) binds the signed amount.
        const mapped = tool.toRequest(args ?? {});
        try {
          const res = await opts.v1Client.request({
            ...mapped,
            credential: opts.credential,
            requestId: opts.requestId,
            forwardedFor: opts.forwardedFor,
            paymentSignature,
          });
          return toToolResult(res, { authState: opts.authState });
        } catch (err) {
          return transportErrorResult(err);
        }
      },
    );
  }

  return server;
}
