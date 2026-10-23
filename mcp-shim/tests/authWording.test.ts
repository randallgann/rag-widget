// Issue #24: auth failures in MCP terms. An MCP caller presents `Authorization: Bearer`, never
// /v1's X-API-Key, so a /v1 401 (and a 403 refusing the key itself) is reworded by what the request
// presented. The shim still forwards everything (D1); the x402 results are unchanged.

import { MCP_PAYMENT_META_KEY } from '@x402/mcp';
import { encodePaymentRequiredHeader } from '@x402/core/http';
import type { PaymentPayload, PaymentRequired } from '@x402/core/types';
import { startHarness, connectClient, jsonResponse } from './helpers';
import { authStateOf, extractCredential } from '../src/httpServer';
import { toToolResult } from '../src/result';
import { V1Response } from '../src/v1Client';

interface Result {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

const problem = (status: number, detail: string, instance = 'req_1') =>
  jsonResponse(status, { type: 'https://api.llmexpert.io/errors/x', title: status === 401 ? 'Unauthorized' : 'Forbidden', status, detail, instance });

/** Call `tool` once with the given headers against a /v1 that answers `res`. */
async function call(res: V1Response, headers?: Record<string, string>, tool = 'get_usage', args: Record<string, unknown> = {},
  meta?: Record<string, unknown>): Promise<{ result: Result; calls: number }> {
  const harness = await startHarness(() => res);
  const client = await connectClient(harness.url, undefined, headers);
  try {
    const result = (await client.callTool({ name: tool, arguments: args, ...(meta ? { _meta: meta } : {}) })) as Result;
    return { result, calls: harness.calls.length };
  } finally {
    await client.close();
    await harness.close();
  }
}

describe('authStateOf', () => {
  it.each([
    [undefined, 'none'],
    ['', 'malformed'],
    ['Bearer', 'malformed'],
    ['Bearer    ', 'malformed'],
    ['Basic abc', 'malformed'],
    ['Bearer llm_live_x', 'api_key'],
    ['bearer ct_x', 'collection_token'],
  ])('%p → %s', (header, state) => {
    expect(authStateOf(header, extractCredential(header))).toBe(state);
  });
});

describe('401 wording by what the request presented', () => {
  it('no Authorization header: names Authorization: Bearer, never X-API-Key; the original detail is kept aside', async () => {
    const { result, calls } = await call(problem(401, 'Missing X-API-Key header.'));
    expect(calls).toBe(1); // forwarded, not rejected by the shim (D1)
    expect(result.isError).toBe(true);
    const [first] = result.content[0].text.split('\n');
    expect(first).toBe('Authentication required: send the header "Authorization: Bearer <your LLMExpert API key>" with the MCP request '
      + "(a ct_ collection token works for that collection's reads). Without a key, only transcribe, query_collection and search_talks "
      + 'can be paid per call with x402. (upstream HTTP 401; request id req_1)');
    expect(first).not.toContain('X-API-Key');
    expect(result.structuredContent).toMatchObject({ status: 401, detail: expect.stringContaining('Authorization: Bearer'),
      upstream_detail: 'Missing X-API-Key header.', instance: 'req_1' });
  });

  it.each([
    ['an empty Bearer', { Authorization: 'Bearer ' }],
    ['another scheme', { Authorization: 'Basic abc' }],
  ])('%s: the malformed-header text', async (_label, headers) => {
    const { result } = await call(problem(401, 'Missing X-API-Key header.'), headers);
    expect(result.isError).toBe(true);
    expect(result.content[0].text.split('\n')[0]).toBe('The Authorization header was empty or not a Bearer token. '
      + 'Send "Authorization: Bearer <your LLMExpert API key>". (upstream HTTP 401; request id req_1)');
    expect(result.structuredContent).toMatchObject({ upstream_detail: 'Missing X-API-Key header.' });
  });

  it.each([
    ['Invalid API key.', 'unknown key'],
    ['API key has been revoked.', 'revoked'],
    ['API key has expired.', 'expired'],
    ['Something new.', 'Something new.'],
  ])('a Bearer API key refused with %p: reason %p', async (detail, reason) => {
    const { result } = await call(problem(401, detail), { Authorization: 'Bearer llm_live_synthetic' });
    expect(result.content[0].text.split('\n')[0]).toBe(
      `The Bearer API key was not accepted: ${reason}. Check the key or create a new one in the dashboard. (upstream HTTP 401; request id req_1)`);
    expect(result.structuredContent).toMatchObject({ upstream_detail: detail });
  });

  it('a ct_ token refused: the collection-token text; no instance, no request id', async () => {
    const res = jsonResponse(401, { title: 'Unauthorized', status: 401, detail: 'Invalid or revoked collection token.' });
    const { result } = await call(res, { Authorization: 'Bearer ct_synthetic' }, 'get_status', { job_id: 'job_1' });
    expect(result.content[0].text.split('\n')[0]).toBe('The ct_ collection token was not accepted (invalid or revoked). (upstream HTTP 401)');
    expect(result.structuredContent).toEqual({ title: 'Unauthorized', status: 401,
      detail: 'The ct_ collection token was not accepted (invalid or revoked).', upstream_detail: 'Invalid or revoked collection token.' });
  });

  it('the problem JSON block stays below the guidance, with the original detail', async () => {
    const res = problem(401, 'Missing X-API-Key header.');
    const { result } = await call(res);
    expect(result.content[0].text.split('\n').slice(1).join('\n')).toBe(JSON.stringify(res.body, null, 2));
  });

  it.each(['Missing or invalid gateway credentials.', 'Missing or malformed gateway principal headers.'])(
    'a gateway-internal 401 (%p) keeps its text and says it is server-side', async (detail) => {
      const res = problem(401, detail);
      const { result } = await call(res, { Authorization: 'Bearer llm_live_synthetic' });
      expect(result.isError).toBe(true);
      expect(result.content[0].text.split('\n')[0]).toBe(
        `/v1 request failed — HTTP 401 Unauthorized. ${detail} This is a server-side error, not your credential. (request id: req_1)`);
      expect(result.structuredContent).toEqual(res.body);
    });
});

describe('403 wording', () => {
  it("a key-scope 403 (\"This key …\") becomes the Bearer scope text with the upstream detail", async () => {
    const detail = "This key does not have the 'write' scope.";
    const { result } = await call(problem(403, detail), { Authorization: 'Bearer llm_live_synthetic' });
    expect(result.content[0].text.split('\n')[0]).toBe(
      `Your Bearer API key is valid but not allowed here: ${detail} (upstream HTTP 403; request id req_1)`);
    expect(result.structuredContent).toMatchObject({ detail: `Your Bearer API key is valid but not allowed here: ${detail}`, upstream_detail: detail });
  });

  it('any other 403 keeps /v1 wording', async () => {
    const res = problem(403, "This collection's channel is not visible to you.");
    const { result } = await call(res, { Authorization: 'Bearer llm_live_synthetic' });
    expect(result).toEqual(toToolResult(res));
  });
});

describe('x402 results are unchanged (byte for byte against the no-authState rendering)', () => {
  const REQUIRED = {
    x402Version: 2, error: 'Payment required',
    resource: { url: 'http://localhost:8080/v1/transcribe', description: 'transcribe', mimeType: 'application/json' },
    accepts: [{ scheme: 'exact', network: 'eip155:84532', amount: '100000', asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
      payTo: '0x1111111111111111111111111111111111111111', maxTimeoutSeconds: 120, extra: { name: 'USDC', version: '2' } }],
  } as PaymentRequired;
  const PAYLOAD = {
    x402Version: 2, resource: REQUIRED.resource, accepted: REQUIRED.accepts[0],
    payload: { signature: `0x${'ab'.repeat(65)}`, authorization: { from: '0x2222222222222222222222222222222222222222',
      to: '0x1111111111111111111111111111111111111111', value: '100000', validAfter: '0', validBefore: '9999999999', nonce: `0x${'4e'.repeat(32)}` } },
  } as PaymentPayload;

  it('keyless transcribe → the 402 PaymentRequired result', async () => {
    const res: V1Response = { ...jsonResponse(402, REQUIRED), paymentHeaders: { required: encodePaymentRequiredHeader(REQUIRED) } };
    const { result } = await call(res, undefined, 'transcribe', { url: 'https://youtu.be/dQw4w9WgXcQ' });
    expect(result).toEqual(toToolResult(res));
    expect(result.content[0].text).toBe(JSON.stringify(REQUIRED));
    expect(result.structuredContent).toEqual(REQUIRED);
    expect(result._meta).toBeUndefined();
  });

  it('keyless paid retry → the ownership 403 as /v1 words it', async () => {
    const res = problem(403, 'This collection is not owned by the paying address.');
    const { result } = await call(res, undefined, 'query_collection', { collection_id: 'col_1', query: 'q' }, { [MCP_PAYMENT_META_KEY]: PAYLOAD });
    expect(result).toEqual(toToolResult(res));
    expect(result.content[0].text).toContain('/v1 request failed — HTTP 403 Forbidden. This collection is not owned by the paying address.');
    expect(result.structuredContent).toEqual(res.body);
  });
});
