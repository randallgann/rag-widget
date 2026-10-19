import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { Request, Response, NextFunction } from 'express';
import { Op } from 'sequelize';

/**
 * Issue #14: GET /api/collections. The controller is called directly with a fake req/res; the
 * models are mocked. The Channel mock evaluates the where-clause it is given, so a missing
 * kind or user filter shows up as a leaked row, not only as a different call argument.
 */

type MockFn = jest.Mock<(...args: unknown[]) => Promise<unknown>>;

const channelRows = [
  { id: 'col-new', userId: 'user-1', kind: 'collection', name: 'Transcription 2026-10-17T12:00:00Z', createdAt: new Date('2026-10-17T12:00:00Z') },
  { id: 'col-old', userId: 'user-1', kind: 'collection', name: 'Transcription 2026-10-16T09:00:00Z', createdAt: new Date('2026-10-16T09:00:00Z') },
  { id: 'ch-1', userId: 'user-1', kind: 'channel', name: 'A YouTube channel', createdAt: new Date('2026-10-15T00:00:00Z') },
  { id: 'col-other', userId: 'user-2', kind: 'collection', name: 'Someone else', createdAt: new Date('2026-10-17T00:00:00Z') }
];

const mockChannelFindAll: MockFn = jest.fn(async (opts: unknown) =>
  channelRows.filter(r => Object.entries((opts as { where: Record<string, unknown> }).where)
    .every(([k, v]) => (r as Record<string, unknown>)[k] === v)));
const mockJobFindAll: MockFn = jest.fn();
const mockTxFindAll: MockFn = jest.fn();
const mockVideoCounts: MockFn = jest.fn();
const mockGetUserByAuth0Id: MockFn = jest.fn();

jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: { findAll: (...a: unknown[]) => mockChannelFindAll(...a) }
}));
jest.mock('../../../../src/db/models/IngestJob', () => ({
  __esModule: true,
  default: { findAll: (...a: unknown[]) => mockJobFindAll(...a) }
}));
jest.mock('../../../../src/db/models/TokenTransaction', () => ({
  __esModule: true,
  default: { findAll: (...a: unknown[]) => mockTxFindAll(...a) }
}));
jest.mock('../../../../src/api/controllers/v1/v1ChannelController', () => ({
  __esModule: true,
  videoCountsByChannel: (...a: unknown[]) => mockVideoCounts(...a)
}));
jest.mock('../../../../src/services/userService', () => ({
  __esModule: true,
  userService: { getUserByAuth0Id: (...a: unknown[]) => mockGetUserByAuth0Id(...a) }
}));
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() }
}));

import { getUserCollections } from '../../../../src/api/controllers/collectionController';

interface FakeRes { status: jest.Mock; json: jest.Mock }
const makeRes = (): FakeRes => {
  const res: FakeRes = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  return res;
};
const makeReq = (auth0Id?: string) => ({ user: auth0Id ? { userId: auth0Id } : undefined }) as unknown as Request;
const collectionsOf = (res: FakeRes) =>
  (res.json.mock.calls[0][0] as { data: { collections: Array<Record<string, unknown>> } }).data.collections;

const job = (o: Record<string, unknown>) => ({
  status: 'completed', videosAccepted: 0, videosCompleted: 0, videosFailed: 0,
  priceUsdMicros: 0, creditedUsdMicros: 0, updatedAt: new Date('2026-10-17T13:00:00Z'), ...o
});

describe('collectionController.getUserCollections (GET /api/collections)', () => {
  let next: jest.Mock;
  const run = (req: Request, res: FakeRes) =>
    getUserCollections(req, res as unknown as Response, next as unknown as NextFunction);

  beforeEach(() => {
    jest.clearAllMocks();
    next = jest.fn();
    mockGetUserByAuth0Id.mockResolvedValue({ id: 'user-1' });
    mockVideoCounts.mockResolvedValue(new Map([['col-new', 3]]));
    // Newest first, as the controller orders them. col-new has two jobs; col-old has none.
    mockJobFindAll.mockResolvedValue([
      job({ channelId: 'col-new', status: 'processing', videosAccepted: 2, videosCompleted: 1, videosFailed: 0,
        priceUsdMicros: '400000', creditedUsdMicros: '0', updatedAt: new Date('2026-10-17T14:00:00Z') }),
      job({ channelId: 'col-new', status: 'partial', videosAccepted: 2, videosCompleted: 1, videosFailed: 1,
        priceUsdMicros: 1100000, creditedUsdMicros: 550000 })
    ]);
    mockTxFindAll.mockResolvedValue([{ description: 'v1 collection query col-new', count: '4' }]);
  });

  it('lists the user\'s kind = collection rows only, newest first', async () => {
    const res = makeRes();
    await run(makeReq('auth0|user-1'), res);

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(mockChannelFindAll).toHaveBeenCalledWith({
      where: { userId: 'user-1', kind: 'collection' },
      order: [['createdAt', 'DESC']]
    });
    expect(collectionsOf(res).map(c => c.id)).toEqual(['col-new', 'col-old']);
    expect(mockVideoCounts).toHaveBeenCalledWith(['col-new', 'col-old']);
  });

  it('maps sources, the latest job, money summed across jobs and the charged query count', async () => {
    const res = makeRes();
    await run(makeReq('auth0|user-1'), res);

    const [newest] = collectionsOf(res);
    expect(newest).toEqual({
      id: 'col-new',
      title: 'Transcription 2026-10-17T12:00:00Z',
      createdAt: new Date('2026-10-17T12:00:00Z'),
      sourcesCount: 3,
      ingest: {
        status: 'processing',
        videosAccepted: 2,
        videosCompleted: 1,
        videosFailed: 0,
        jobCount: 2,
        updatedAt: new Date('2026-10-17T14:00:00Z')
      },
      price_usd: '1.50',
      price_usd_micros: 1500000,
      credited_usd: '0.55',
      credited_usd_micros: 550000,
      queryCount: 4
    });
  });

  it('a collection with no job and no charged query → ingest null, zero money, queryCount 0', async () => {
    const res = makeRes();
    await run(makeReq('auth0|user-1'), res);

    const old = collectionsOf(res)[1];
    expect(old).toMatchObject({
      id: 'col-old', sourcesCount: 0, ingest: null,
      price_usd: '0.00', price_usd_micros: 0, credited_usd: '0.00', credited_usd_micros: 0, queryCount: 0
    });
  });

  it('counts queries by exact description match on the user\'s consumption rows, never LIKE', async () => {
    await run(makeReq('auth0|user-1'), makeRes());

    const where = (mockTxFindAll.mock.calls[0][0] as { where: unknown }).where;
    expect(where).toEqual({
      userId: 'user-1',
      transactionType: 'consumption',
      ingestJobId: null,
      description: { [Op.in]: ['v1 collection query col-new', 'v1 collection query col-old'] }
    });
    expect((mockJobFindAll.mock.calls[0][0] as { where: unknown }).where).toEqual({ channelId: { [Op.in]: ['col-new', 'col-old'] } });
  });

  it('no collections → an empty list without querying jobs or transactions', async () => {
    mockGetUserByAuth0Id.mockResolvedValue({ id: 'user-3' });
    mockVideoCounts.mockResolvedValue(new Map());
    const res = makeRes();
    await run(makeReq('auth0|user-3'), res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(collectionsOf(res)).toEqual([]);
    expect(mockJobFindAll).not.toHaveBeenCalled();
    expect(mockTxFindAll).not.toHaveBeenCalled();
  });

  it('401 without a signed-in user', async () => {
    const res = makeRes();
    await run(makeReq(), res);

    expect(res.json).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 401 }));
    expect(mockChannelFindAll).not.toHaveBeenCalled();
  });

  it('404 when the user is not in the database', async () => {
    mockGetUserByAuth0Id.mockResolvedValue(null);
    const res = makeRes();
    await run(makeReq('auth0|ghost'), res);

    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 404 }));
  });
});
