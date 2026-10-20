// Issue #27: the ingest tools accept exclude_shorts and min_duration_seconds beside
// max_videos_per_channel and forward them to /v1 unchanged; wrong types never reach /v1.

import { z } from 'zod';
import { startHarness, connectClient, jsonResponse } from './helpers';
import { TOOLS } from '../src/tools';

const INGEST_TOOLS = ['quote', 'transcribe', 'add_sources'];

describe('issue #27: Shorts fields in the ingest tool schemas', () => {
  it.each(INGEST_TOOLS)('%s accepts exclude_shorts (boolean) and min_duration_seconds (integer 0..14400)', (name) => {
    const schema = z.object(TOOLS.find((t) => t.name === name)!.inputShape);
    const base = name === 'add_sources' ? { collection_id: 'col_1' } : {};
    expect(schema.safeParse({ ...base, exclude_shorts: false, min_duration_seconds: 600 }).success).toBe(true);
    expect(schema.safeParse({ ...base, min_duration_seconds: 0 }).success).toBe(true);
    expect(schema.safeParse({ ...base, min_duration_seconds: 14400 }).success).toBe(true);
    for (const bad of [{ exclude_shorts: 'yes' }, { min_duration_seconds: -1 }, { min_duration_seconds: 1.5 }, { min_duration_seconds: 14401 }, { min_duration_seconds: '600' }]) {
      expect(schema.safeParse({ ...base, ...bad }).success).toBe(false);
    }
  });

  it('max_videos_per_channel says it caps eligible videos, after the Shorts and minimum-length skips', () => {
    const description = TOOLS.find((t) => t.name === 'transcribe')!.inputShape.max_videos_per_channel.description;
    expect(description).toBe('Newest-first cap on eligible videos per channel or playlist (default 25); Shorts and videos below min_duration_seconds are skipped before the cap.');
  });

  it('forwards both fields to /v1 verbatim', async () => {
    const harness = await startHarness(() => jsonResponse(200, { quote_id: 'q_1' }));
    const client = await connectClient(harness.url, 'llm_live_synthetic_test_key');
    await client.callTool({ name: 'quote', arguments: { channel_url: 'https://www.youtube.com/@x', exclude_shorts: false, min_duration_seconds: 600 } });
    expect(harness.calls[0].body).toEqual({ channel_url: 'https://www.youtube.com/@x', exclude_shorts: false, min_duration_seconds: 600 });
    await client.close();
    await harness.close();
  });

  it('a wrong type is refused before any /v1 call', async () => {
    const harness = await startHarness(() => jsonResponse(200, {}));
    const client = await connectClient(harness.url, 'llm_live_synthetic_test_key');
    const outcome = await client.callTool({ name: 'quote', arguments: { channel_url: 'https://www.youtube.com/@x', exclude_shorts: 'yes' } })
      .then((r) => (r as { isError?: boolean }).isError === true, () => true);
    expect(outcome).toBe(true);
    expect(harness.calls).toHaveLength(0);
    await client.close();
    await harness.close();
  });
});
