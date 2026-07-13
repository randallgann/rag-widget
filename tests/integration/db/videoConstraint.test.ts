/**
 * videoConstraint.test.ts
 * Owner: 18-01 / Task 3 / Wave 0 (MULTI-02 model-level scaffold)
 *
 * Validates that the Sequelize Video model declares the composite unique index
 * UNIQUE(channel_id, youtube_id) named videos_channel_youtube_unique, and that
 * the field-level global unique on youtubeId has been removed.
 *
 * No live DB is required — assertions are made against the model's static
 * metadata (options.indexes and rawAttributes). Runs in the standard Jest suite.
 *
 * MULTI-02 truths asserted:
 *   1. indexes[] contains a unique composite on (channel_id, youtube_id) named videos_channel_youtube_unique
 *   2. indexes[] entry appears FIRST (Sequelize 6 bulkCreate conflict target)
 *   3. rawAttributes.youtubeId.unique is falsy (global unique removed)
 */

import { describe, it, expect, jest } from '@jest/globals';

// ---- Mock GCP clients (avoid real network/credentials at construction) ----
jest.mock('@google-cloud/pubsub', () => ({
  PubSub: jest.fn().mockImplementation(() => ({
    subscription: jest.fn().mockReturnValue({
      exists: jest.fn().mockImplementation(() => Promise.resolve([true])),
      on: jest.fn(),
      close: jest.fn(),
    }),
  })),
}));

jest.mock('@google-cloud/storage', () => ({
  Storage: jest.fn().mockImplementation(() => ({})),
}));

jest.mock('../../../src/config/logger', () => ({
  __esModule: true,
  logger: {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

jest.mock('../../../src/config/environment', () => ({
  __esModule: true,
  config: {
    gcp: {
      projectId: 'test-project',
      pubsub: {
        videoProcessingResultsTopic: 'test-results-topic',
        videoProcessingResultsSubscription: 'test-results-sub',
      },
    },
    kernelApi: {
      baseUrl: 'http://test-chat-copilot:3080',
    },
  },
}));

// Mock the shared sequelize instance so model construction doesn't hit the DB.
// Video.init calls sequelize.define internally — we provide a real Sequelize instance
// in postgres dialect so Model.init() succeeds without an active connection.
jest.mock('../../../src/config/db', () => {
  // jest.mock factories are hoisted above the import block, so they cannot close over an imported
  // binding — require() is the only option here.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Sequelize } = require('sequelize');
  const seq = new Sequelize('postgres://localhost/test', {
    dialect: 'postgres',
    logging: false,
  });
  return {
    __esModule: true,
    default: seq,
  };
});

// ---- Import model after mocks ----
import VideoModule from '../../../src/db/models/Video';

describe('MULTI-02: Video model composite unique constraint (no live DB)', () => {
  const Video = VideoModule as any;

  it('indexes[] contains a unique composite index on (channel_id, youtube_id) named videos_channel_youtube_unique', () => {
    const indexes: any[] = Video.options?.indexes ?? [];
    const compositeUnique = indexes.find(
      (idx: any) =>
        idx.unique === true &&
        idx.fields?.includes('channel_id') &&
        idx.fields?.includes('youtube_id')
    );
    expect(compositeUnique).toBeDefined();
    expect(compositeUnique.name).toBe('videos_channel_youtube_unique');
  });

  it('videos_channel_youtube_unique composite index is the FIRST entry in indexes[] (Sequelize 6 bulkCreate conflict target)', () => {
    const indexes: any[] = Video.options?.indexes ?? [];
    expect(indexes.length).toBeGreaterThan(0);
    const firstIndex = indexes[0];
    expect(firstIndex.unique).toBe(true);
    expect(firstIndex.name).toBe('videos_channel_youtube_unique');
    expect(firstIndex.fields).toContain('channel_id');
    expect(firstIndex.fields).toContain('youtube_id');
  });

  it('rawAttributes.youtubeId has no field-level unique (global unique removed for per-channel scoping)', () => {
    const youtubeIdAttr: any = Video.rawAttributes?.youtubeId;
    expect(youtubeIdAttr).toBeDefined();
    expect(youtubeIdAttr.unique).toBeFalsy();
  });
});
