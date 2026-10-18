// tools/call → /v1 mapping, key pass-through, and /v1 error surfacing.

import { startHarness, connectClient, jsonResponse } from './helpers';
import { V1Request } from '../src/v1Client';

interface CallToolText {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
}

function firstText(result: unknown): string {
  return (result as CallToolText).content.map((c) => c.text).join('\n');
}

describe('tools/call → /v1', () => {
  it('query_channel forwards the key as X-API-Key and returns the answer', async () => {
    const harness = await startHarness((req: V1Request) => {
      expect(req.method).toBe('POST');
      expect(req.path).toBe('/query');
      expect(req.credential).toEqual({ kind: 'api_key', value: 'llm_live_abc_secret' }); // forwarded verbatim
      expect(req.body).toMatchObject({ channel_id: 'chan_1', query: 'hello?' });
      return jsonResponse(200, { answer: '42', citations: [], usage: { input_tokens: 10 } });
    });
    const client = await connectClient(harness.url, 'llm_live_abc_secret');

    const result = await client.callTool({
      name: 'query_channel',
      arguments: { channel_id: 'chan_1', query: 'hello?' },
    });

    expect((result as CallToolText).isError).toBeFalsy();
    expect(firstText(result)).toContain('42');
    expect((result as CallToolText).structuredContent).toMatchObject({ answer: '42' });

    await client.close();
    await harness.close();
  });

  it('read-only key calling add_source surfaces the /v1 403', async () => {
    const harness = await startHarness(() =>
      jsonResponse(403, {
        type: 'https://api.llmexpert.io/errors/forbidden',
        title: 'Forbidden',
        status: 403,
        detail: 'The key is not scoped to the write action.',
        instance: 'req_403',
      }),
    );
    const client = await connectClient(harness.url, 'llm_live_readonly_secret');

    const result = await client.callTool({
      name: 'add_source',
      arguments: { channel_id: 'chan_1', source: { type: 'video', youtube_video_id: 'dQw4w9WgXcQ' } },
    });

    expect((result as CallToolText).isError).toBe(true);
    const text = firstText(result);
    expect(text).toContain('403');
    expect(text).toContain('Forbidden');
    expect(text).toContain('not scoped to the write action');

    await client.close();
    await harness.close();
  });

  it('over-budget surfaces the /v1 402', async () => {
    const harness = await startHarness(() =>
      jsonResponse(402, {
        title: 'Payment Required',
        status: 402,
        detail: 'Spend cap exhausted for this key.',
      }),
    );
    const client = await connectClient(harness.url, 'llm_live_broke_secret');

    const result = await client.callTool({
      name: 'query_channel',
      arguments: { channel_id: 'chan_1', query: 'hi' },
    });

    expect((result as CallToolText).isError).toBe(true);
    expect(firstText(result)).toContain('402');
    expect(firstText(result)).toContain('Spend cap exhausted');

    await client.close();
    await harness.close();
  });

  it('add_source with type: document surfaces the /v1 501 (reserved)', async () => {
    const harness = await startHarness((req: V1Request) => {
      expect(req.path).toBe('/channels/chan_1/sources');
      expect(req.body).toMatchObject({ type: 'document' });
      return jsonResponse(501, {
        title: 'Not Implemented',
        status: 501,
        detail: 'Source type "document" is reserved and not yet processed.',
      });
    });
    const client = await connectClient(harness.url, 'llm_live_writer_secret');

    const result = await client.callTool({
      name: 'add_source',
      arguments: {
        channel_id: 'chan_1',
        source: { type: 'document', file_id: 'file_1', mime_type: 'application/pdf' },
      },
    });

    expect((result as CallToolText).isError).toBe(true);
    expect(firstText(result)).toContain('501');
    expect(firstText(result)).toContain('reserved');

    await client.close();
    await harness.close();
  });

  it('list_sources maps path + query params and idempotency for writes', async () => {
    const seen: V1Request[] = [];
    const harness = await startHarness((req: V1Request) => {
      seen.push(req);
      if (req.path.startsWith('/channels/chan_9/sources') && req.method === 'GET') {
        return jsonResponse(200, { data: [], pagination: { has_more: false, next_cursor: null } });
      }
      return jsonResponse(202, { id: 'src_1', type: 'video', status: 'queued' });
    });
    const client = await connectClient(harness.url, 'llm_live_k_secret');

    await client.callTool({
      name: 'list_sources',
      arguments: { channel_id: 'chan_9', type: 'video', status: 'ready', limit: 10 },
    });
    await client.callTool({
      name: 'add_source',
      arguments: {
        channel_id: 'chan_9',
        source: { type: 'video', youtube_video_id: 'abc' },
        idempotency_key: 'idem-123',
      },
    });

    const list = seen.find((r) => r.method === 'GET')!;
    expect(list.query).toMatchObject({ type: 'video', status: 'ready', limit: 10 });
    const add = seen.find((r) => r.method === 'POST')!;
    expect(add.idempotencyKey).toBe('idem-123');

    await client.close();
    await harness.close();
  });
});
