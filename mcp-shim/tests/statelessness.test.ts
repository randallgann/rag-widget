// Statelessness / no affinity: two concurrent requests presenting different
// keys must each get their own key forwarded and their own response, with no
// shared server state leaking between them.

import { startHarness, connectClient, jsonResponse, Harness } from './helpers';
import { V1Request } from '../src/v1Client';

interface CallToolText {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}

function firstText(result: unknown): string {
  return (result as CallToolText).content.map((c) => c.text).join('\n');
}

describe('statelessness', () => {
  it('two concurrent clients with different keys stay fully independent', async () => {
    // Echo the presented key back in the answer so we can prove no cross-talk.
    const harness: Harness = await startHarness((req: V1Request) =>
      jsonResponse(200, { answer: `key=${req.credential?.value}`, citations: [], usage: {} }),
    );

    const [c1, c2] = await Promise.all([
      connectClient(harness.url, 'llm_live_one_secret'),
      connectClient(harness.url, 'llm_live_two_secret'),
    ]);

    const [r1, r2] = await Promise.all([
      c1.callTool({ name: 'query_channel', arguments: { channel_id: 'chan_1', query: 'q' } }),
      c2.callTool({ name: 'query_channel', arguments: { channel_id: 'chan_1', query: 'q' } }),
    ]);

    expect(firstText(r1)).toContain('key=llm_live_one_secret');
    expect(firstText(r2)).toContain('key=llm_live_two_secret');

    // No session id is issued (stateless transport).
    expect(harness.calls.length).toBe(2);

    await Promise.all([c1.close(), c2.close()]);
    await harness.close();
  });

  it('a request with no Authorization header forwards no key (upstream decides)', async () => {
    const harness = await startHarness((req: V1Request) => {
      // The shim performs no auth: it forwards whatever it has (nothing here).
      expect(req.credential).toBeUndefined();
      return jsonResponse(401, { title: 'Unauthorized', status: 401, detail: 'Missing API key.' });
    });
    const client = await connectClient(harness.url); // no key

    const result = await client.callTool({
      name: 'get_usage',
      arguments: {},
    });

    expect((result as CallToolText).isError).toBe(true);
    expect(firstText(result)).toContain('401');

    await client.close();
    await harness.close();
  });
});
