import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * Issue #34 P3-R5: add_source (POST /v1/channels/{id}/sources, the MCP add_source tool) is a
 * charged channel ingest through ingestJobService.accept(), keyed to the API key's owner. Its
 * public contract stays: the Source for the one video, 409 when it is already in the channel, a
 * 402 "Insufficient balance" when the balance is short (accept's own 402), 400 for a video
 * YouTube refuses.
 */

type AsyncFn = (...a: unknown[]) => Promise<unknown>;

const mockVideoFindOne = jest.fn<AsyncFn>();
jest.mock('../../../../src/db/models/Video', () => ({ __esModule: true, default: { findOne: (...a: unknown[]) => mockVideoFindOne(...a) } }));
jest.mock('../../../../src/db/models/Channel', () => ({ __esModule: true, default: {} }));
const mockAccept = jest.fn<AsyncFn>();
jest.mock('../../../../src/services/ingest/ingestJobService', () => ({ __esModule: true, ingestJobService: { accept: (...a: unknown[]) => mockAccept(...a) } }));

import { v1IngestionService } from '../../../../src/services/v1/v1IngestionService';
import { problems } from '../../../../src/api/middlewares/problemDetails';

const principal = { keyId: 'key-1', ownerUserId: 'user-1' } as never;
const channel = { id: 'chan-1', userId: 'user-1' } as never;
const VIDEO_ID = 'dQw4w9WgXcQ';

beforeEach(() => {
  jest.clearAllMocks();
});

describe('add_source through accept() (P3-R5)', () => {
  it('charges through accept() for the one video and returns its Source row', async () => {
    const created = { id: 'src-1', youtubeId: VIDEO_ID };
    mockVideoFindOne.mockResolvedValueOnce(null).mockResolvedValueOnce(created);
    mockAccept.mockResolvedValue({ id: 'job-1', videosAccepted: 1, rejected: [] });

    const video = await v1IngestionService.addVideoSource(principal, channel, VIDEO_ID);

    expect(mockAccept).toHaveBeenCalledWith(principal, channel, { url: `https://www.youtube.com/watch?v=${VIDEO_ID}` });
    expect(mockVideoFindOne).toHaveBeenLastCalledWith({ where: { ingestJobId: 'job-1', youtubeId: VIDEO_ID } });
    expect(video).toBe(created);
  });

  it('a video already in the channel is still a 409, and nothing is charged', async () => {
    mockVideoFindOne.mockResolvedValue({ id: 'src-0' });
    await expect(v1IngestionService.addVideoSource(principal, channel, VIDEO_ID)).rejects.toMatchObject({ status: 409 });
    expect(mockAccept).not.toHaveBeenCalled();
  });

  it("a short balance is accept()'s 402 Insufficient balance", async () => {
    mockVideoFindOne.mockResolvedValue(null);
    mockAccept.mockRejectedValue(problems.insufficientBalance({ requiredUsdMicros: 30_000, balanceUsdMicros: 10_000 }));
    await expect(v1IngestionService.addVideoSource(principal, channel, VIDEO_ID)).rejects.toMatchObject({
      status: 402, title: 'Insufficient balance', detail: 'This costs $0.03; your balance is $0.01.',
    });
  });

  it.each([
    ['private', 'video is private'],
    ['live', 'video is live and cannot be transcribed yet'],
    ['too_long', 'video is longer than the maximum length'],
    ['not_found', 'video not found on YouTube'],
  ])('a %s video is a 400 (nothing created, nothing charged)', async (reason, message) => {
    mockVideoFindOne.mockResolvedValue(null);
    mockAccept.mockResolvedValue({ id: 'job-2', videosAccepted: 0, rejected: [{ videoId: VIDEO_ID, reason }] });
    await expect(v1IngestionService.addVideoSource(principal, channel, VIDEO_ID)).rejects.toMatchObject({
      status: 400,
      errors: [{ field: 'youtube_video_id', message }],
    });
  });

  it('an invalid id is a 400 before any charge', async () => {
    await expect(v1IngestionService.addVideoSource(principal, channel, 'nope')).rejects.toMatchObject({ status: 400 });
    expect(mockAccept).not.toHaveBeenCalled();
  });
});
