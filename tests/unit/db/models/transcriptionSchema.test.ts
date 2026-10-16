import { describe, it, expect, jest } from '@jest/globals';

// Same never-connecting Sequelize as knowledgeContext.test.ts: Model.init() registers the
// mapping without a database, which is what these assertions are about.
jest.mock('../../../../src/config/db', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Sequelize } = require('sequelize');
  return {
    __esModule: true,
    default: new Sequelize('postgres://user:pass@localhost:5432/testdb', { logging: false }),
  };
});

import TokenTransaction from '../../../../src/db/models/TokenTransaction';
import Channel from '../../../../src/db/models/Channel';
import Video from '../../../../src/db/models/Video';
import IngestJob from '../../../../src/db/models/IngestJob';

interface AttributeShape {
  field?: string;
  allowNull?: boolean;
  defaultValue?: unknown;
  values?: string[];
  type: { constructor: { name: string } };
}
const attrs = (model: { getAttributes(): unknown }) => model.getAttributes() as Record<string, AttributeShape>;

describe('Transcription API schema mapping (migrations 015 + 016)', () => {
  it("TokenTransaction accepts transactionType 'ingest' and maps ingest_job_id", async () => {
    const a = attrs(TokenTransaction);
    expect(a.transactionType.values).toContain('ingest');
    expect(a.ingestJobId.field).toBe('ingest_job_id');
    expect(a.ingestJobId.allowNull).toBe(true);

    const row = TokenTransaction.build({ userId: '11111111-1111-1111-1111-111111111111', transactionType: 'ingest', tokens: -10 });
    await expect(row.validate()).resolves.toBeDefined();
  });

  it("Channel.kind maps to kind and defaults to 'channel'", () => {
    const a = attrs(Channel);
    expect(a.kind.field).toBe('kind');
    expect(a.kind.allowNull).toBe(false);
    expect(a.kind.defaultValue).toBe('channel');
    // VARCHAR + CHECK in the migration, never a Postgres enum.
    expect(a.kind.type.constructor.name).not.toBe('ENUM');

    const channel = Channel.build({ name: 'c', userId: '11111111-1111-1111-1111-111111111111', status: 'active' });
    expect(channel.kind).toBe('channel');
  });

  it('Video maps the six new nullable columns', () => {
    const a = attrs(Video);
    const expected: Record<string, string> = {
      transcriptCacheId: 'transcript_cache_id',
      ingestJobId: 'ingest_job_id',
      sourceYoutubeChannelId: 'source_youtube_channel_id',
      sourceYoutubeChannelTitle: 'source_youtube_channel_title',
      language: 'language',
      transcriptSource: 'transcript_source',
    };
    for (const [attr, field] of Object.entries(expected)) {
      expect(a[attr].field).toBe(field);
      expect(a[attr].allowNull).toBe(true);
    }
  });

  it('IngestJob maps to ingest_jobs with the migration defaults', () => {
    expect(IngestJob.tableName).toBe('ingest_jobs');
    const a = attrs(IngestJob);
    expect(a.channelId.field).toBe('channel_id');
    expect(a.priceUsdMicros.field).toBe('price_usd_micros');
    expect(a.creditedUsdMicros.field).toBe('credited_usd_micros');
    expect(a.x402PaymentId.field).toBe('x402_payment_id');
    expect(a.status.type.constructor.name).not.toBe('ENUM');

    const job = IngestJob.build({ userId: 'u', channelId: 'c', status: 'queued' });
    expect(job.quality).toBe('standard');
    expect(job.rejected).toEqual([]);
    expect(job.videosRequested).toBe(0);
  });
});
