// Maps a /v1 HTTP response into an MCP tool result. Success bodies are
// returned as content (plus structuredContent for object bodies); /v1
// problem+json errors (401/402/403/404/429/501, …) are surfaced as MCP tool
// errors (isError: true) with the status, title and detail preserved so the
// agent sees a meaningful failure — over-budget 402, scope 403, 501 reserved
// source type, etc.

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

/** Format a successful (2xx) /v1 response as tool content. */
function ok(res: V1Response): ToolResult {
  const pretty = res.isJson ? JSON.stringify(res.body, null, 2) : String(res.body ?? '');
  const result: ToolResult = { content: textBlock(pretty) };
  if (isPlainObject(res.body)) result.structuredContent = res.body;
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
  return { content: textBlock(parts.join(' ').replace(' \n', '\n')), isError: true };
}

export function toToolResult(res: V1Response): ToolResult {
  return res.ok ? ok(res) : fail(res);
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
