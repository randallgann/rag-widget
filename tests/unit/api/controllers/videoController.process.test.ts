import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';

/**
 * Issue #34 P3-R1..R4: the dashboard's processing endpoints. POST /api/channels/:id/quote prices
 * the selection (nothing charged); POST /api/channels/:id/process needs the quote_id and answers
 * 409 (fresh quote) or 402 (short balance) without charging. The broken, uncharged duplicate
 * POST /api/videos/channels/:channelId/process is gone.
 */

type AsyncFn = (...a: unknown[]) => Promise<unknown>;

const mockGetUser = jest.fn<AsyncFn>();
jest.mock('../../../../src/services/userService', () => ({ __esModule: true, userService: { getUserByAuth0Id: (...a: unknown[]) => mockGetUser(...a) } }));
const mockChannelFindOne = jest.fn<AsyncFn>();
jest.mock('../../../../src/db/models/Channel', () => ({ __esModule: true, default: { findOne: (...a: unknown[]) => mockChannelFindOne(...a) } }));
jest.mock('../../../../src/db/models/Video', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../src/config/logger', () => ({ __esModule: true, logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock('../../../../src/services/kernel/kernelService', () => ({ __esModule: true, kernelService: {} }));
jest.mock('../../../../src/services/context/knowledgeContextResolver', () => ({ __esModule: true, resolveForChannel: jest.fn(), collectionName: jest.fn() }));

const mockQuote = jest.fn<AsyncFn>();
const mockAccept = jest.fn<AsyncFn>();
class DashboardQuoteConflict extends Error {
  constructor(public quote: unknown, message: string) { super(message); }
}
class DashboardInsufficientBalance extends Error {
  constructor(public quote: unknown, public requiredUsdMicros: number, public balanceUsdMicros: number, public paymentRequired: boolean) { super('short'); }
}
jest.mock('../../../../src/services/ingest/ingestJobService', () => ({
  __esModule: true,
  ingestJobService: { dashboardQuote: (...a: unknown[]) => mockQuote(...a), acceptExisting: (...a: unknown[]) => mockAccept(...a) },
  DashboardQuoteConflict,
  DashboardInsufficientBalance,
}));

import { processChannelVideos, quoteChannelVideos } from '../../../../src/api/controllers/videoController';
import { ProblemError } from '../../../../src/api/middlewares/problemDetails';

const QUOTE = { quote_id: 'qt_AAAAAAAAAAAAAAAAAAAAAAAA', videos: 2, billed_minutes: 12, price_usd_micros: 120_000 };

function call(handler: typeof processChannelVideos, body: unknown) {
  const req = { user: { userId: 'auth0|u' }, params: { id: 'chan-1' }, body } as unknown as Request;
  const json = jest.fn();
  const status = jest.fn(() => ({ json }));
  const next = jest.fn();
  return handler(req, { status } as unknown as Response, next as unknown as NextFunction).then(() => ({ status, json, next }));
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue({ id: 'user-1' });
  mockChannelFindOne.mockResolvedValue({ id: 'chan-1', userId: 'user-1' });
  mockQuote.mockResolvedValue(QUOTE);
});

describe('POST /api/channels/:id/quote', () => {
  it('prices the selection for the channel owner, charging nothing', async () => {
    const { status, json } = await call(quoteChannelVideos, { videoIds: ['v1', 'v2'] });
    expect(mockChannelFindOne).toHaveBeenCalledWith({ where: { id: 'chan-1', userId: 'user-1' } });
    expect(mockQuote).toHaveBeenCalledWith('user-1', { id: 'chan-1', userId: 'user-1' }, ['v1', 'v2']);
    expect(status).toHaveBeenCalledWith(200);
    expect(json).toHaveBeenCalledWith({ status: 'success', data: QUOTE });
    expect(mockAccept).not.toHaveBeenCalled();
  });

  it('a YouTube outage while pricing is a 503 in the dashboard shape', async () => {
    mockQuote.mockRejectedValue(new ProblemError({ status: 503, title: 'YouTube unavailable', detail: 'Try again', typeSlug: 'upstream-unavailable' }));
    const { status, json } = await call(quoteChannelVideos, { videoIds: ['v1'] });
    expect(status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({ status: 'error', message: 'Try again' });
  });

  it('an empty selection is a 400', async () => {
    const { next } = await call(quoteChannelVideos, { videoIds: [] });
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 400 }));
  });
});

describe('POST /api/channels/:id/process', () => {
  it('without a quote_id it answers 409 with a quote and charges nothing', async () => {
    const { status, json } = await call(processChannelVideos, { videoIds: ['v1'] });
    expect(status).toHaveBeenCalledWith(409);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ code: 'QUOTE_REQUIRED', data: { quote: QUOTE } }));
    expect(mockAccept).not.toHaveBeenCalled();
  });

  it('with its quote it processes for the quoted price', async () => {
    mockAccept.mockResolvedValue({ id: 'job-1', videosAccepted: 2, billedMinutes: 12, priceUsdMicros: 120_000 });
    const { status, json } = await call(processChannelVideos, { videoIds: ['v1', 'v2'], quote_id: QUOTE.quote_id });
    expect(mockAccept).toHaveBeenCalledWith('user-1', { id: 'chan-1', userId: 'user-1' }, ['v1', 'v2'], QUOTE.quote_id);
    expect(status).toHaveBeenCalledWith(200);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ status: 'success', data: { jobId: 'job-1', processingCount: 2, billedMinutes: 12, priceUsd: '0.12' } }));
  });

  it('a changed selection or expired quote is a 409 with the fresh quote', async () => {
    mockAccept.mockRejectedValue(new DashboardQuoteConflict(QUOTE, 'The quote has expired. Review the new price.'));
    const { status, json } = await call(processChannelVideos, { videoIds: ['v1'], quote_id: QUOTE.quote_id });
    expect(status).toHaveBeenCalledWith(409);
    expect(json).toHaveBeenCalledWith({ status: 'error', code: 'QUOTE_CHANGED', message: 'The quote has expired. Review the new price.', data: { quote: QUOTE } });
  });

  it('a short balance is a 402 with the D1 copy and the quote', async () => {
    mockAccept.mockRejectedValue(new DashboardInsufficientBalance(QUOTE, 120_000, 50_000, false));
    const { status, json } = await call(processChannelVideos, { videoIds: ['v1'], quote_id: QUOTE.quote_id });
    expect(status).toHaveBeenCalledWith(402);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({
      code: 'INSUFFICIENT_BALANCE',
      message: 'This costs $0.12; your balance is $0.05.',
      data: expect.objectContaining({ quote: QUOTE }),
    }));
  });
});

describe('routes (P3-R4)', () => {
  const paths = (router: express.Router) =>
    (router.stack as Array<{ route?: { path: string; methods: Record<string, boolean> } }>)
      .filter(layer => layer.route)
      .map(layer => `${Object.keys(layer.route!.methods)[0].toUpperCase()} ${layer.route!.path}`);

  it('the uncharged duplicate POST /api/videos/channels/:channelId/process is gone', async () => {
    jest.doMock('../../../../src/api/middlewares/auth', () => ({ __esModule: true, validateAuth0Token: jest.fn(), requireAuth: jest.fn() }));
    const { default: videoRoutes } = await import('../../../../src/api/routes/videoRoutes');
    expect(paths(videoRoutes)).not.toContain('POST /channels/:channelId/process');
  });
});
