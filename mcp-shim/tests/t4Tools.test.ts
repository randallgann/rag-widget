// T4-P1: the seven collection tools (quote, transcribe, create_collection, add_sources,
// get_status, get_transcript, query_collection) through the real protocol + transport, the
// credential forwarding (API key → X-API-Key, `ct_` token → Authorization: Bearer, R10), the
// text transcript, and the description wording. All credentials here are synthetic.

import { startHarness, connectClient, jsonResponse } from './helpers';
import { createV1Client, FetchLike, V1Request } from '../src/v1Client';
import { INGEST_PRICES, POLLING, PRICE_NOTE, TOOLS } from '../src/tools';

const KEY = 'llm_live_synthetic_test_key';
const TOKEN = 'ct_synthetic-test-only-never-valid-0000000000';

interface CallToolText {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
}

interface Case {
  tool: string;
  args: Record<string, unknown>;
  expected: Partial<V1Request>;
  status: number;
  response: Record<string, unknown>;
}

const JOB = { job_id: 'job_1', collection_id: 'col_1', status: 'queued', price_usd: '0.30' };

const CASES: Case[] = [
  {
    tool: 'quote',
    args: { url: 'https://youtu.be/dQw4w9WgXcQ', quality: 'whisper', collection_id: 'col_1' },
    expected: { method: 'POST', path: '/quote', body: { url: 'https://youtu.be/dQw4w9WgXcQ', quality: 'whisper', collection_id: 'col_1' } },
    status: 200,
    response: { quote_id: 'q_1', price_usd: '0.75' },
  },
  {
    tool: 'transcribe',
    args: { channel_url: 'https://www.youtube.com/@veritasium', max_videos_per_channel: 3, title: 'T', quote_id: 'q_1', idempotency_key: 'idem-t' },
    expected: {
      method: 'POST', path: '/transcribe', idempotencyKey: 'idem-t',
      body: { channel_url: 'https://www.youtube.com/@veritasium', max_videos_per_channel: 3, title: 'T', quote_id: 'q_1' },
    },
    status: 202,
    response: { ...JOB, collection_token: 'ct_returned_once' },
  },
  {
    tool: 'create_collection',
    args: { title: 'Off-grid', idempotency_key: 'idem-c' },
    expected: { method: 'POST', path: '/collections', body: { title: 'Off-grid' }, idempotencyKey: 'idem-c' },
    status: 201,
    response: { id: 'col_2', title: 'Off-grid', collection_token: 'ct_returned_once' },
  },
  {
    tool: 'add_sources',
    args: { collection_id: 'col 1', urls: ['https://youtu.be/dQw4w9WgXcQ'], language: 'en', idempotency_key: 'idem-a' },
    expected: {
      method: 'POST', path: '/collections/col%201/sources', idempotencyKey: 'idem-a',
      body: { urls: ['https://youtu.be/dQw4w9WgXcQ'], language: 'en' },
    },
    status: 202,
    response: JOB,
  },
  {
    tool: 'get_status',
    args: { job_id: 'job_1' },
    expected: { method: 'GET', path: '/jobs/job_1' },
    status: 200,
    response: { ...JOB, status: 'completed' },
  },
  {
    tool: 'get_transcript',
    args: { youtube_id: 'dQw4w9WgXcQ', collection_id: 'col_1' },
    expected: { method: 'GET', path: '/videos/dQw4w9WgXcQ/transcript', query: { collection_id: 'col_1', format: undefined } },
    status: 200,
    response: { youtube_id: 'dQw4w9WgXcQ', segments: [] },
  },
  {
    tool: 'query_collection',
    args: { collection_id: 'col_1', query: 'why?', session_id: 's1', idempotency_key: 'idem-q' },
    expected: { method: 'POST', path: '/collections/col_1/query', body: { query: 'why?', session_id: 's1' }, idempotencyKey: 'idem-q' },
    status: 200,
    response: { answer: '42', citations: [], usage: { fee_usd: '0.02' } },
  },
];

describe('T4 tools → /v1', () => {
  it.each(CASES)('$tool maps method, path, body/query and idempotency, and returns the body', async (c) => {
    const harness = await startHarness(() => jsonResponse(c.status, c.response));
    const client = await connectClient(harness.url, KEY);
    const result = (await client.callTool({ name: c.tool, arguments: c.args })) as CallToolText;

    expect(harness.calls).toHaveLength(1);
    const call = harness.calls[0];
    expect(call).toMatchObject({ ...c.expected, credential: { kind: 'api_key', value: KEY } });
    if (c.expected.body) expect(call.body).toEqual(c.expected.body); // nothing tool-only leaks into the body
    expect(call.accept).toBeUndefined();
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual(c.response);

    await client.close();
    await harness.close();
  });

  it('a ct_ bearer is forwarded as a collection token for get_status and get_transcript', async () => {
    const harness = await startHarness(() => jsonResponse(200, JOB));
    const client = await connectClient(harness.url, TOKEN);
    await client.callTool({ name: 'get_status', arguments: { job_id: 'job_1' } });
    await client.callTool({ name: 'get_transcript', arguments: { youtube_id: 'dQw4w9WgXcQ' } });

    expect(harness.calls.map((c) => c.credential)).toEqual([
      { kind: 'collection_token', value: TOKEN },
      { kind: 'collection_token', value: TOKEN },
    ]);
    expect(harness.calls[1].query).toEqual({ collection_id: undefined, format: undefined });

    await client.close();
    await harness.close();
  });

  it('get_transcript with format=text asks for text/plain', async () => {
    const harness = await startHarness(() => ({ ok: true, status: 200, body: '[0:00:00] hello', isJson: false }));
    const client = await connectClient(harness.url, TOKEN);
    const result = (await client.callTool({
      name: 'get_transcript',
      arguments: { youtube_id: 'dQw4w9WgXcQ', format: 'text' },
    })) as CallToolText;

    expect(harness.calls[0]).toMatchObject({ accept: 'text/plain, application/json', query: { format: 'text' } });
    expect(result.content[0].text).toBe('[0:00:00] hello');
    expect(result.structuredContent).toBeUndefined();

    await client.close();
    await harness.close();
  });

  it('get_transcript refuses a malformed youtube_id before any /v1 call', async () => {
    const harness = await startHarness(() => jsonResponse(200, {}));
    const client = await connectClient(harness.url, KEY);
    let refused = false;
    try {
      const result = (await client.callTool({ name: 'get_transcript', arguments: { youtube_id: 'short' } })) as CallToolText;
      refused = result.isError === true;
    } catch {
      refused = true;
    }
    expect(refused).toBe(true);
    expect(harness.calls).toHaveLength(0);

    await client.close();
    await harness.close();
  });

  it('a /v1 problem from a charged tool surfaces as a tool error', async () => {
    const harness = await startHarness(() =>
      jsonResponse(402, { title: 'Payment Required', status: 402, detail: 'Wallet cannot cover 0.30 USD.' }),
    );
    const client = await connectClient(harness.url, KEY);
    const result = (await client.callTool({
      name: 'transcribe',
      arguments: { url: 'https://youtu.be/dQw4w9WgXcQ' },
    })) as CallToolText;

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('402');
    expect(result.content[0].text).toContain('Wallet cannot cover');

    await client.close();
    await harness.close();
  });
});

describe('v1Client credential and Accept headers', () => {
  async function headersFor(req: Omit<V1Request, 'method' | 'path'>): Promise<Record<string, string>> {
    let seen: Record<string, string> = {};
    const fetchImpl: FetchLike = async (_url, init) => {
      seen = init.headers;
      return { status: 200, headers: { get: () => null }, text: async () => '{}' };
    };
    await createV1Client({ baseUrl: 'http://v1.test/v1', timeoutMs: 1000, fetchImpl }).request({ method: 'GET', path: '/jobs/j', ...req });
    return seen;
  }

  it('an API key goes as X-API-Key and never as Authorization', async () => {
    const h = await headersFor({ credential: { kind: 'api_key', value: KEY } });
    expect(h['X-API-Key']).toBe(KEY);
    expect(h.Authorization).toBeUndefined();
    expect(h.Accept).toBe('application/json');
  });

  it('a ct_ token goes as Authorization: Bearer and never as X-API-Key', async () => {
    const h = await headersFor({ credential: { kind: 'collection_token', value: TOKEN } });
    expect(h.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(h['X-API-Key']).toBeUndefined();
  });

  it('no credential sends neither header; an Accept override is sent as given', async () => {
    const h = await headersFor({ accept: 'text/plain, application/json' });
    expect(h.Authorization).toBeUndefined();
    expect(h['X-API-Key']).toBeUndefined();
    expect(h.Accept).toBe('text/plain, application/json');
  });
});

describe('T4 tool descriptions and annotations', () => {
  const T4 = ['quote', 'transcribe', 'create_collection', 'add_sources', 'get_status', 'get_transcript', 'query_collection'];
  const byName = (name: string) => TOOLS.find((t) => t.name === name)!;

  it('every T4 description names its /v1 operation, its price line, and the defaults note', () => {
    const ops: Record<string, string> = {
      quote: 'POST /v1/quote',
      transcribe: 'POST /v1/transcribe',
      create_collection: 'POST /v1/collections',
      add_sources: 'POST /v1/collections/{collectionId}/sources',
      get_status: 'GET /v1/jobs/{jobId}',
      get_transcript: 'GET /v1/videos/{youtubeId}/transcript',
      query_collection: 'POST /v1/collections/{collectionId}/query',
    };
    for (const name of T4) {
      const d = byName(name).description;
      expect(d).toContain(ops[name]);
      expect(d).toContain(PRICE_NOTE);
    }
    for (const name of ['quote', 'transcribe', 'add_sources']) expect(byName(name).description).toContain(INGEST_PRICES);
    expect(INGEST_PRICES).toContain('$0.01/min standard');
    expect(INGEST_PRICES).toContain('$0.03/min whisper');
    expect(INGEST_PRICES).toContain('1-minute minimum');
    expect(byName('query_collection').description).toContain('$0.02 flat per call');
    expect(byName('query_channel').description).toContain('$0.02 flat per call');
    expect(byName('query_channel').description).toContain(PRICE_NOTE);
    for (const name of ['create_collection', 'get_status', 'get_transcript']) expect(byName(name).description).toMatch(/^Free\./);
    expect(byName('quote').description).toMatch(/^Free\./);
    expect(byName('quote').description).toContain('15 minutes');
  });

  it('transcribe, add_sources and get_status carry the polling guidance; collection_token is shown once', () => {
    for (const name of ['transcribe', 'add_sources']) expect(byName(name).description).toContain(POLLING);
    expect(byName('get_status').description).toContain('Poll every 10–30 s until `status` is completed, partial or failed');
    expect(byName('get_status').description).toContain('`completed` means every accepted video is transcribed and indexed');
    for (const name of ['transcribe', 'create_collection']) expect(byName(name).description).toContain('shown once');
  });

  it('tools/list returns 14 tools with readOnlyHint matching each definition', async () => {
    const harness = await startHarness(() => jsonResponse(200, {}));
    const client = await connectClient(harness.url, KEY);
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(14);
    const hints = Object.fromEntries(tools.map((t) => [t.name, t.annotations?.readOnlyHint]));
    expect(hints).toMatchObject({
      quote: true, get_status: true, get_transcript: true, query_collection: true, search_talks: true,
      transcribe: false, create_collection: false, add_sources: false,
    });
    for (const t of TOOLS) expect(hints[t.name]).toBe(t.readOnly);

    await client.close();
    await harness.close();
  });
});
