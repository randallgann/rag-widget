// T4-P2: paid MCP. The shim translates x402 between MCP and /v1 and never pays (R1):
// `_meta['x402/payment']` → PAYMENT-SIGNATURE; a /v1 PaymentRequired 402 → `isError` +
// structuredContent + its JSON text; PAYMENT-RESPONSE → `_meta['x402/payment-response']`;
// every other error keeps its problem body and never carries `accepts` (R2). The inbound
// X-Forwarded-For is forwarded verbatim (R3). Every payment, signature and receipt here is synthetic.

import { AddressInfo } from 'net';
import { Server } from 'http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { MCP_PAYMENT_META_KEY, MCP_PAYMENT_RESPONSE_META_KEY, wrapMCPClientWithPayment } from '@x402/mcp';
import type { x402Client } from '@x402/core/client';
import { encodePaymentRequiredHeader, encodePaymentResponseHeader, encodePaymentSignatureHeader } from '@x402/core/http';
import type { PaymentPayload, PaymentRequired, SettleResponse } from '@x402/core/types';
import { startHarness, connectClient, jsonResponse } from './helpers';
import { createApp } from '../src/httpServer';
import { loadConfig } from '../src/config';
import { createV1Client, FetchLike, V1Response } from '../src/v1Client';
import { TOOLS, X402_PAYABLE } from '../src/tools';

const SIG = `0x${'ab'.repeat(65)}`;
const TX = `0x${'cd'.repeat(32)}`;

const REQUIRED: PaymentRequired = {
  x402Version: 2,
  error: 'Payment required',
  resource: { url: 'http://localhost:8080/v1/transcribe', description: 'transcribe', mimeType: 'application/json' },
  accepts: [{
    scheme: 'exact', network: 'eip155:84532', amount: '100000',
    asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', payTo: '0x1111111111111111111111111111111111111111',
    maxTimeoutSeconds: 120, extra: { name: 'USDC', version: '2', quote_id: 'q_synthetic' },
  }],
} as PaymentRequired;

const PAYLOAD: PaymentPayload = {
  x402Version: 2,
  resource: REQUIRED.resource,
  accepted: REQUIRED.accepts[0],
  payload: {
    signature: SIG,
    authorization: {
      from: '0x2222222222222222222222222222222222222222', to: '0x1111111111111111111111111111111111111111',
      value: '100000', validAfter: '0', validBefore: '9999999999', nonce: `0x${'4e'.repeat(32)}`,
    },
  },
} as PaymentPayload;

const SETTLED: SettleResponse = { success: true, transaction: TX, network: 'eip155:84532', payer: '0x2222222222222222222222222222222222222222' } as SettleResponse;
const REFUSED: SettleResponse = { success: false, errorReason: 'insufficient_funds', transaction: '', network: 'eip155:84532' } as SettleResponse;

const JOB = { job_id: 'job_1', collection_id: 'col_1', status: 'queued', collection_token: 'ct_synthetic_returned_once' };

function payment402(withHeader = true, receipt?: SettleResponse): V1Response {
  return {
    ...jsonResponse(402, REQUIRED),
    paymentHeaders: {
      ...(withHeader ? { required: encodePaymentRequiredHeader(REQUIRED) } : {}),
      ...(receipt ? { response: encodePaymentResponseHeader(receipt) } : {}),
    },
  };
}

interface Result {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

// Everything the shim prints in this file, checked for payments, signatures and receipts at the end.
const printed: string[] = [];
const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
  jest.spyOn(console, m).mockImplementation((...a: unknown[]) => { printed.push(a.map(String).join(' ')); }),
);
afterAll(() => {
  const all = printed.join('\n');
  for (const secret of [SIG, SIG.slice(2), TX.slice(2), encodePaymentSignatureHeader(PAYLOAD), encodePaymentResponseHeader(SETTLED)]) {
    expect(all).not.toContain(secret);
  }
  spies.forEach((s) => s.mockRestore());
});

describe('paid MCP: the x402 key constants', () => {
  it('are the transports-v2 MCP spec strings (specs/transports-v2/mcp.md)', () => {
    expect(MCP_PAYMENT_META_KEY).toBe('x402/payment');
    expect(MCP_PAYMENT_RESPONSE_META_KEY).toBe('x402/payment-response');
  });

  it('only transcribe, query_collection and search_talks are payable, and they say how', () => {
    expect(TOOLS.filter((t) => t.payable).map((t) => t.name).sort()).toEqual(['query_collection', 'search_talks', 'transcribe']);
    for (const name of ['transcribe', 'query_collection', 'search_talks']) {
      const d = TOOLS.find((t) => t.name === name)!.description;
      expect(d).toContain(X402_PAYABLE);
      expect(d).not.toContain('API key required');
    }
    expect(X402_PAYABLE).toContain("_meta['x402/payment']");
    expect(X402_PAYABLE).toContain("_meta['x402/payment-response']");
    expect(X402_PAYABLE).toContain('Never pay again after a 409');
    expect(TOOLS.find((t) => t.name === 'transcribe')!.description).toContain('one channel-like source and at most 3 videos');
  });
});

describe('paid MCP: keyless transcribe', () => {
  it('the unpaid call returns the PaymentRequired shape: isError, structuredContent = body, text = its JSON, no _meta', async () => {
    const harness = await startHarness(() => payment402());
    const client = await connectClient(harness.url);
    const result = (await client.callTool({ name: 'transcribe', arguments: { url: 'https://youtu.be/dQw4w9WgXcQ' } })) as Result;

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toEqual(REQUIRED);
    expect(result.content[0].text).toBe(JSON.stringify(REQUIRED));
    expect(result._meta).toBeUndefined();
    expect(harness.calls[0].credential).toBeUndefined(); // no X-API-Key
    expect(harness.calls[0].paymentSignature).toBeUndefined();

    await client.close();
    await harness.close();
  });

  it('the paid retry sends PAYMENT-SIGNATURE and the same body; the 202 receipt lands in _meta', async () => {
    const harness = await startHarness((req) =>
      req.paymentSignature ? { ...jsonResponse(202, JOB), paymentHeaders: { response: encodePaymentResponseHeader(SETTLED) } } : payment402(),
    );
    const client = await connectClient(harness.url);
    const args = { url: 'https://youtu.be/dQw4w9WgXcQ', quality: 'standard' };
    await client.callTool({ name: 'transcribe', arguments: args });
    const paid = (await client.callTool({ name: 'transcribe', arguments: args, _meta: { [MCP_PAYMENT_META_KEY]: PAYLOAD } })) as Result;

    expect(harness.calls).toHaveLength(2);
    expect(harness.calls[1].paymentSignature).toBe(encodePaymentSignatureHeader(PAYLOAD));
    expect(JSON.stringify(harness.calls[1].body)).toBe(JSON.stringify(harness.calls[0].body));
    expect(paid.isError).toBeFalsy();
    expect(paid.structuredContent).toEqual(JOB);
    expect(paid._meta?.[MCP_PAYMENT_RESPONSE_META_KEY]).toEqual(SETTLED);

    await client.close();
    await harness.close();
  });

  it('a refused settle is the PaymentRequired shape plus the success:false receipt in _meta', async () => {
    const harness = await startHarness(() => payment402(true, REFUSED));
    const client = await connectClient(harness.url);
    const result = (await client.callTool({
      name: 'transcribe', arguments: { url: 'https://youtu.be/dQw4w9WgXcQ' }, _meta: { [MCP_PAYMENT_META_KEY]: PAYLOAD },
    })) as Result;

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toEqual(REQUIRED);
    expect(result.content[0].text).toBe(JSON.stringify(REQUIRED));
    expect(result._meta?.[MCP_PAYMENT_RESPONSE_META_KEY]).toEqual(REFUSED);

    await client.close();
    await harness.close();
  });

  it('a PAYMENT-REQUIRED header that differs from the body: the body wins, with a one-line warning', async () => {
    const other = { ...REQUIRED, accepts: [{ ...REQUIRED.accepts[0], amount: '999' }] } as PaymentRequired;
    const harness = await startHarness(() => ({ ...jsonResponse(402, REQUIRED), paymentHeaders: { required: encodePaymentRequiredHeader(other) } }));
    const client = await connectClient(harness.url);
    const before = printed.length;
    const result = (await client.callTool({ name: 'transcribe', arguments: { url: 'https://youtu.be/dQw4w9WgXcQ' } })) as Result;

    expect(result.structuredContent).toEqual(REQUIRED);
    expect(printed.slice(before)).toEqual(['[mcp-shim] PAYMENT-REQUIRED header and 402 body differ in accepts; using the body.']);

    await client.close();
    await harness.close();
  });
});

describe('paid MCP: other outcomes never look like a price', () => {
  const problems: Array<[number, Record<string, unknown>]> = [
    [409, { title: 'Conflict', status: 409, detail: 'Payment already presented.', payment_id: 'pay_1', payment_status: 'settled', tx_hash: TX }],
    [502, { title: 'Bad Gateway', status: 502, detail: 'Settlement outcome unknown; do not pay again.', payment_id: 'pay_2', tx_hash: TX, nonce: '0x4e', pay_to: '0x1111', amount_atomic: '100000' }],
    [503, { title: 'Service Unavailable', status: 503, detail: 'x402 is not configured.' }],
    [402, { title: 'Payment Required', status: 402, detail: 'Spend cap exhausted for this key.' }],
    [409, { title: 'Conflict', status: 409, detail: 'odd body', accepts: [{ amount: '1' }] }],
  ];

  it.each(problems)('%i keeps the problem body as structuredContent, without accepts or _meta', async (status, body) => {
    const harness = await startHarness(() => jsonResponse(status, body));
    const client = await connectClient(harness.url, status === 402 ? 'llm_live_synthetic_key' : undefined);
    const result = (await client.callTool({
      name: 'query_collection', arguments: { collection_id: 'col_1', query: 'q' },
      ...(status === 402 ? {} : { _meta: { [MCP_PAYMENT_META_KEY]: PAYLOAD } }),
    })) as Result;

    expect(result.isError).toBe(true);
    const { accepts: _accepts, ...expected } = body;
    expect(result.structuredContent).toEqual(expected);
    expect(result.structuredContent).not.toHaveProperty('accepts');
    expect(result._meta).toBeUndefined();
    expect(() => JSON.parse(result.content[0].text)).toThrow(); // the text is no PaymentRequired either
    expect(result.content[0].text).toContain(String(status));

    await client.close();
    await harness.close();
  });

  it('a transport failure is a plain error, no accepts', async () => {
    const harness = await startHarness(() => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); });
    const client = await connectClient(harness.url);
    const result = (await client.callTool({ name: 'transcribe', arguments: { url: 'https://youtu.be/dQw4w9WgXcQ' } })) as Result;
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    expect(result.content[0].text).toContain('timed out');

    await client.close();
    await harness.close();
  });
});

describe('paid MCP: payments the shim refuses before any /v1 call', () => {
  it.each([
    ['a payment on a non-payable tool', 'get_status', { job_id: 'job_1' }, PAYLOAD, '`get_status` is not payable by x402; present an API key.'],
    ['a payment that is not x402 v2', 'transcribe', { url: 'https://youtu.be/dQw4w9WgXcQ' }, { x402Version: 1, payload: {} }, "`_meta['x402/payment']` is not an x402 v2 PaymentPayload."],
    ['a payment that is not an object', 'query_collection', { collection_id: 'c', query: 'q' }, 'base64-not-allowed', "`_meta['x402/payment']` is not an x402 v2 PaymentPayload."],
  ])('%s', async (_label, name, args, payment, message) => {
    const harness = await startHarness(() => jsonResponse(200, {}));
    const client = await connectClient(harness.url);
    const result = (await client.callTool({ name, arguments: args, _meta: { [MCP_PAYMENT_META_KEY]: payment } })) as Result;
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(message);
    expect(harness.calls).toHaveLength(0);

    await client.close();
    await harness.close();
  });
});

describe('paid MCP: X-Forwarded-For', () => {
  it('is forwarded verbatim when the gateway sent it, and absent otherwise', async () => {
    const harness = await startHarness(() => payment402());
    const withXff = await connectClient(harness.url, undefined, { 'X-Forwarded-For': '203.0.113.7, 10.42.0.12' });
    await withXff.callTool({ name: 'transcribe', arguments: { url: 'https://youtu.be/dQw4w9WgXcQ' } });
    const without = await connectClient(harness.url);
    await without.callTool({ name: 'get_status', arguments: { job_id: 'job_1' } });

    expect(harness.calls[0].forwardedFor).toBe('203.0.113.7, 10.42.0.12');
    expect(harness.calls[1].forwardedFor).toBeUndefined();

    await withXff.close();
    await without.close();
    await harness.close();
  });
});

describe('paid MCP over real HTTP to a fake /v1', () => {
  let server: Server;
  let url: URL;
  const sent: Array<{ headers: Record<string, string>; body?: string }> = [];

  beforeAll(async () => {
    // The real v1Client, so the headers and body bytes are what goes on the wire.
    const fetchImpl: FetchLike = async (_u, init) => {
      sent.push({ headers: init.headers, body: init.body });
      const paid = Boolean(init.headers['PAYMENT-SIGNATURE']);
      const headers = new Map<string, string>(paid
        ? [['payment-response', encodePaymentResponseHeader(SETTLED)]]
        : [['payment-required', encodePaymentRequiredHeader(REQUIRED)]]);
      return {
        status: paid ? 202 : 402,
        headers: { get: (n: string) => headers.get(n.toLowerCase()) ?? null },
        text: async () => JSON.stringify(paid ? JOB : REQUIRED),
      };
    };
    const app = createApp({ config: loadConfig({}), v1Client: createV1Client({ baseUrl: 'http://v1.test/v1', timeoutMs: 1000, fetchImpl }) });
    server = await new Promise<Server>((resolve) => { const s = app.listen(0, () => resolve(s)); });
    url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it('the x402 MCP client pays once and retries the same call: byte-identical body, PAYMENT-SIGNATURE, receipt', async () => {
    const mcp = new Client({ name: 'paid-test', version: '1.0.0' });
    await mcp.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { 'X-Forwarded-For': '198.51.100.4' } } }));
    let signed = 0;
    // A stub payment client: the shim never signs, so the test does not need a real wallet.
    const paymentClient = {
      createPaymentPayload: async () => { signed++; return PAYLOAD; },
      handlePaymentResponse: async () => ({ recovered: false }),
    } as unknown as x402Client;
    const paying = wrapMCPClientWithPayment(mcp, paymentClient, { autoPayment: true });
    const result = await paying.callTool('transcribe', { url: 'https://youtu.be/dQw4w9WgXcQ' });

    expect(signed).toBe(1);
    expect(result.paymentMade).toBe(true);
    expect(result.isError).toBeFalsy();
    expect(result.paymentResponse).toEqual(SETTLED);
    expect(sent).toHaveLength(2);
    expect(sent[0].headers['PAYMENT-SIGNATURE']).toBeUndefined();
    expect(sent[1].headers['PAYMENT-SIGNATURE']).toBe(encodePaymentSignatureHeader(PAYLOAD));
    expect(sent[1].body).toBe(sent[0].body);
    expect(sent.map((s) => s.headers['X-Forwarded-For'])).toEqual(['198.51.100.4', '198.51.100.4']);
    expect(sent.every((s) => s.headers['X-API-Key'] === undefined)).toBe(true);

    await mcp.close();
  });
});
