// Maps a /v1 HTTP response into an MCP tool result. Success bodies are
// returned as content (plus structuredContent for object bodies); /v1
// problem+json errors (401/402/403/404/429/501, …) are surfaced as MCP tool
// errors (isError: true) with the status, title and detail preserved so the
// agent sees a meaningful failure — over-budget 402, scope 403, 501 reserved
// source type, etc.
//
// x402 over MCP (T4 R2, specs/transports-v2/mcp.md): a /v1 402 whose body is an x402 v2
// PaymentRequired becomes `isError` with that object as structuredContent and its JSON as the
// text; a PAYMENT-RESPONSE header becomes `_meta['x402/payment-response']`. Every other error
// keeps its problem body as structuredContent and never carries `accepts`, so no x402 client
// takes a 409 replay or a 502 unknown settle for a new price and pays twice.

import { MCP_PAYMENT_RESPONSE_META_KEY } from '@x402/mcp';
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from '@x402/core/http';
import { V1Response } from './v1Client';

export interface ToolResult {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  // MCP CallToolResult carries an open index signature (for _meta etc.).
  [key: string]: unknown;
}

interface Problem {
  type?: string;
  title?: string;
  status?: number;
  detail?: string;
  instance?: string;
  errors?: Array<{ field?: string; message?: string }>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textBlock(text: string): ToolResult['content'] {
  return [{ type: 'text', text }];
}

/** A one-line warning with no header, payload or receipt in it. */
function warn(message: string): void {
  // eslint-disable-next-line no-console
  console.warn(`[mcp-shim] ${message}`);
}

/** The settlement receipt from PAYMENT-RESPONSE as result `_meta`, or nothing. */
function receiptMeta(res: V1Response): Record<string, unknown> | undefined {
  const header = res.paymentHeaders?.response;
  if (!header) return undefined;
  try {
    return { [MCP_PAYMENT_RESPONSE_META_KEY]: decodePaymentResponseHeader(header) };
  } catch {
    warn('PAYMENT-RESPONSE header did not decode; receipt omitted.');
    return undefined;
  }
}

/** /v1's x402 v2 PaymentRequired: a 402 whose JSON body is the object itself (T3 R6). */
function isPaymentRequired(res: V1Response): res is V1Response & { body: Record<string, unknown> } {
  return res.status === 402 && res.isJson && isPlainObject(res.body)
    && res.body.x402Version === 2 && Array.isArray(res.body.accepts);
}

/** The PaymentRequired tool result: both structuredContent and the stringified text (spec). */
function paymentRequired(res: V1Response & { body: Record<string, unknown> }): ToolResult {
  const header = res.paymentHeaders?.required;
  if (header) {
    // The body is the source; the header is a cross-check only.
    try {
      if (JSON.stringify(decodePaymentRequiredHeader(header).accepts) !== JSON.stringify(res.body.accepts)) {
        warn('PAYMENT-REQUIRED header and 402 body differ in accepts; using the body.');
      }
    } catch {
      warn('PAYMENT-REQUIRED header did not decode; using the 402 body.');
    }
  }
  const result: ToolResult = { content: textBlock(JSON.stringify(res.body)), structuredContent: res.body, isError: true };
  const meta = receiptMeta(res); // a refused settle
  if (meta) result._meta = meta;
  return result;
}

/** Format a successful (2xx) /v1 response as tool content. */
function ok(res: V1Response): ToolResult {
  const pretty = res.isJson ? JSON.stringify(res.body, null, 2) : String(res.body ?? '');
  const result: ToolResult = { content: textBlock(pretty) };
  if (isPlainObject(res.body)) result.structuredContent = res.body;
  const meta = receiptMeta(res);
  if (meta) result._meta = meta;
  return result;
}

/** Format a non-2xx /v1 response as an MCP tool error, preserving the problem detail. */
function fail(res: V1Response): ToolResult {
  const problem: Problem = isPlainObject(res.body) ? (res.body as Problem) : {};
  const title = problem.title ?? httpReason(res.status);
  const parts = [`/v1 request failed — HTTP ${res.status} ${title}.`];
  if (problem.detail) parts.push(problem.detail);
  if (problem.errors && problem.errors.length) {
    parts.push(
      'Field errors: ' +
        problem.errors.map((e) => `${e.field ?? '?'}: ${e.message ?? ''}`.trim()).join('; '),
    );
  }
  if (problem.instance) parts.push(`(request id: ${problem.instance})`);
  // Include the raw problem body so agents/tools can inspect the full detail.
  if (res.isJson) parts.push(`\n${JSON.stringify(res.body, null, 2)}`);
  const result: ToolResult = { content: textBlock(parts.join(' ').replace(' \n', '\n')), isError: true };
  // The problem body survives for the agent (payment_id, tx_hash, nonce, pay_to, amount_atomic on
  // a 409/502), minus any `accepts`: only a real PaymentRequired may look like a price.
  if (isPlainObject(res.body)) {
    const { accepts: _accepts, ...rest } = res.body;
    result.structuredContent = rest;
  }
  return result;
}

export function toToolResult(res: V1Response): ToolResult {
  if (res.ok) return ok(res);
  return isPaymentRequired(res) ? paymentRequired(res) : fail(res);
}

/** A tool error the shim decides itself (no /v1 call was made). */
export function errorResult(text: string): ToolResult {
  return { content: textBlock(text), isError: true };
}

/** Format a transport-level failure (timeout, network, abort) reaching /v1. */
export function transportErrorResult(err: unknown): ToolResult {
  const aborted =
    typeof err === 'object' && err !== null && (err as { name?: string }).name === 'AbortError';
  const detail = aborted
    ? 'The upstream /v1 request timed out.'
    : `Could not reach the /v1 API: ${err instanceof Error ? err.message : String(err)}`;
  return { content: textBlock(`/v1 request failed — ${detail}`), isError: true };
}

function httpReason(status: number): string {
  const reasons: Record<number, string> = {
    400: 'Bad Request',
    401: 'Unauthorized',
    402: 'Payment Required',
    403: 'Forbidden',
    404: 'Not Found',
    409: 'Conflict',
    429: 'Too Many Requests',
    501: 'Not Implemented',
  };
  return reasons[status] ?? 'Error';
}
