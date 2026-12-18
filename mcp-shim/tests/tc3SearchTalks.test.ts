// TC3: search_talks → POST /v1/search/talks. The tool's flat arguments become `{question, filters}`
// (filters only when given), it is payable by x402 like query_collection, and its description says
// what the search covers. Every key, payment and receipt here is synthetic.

import { MCP_PAYMENT_META_KEY, MCP_PAYMENT_RESPONSE_META_KEY } from '@x402/mcp';
import { encodePaymentRequiredHeader, encodePaymentResponseHeader, encodePaymentSignatureHeader } from '@x402/core/http';
import type { PaymentPayload, PaymentRequired, SettleResponse } from '@x402/core/types';
import { startHarness, connectClient, jsonResponse } from './helpers';
import { PRICE_NOTE, TOOLS, X402_PAYABLE } from '../src/tools';

// Conference slugs as /v1 might list them; the shim itself carries no list (TALKS_INGEST_AGENT P1).
const SAMPLE_SLUGS = ['pycon-us', 'langchain-interrupt', 'a-conference-added-next-week'];

const KEY = 'llm_live_synthetic_test_key';
const ANSWER = { answer: 'Evals first.', citations: [], matched: 12, usage: { fee_usd: '0.02' } };

interface Result {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

const tool = TOOLS.find((t) => t.name === 'search_talks')!;

describe('search_talks → /v1', () => {
  it.each([
    ['a question only: no filters key', { question: 'What about evals?' }, { question: 'What about evals?' }],
    ['every filter', { question: 'q', conference: 'pycon-us', year: 2026, speaker: 'Lovelace' },
      { question: 'q', filters: { conference: 'pycon-us', year: 2026, speaker: 'Lovelace' } }],
    ['one filter', { question: 'q', year: 2026 }, { question: 'q', filters: { year: 2026 } }],
  ])('%s', async (_label, args, body) => {
    const harness = await startHarness(() => jsonResponse(200, ANSWER));
    const client = await connectClient(harness.url, KEY);
    const result = (await client.callTool({ name: 'search_talks', arguments: { ...args, idempotency_key: 'idem-s' } })) as Result;

    expect(harness.calls).toHaveLength(1);
    expect(harness.calls[0]).toMatchObject({ method: 'POST', path: '/search/talks', idempotencyKey: 'idem-s', credential: { kind: 'api_key', value: KEY } });
    expect(harness.calls[0].body).toEqual(body);
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual(ANSWER);

    await client.close();
    await harness.close();
  });

  it('an out-of-range argument is refused by the schema, with no /v1 call', async () => {
    const harness = await startHarness(() => jsonResponse(200, ANSWER));
    const client = await connectClient(harness.url, KEY);
    const result = (await client.callTool({ name: 'search_talks', arguments: { question: '' } })) as Result;
    expect(result.isError).toBe(true);
    expect(harness.calls).toHaveLength(0);
    await client.close();
    await harness.close();
  });

  it('a /v1 400 (an unknown conference) surfaces as a tool error with the valid list', async () => {
    const problem = { title: 'Bad request', status: 400, detail: 'The search filters are not valid.',
      errors: [{ field: 'filters.conference', message: `must be one of: ${SAMPLE_SLUGS.join(', ')}` }] };
    const harness = await startHarness(() => jsonResponse(400, problem));
    const client = await connectClient(harness.url, KEY);
    const result = (await client.callTool({ name: 'search_talks', arguments: { question: 'q', conference: 'nope' } })) as Result;
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ status: 400, errors: problem.errors });
    await client.close();
    await harness.close();
  });
});

describe('search_talks: description and annotations', () => {
  it('names its operation, cited URL + start_seconds, the price, the free allowance and speaker coverage', () => {
    const d = tool.description;
    // NO_COUNT: the description claims no number of talks (the collection keeps growing)
    expect(d).toContain('the curated 2026 conference talks');
    expect(d).not.toMatch(/\b(?!20\d\d\b)\d[\d,]*\s+(?:curated\s+)?(?:20\d\d\s+)?(?:conference\s+)?talks?\b/);   // a year is not a count
    expect(d).toContain('POST /v1/search/talks');
    // P1: no conference list and no count of them; the slug is "as returned in facets" and /v1 validates it
    expect(d).toContain('conference (a conference slug, as returned in facets)');
    for (const slug of ['pycon-us', 'langchain-interrupt', 'google-io', 'openai-devday']) expect(d).not.toContain(slug);
    expect(d).not.toMatch(/\b(?!20\d\d\b)\d+\s+conferences?\b/);   // a year is not a count
    expect((tool.inputShape.conference as { description?: string }).description).toBe('A conference slug, as returned in facets.');
    expect(d).toContain('start_seconds');
    expect(d).toContain('$0.02 flat per call');
    expect(d).toContain('daily free allowance');
    expect(d).toContain('about half the talks');
    expect(d).toContain(X402_PAYABLE);
    expect(d).toContain(PRICE_NOTE);
    expect(tool).toMatchObject({ scope: 'query', readOnly: true, payable: true });
  });
});

describe('search_talks: paid MCP', () => {
  const REQUIRED: PaymentRequired = {
    x402Version: 2,
    error: 'Payment required',
    resource: { url: 'http://localhost:8080/v1/search/talks', description: 'search', mimeType: 'application/json' },
    accepts: [{
      scheme: 'exact', network: 'eip155:84532', amount: '20000',
      asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', payTo: '0x1111111111111111111111111111111111111111',
      maxTimeoutSeconds: 120, extra: { name: 'USDC', version: '2' },
    }],
  } as PaymentRequired;
  const PAYLOAD = {
    x402Version: 2, resource: REQUIRED.resource, accepted: REQUIRED.accepts[0],
    payload: { signature: `0x${'ab'.repeat(65)}`, authorization: { from: '0x2222222222222222222222222222222222222222', nonce: `0x${'4e'.repeat(32)}` } },
  } as unknown as PaymentPayload;
  const SETTLED = { success: true, transaction: `0x${'cd'.repeat(32)}`, network: 'eip155:84532' } as SettleResponse;

  it('keyless: the 402 is the PaymentRequired result; the paid retry sends PAYMENT-SIGNATURE and the same body', async () => {
    const harness = await startHarness((req) => (req.paymentSignature
      ? { ...jsonResponse(200, ANSWER), paymentHeaders: { response: encodePaymentResponseHeader(SETTLED) } }
      : { ...jsonResponse(402, REQUIRED), paymentHeaders: { required: encodePaymentRequiredHeader(REQUIRED) } }));
    const client = await connectClient(harness.url);
    const args = { question: 'What about evals?', conference: 'ai-engineer-worlds-fair' };

    const unpaid = (await client.callTool({ name: 'search_talks', arguments: args })) as Result;
    expect(unpaid.isError).toBe(true);
    expect(unpaid.structuredContent).toEqual(REQUIRED);

    const paid = (await client.callTool({ name: 'search_talks', arguments: args, _meta: { [MCP_PAYMENT_META_KEY]: PAYLOAD } })) as Result;
    expect(harness.calls).toHaveLength(2);
    expect(harness.calls[1].paymentSignature).toBe(encodePaymentSignatureHeader(PAYLOAD));
    expect(JSON.stringify(harness.calls[1].body)).toBe(JSON.stringify(harness.calls[0].body));
    expect(paid.isError).toBeFalsy();
    expect(paid.structuredContent).toEqual(ANSWER);
    expect(paid._meta?.[MCP_PAYMENT_RESPONSE_META_KEY]).toEqual(SETTLED);

    await client.close();
    await harness.close();
  });
});
