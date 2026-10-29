// Protocol surface: initialize + tools/list advertise exactly the fourteen tools,
// tools only (no resources/prompts), each with an input schema.

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { startHarness, connectClient, jsonResponse, Harness } from './helpers';

describe('MCP protocol surface', () => {
  let harness: Harness;
  let client: Client;

  beforeAll(async () => {
    harness = await startHarness(() => jsonResponse(200, { ok: true }));
    client = await connectClient(harness.url, 'llm_live_k_secret');
  });

  afterAll(async () => {
    await client.close();
    await harness.close();
  });

  it('advertises tools capability only (no resources/prompts)', () => {
    const caps = client.getServerCapabilities();
    expect(caps?.tools).toBeDefined();
    expect(caps?.resources).toBeUndefined();
    expect(caps?.prompts).toBeUndefined();
  });

  it('tools/list returns the fourteen /v1 tools, each with an input schema', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(
      [
        'add_source', 'get_source', 'get_usage', 'list_channels', 'list_sources', 'query_channel',
        'quote', 'transcribe', 'create_collection', 'add_sources', 'get_status', 'get_transcript',
        'query_collection', 'search_talks',
      ].sort(),
    );
    for (const t of tools) {
      expect(t.inputSchema).toBeDefined();
      expect(t.inputSchema.type).toBe('object');
    }
  });

  it('exposes the required fields of a mapped tool (add_source discriminated body)', async () => {
    const { tools } = await client.listTools();
    const addSource = tools.find((t) => t.name === 'add_source');
    expect(addSource?.inputSchema.properties).toHaveProperty('channel_id');
    expect(addSource?.inputSchema.properties).toHaveProperty('source');
  });
});
