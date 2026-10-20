import { describe, it, expect, jest } from '@jest/globals';

/**
 * Issue #26: /v1 channel status comes from the Qdrant collection first. chat-copilot builds the
 * kernel on demand, so a failed kernel warm-up is an error only while the channel has no collection.
 */

jest.mock('../../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../../../../src/db/models/Channel', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../../src/db/models/Video', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../../src/db/models/IngestJob', () => ({ __esModule: true, default: {} }));

import { mapChannelStatus, V1ChannelStatus } from '../../../../../src/api/controllers/v1/mappers';
import type Channel from '../../../../../src/db/models/Channel';

const channel = (kernelStatus: string, qdrantCollectionStatus: string) => ({ kernelStatus, qdrantCollectionStatus }) as unknown as Channel;

describe('mapChannelStatus', () => {
  const table: Array<[string, string, string, V1ChannelStatus]> = [
    ['the reported rows: collection created, stale kernel failure', 'failed', 'created', 'ready'],
    ['collection created, kernel created', 'created', 'created', 'ready'],
    ['collection failed', 'created', 'failed', 'error'],
    ['collection failed, kernel failed', 'failed', 'failed', 'error'],
    ['no collection, kernel failed', 'failed', 'pending', 'error'],
    ['collection creating', 'created', 'creating', 'indexing'],
    ['collection creating, kernel failed', 'failed', 'creating', 'indexing'],
    ['kernel creating, no collection', 'creating', 'pending', 'indexing'],
    ['both pending', 'pending', 'pending', 'pending'],
    ['kernel created, no collection yet', 'created', 'pending', 'pending'],
  ];

  it.each(table)('%s (kernel %s, collection %s) → %s', (_label, kernelStatus, qdrantCollectionStatus, expected) => {
    expect(mapChannelStatus(channel(kernelStatus, qdrantCollectionStatus))).toBe(expected);
  });
});
