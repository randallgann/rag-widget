import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { Request, Response, NextFunction } from 'express';

/**
 * T3-P3 (R1, F13): a synthesized principal (authMode 'x402': the payer, or a collection
 * token) has no programmatic_api_keys row, so /v1 query, chat and the write controller never
 * stamp key usage (recordUsage) or write an allowlist row for it. Keyed callers unchanged.
 */

const mockRecordUsage = jest.fn<(...a: unknown[]) => Promise<void>>();
const mockQuery = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockApiKeyChannelCreate = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockAddVideoSource = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../../../src/services/programmaticApiKey/programmaticApiKeyService', () => ({
  __esModule: true,
  programmaticApiKeyService: { recordUsage: (...a: unknown[]) => mockRecordUsage(...a) },
}));
jest.mock('../../../../src/services/programmaticApiKey/authorization', () => ({
  __esModule: true,
  authorizeChannelAccess: async () => ({ id: 'ch-1', userId: 'u-1', kind: 'channel' }),
  requireScope: () => undefined,
}));
jest.mock('../../../../src/services/v1/v1QueryService', () => ({ __esModule: true, v1QueryService: { query: (...a: unknown[]) => mockQuery(...a) } }));
jest.mock('../../../../src/services/v1/v1IngestionService', () => ({ __esModule: true, v1IngestionService: { addVideoSource: (...a: unknown[]) => mockAddVideoSource(...a) } }));
jest.mock('../../../../src/db/models/ApiKeyChannel', () => ({ __esModule: true, default: { create: (...a: unknown[]) => mockApiKeyChannelCreate(...a) } }));
const created = { id: 'ch-new', name: 'C', update: async () => undefined } as Record<string, unknown>;
jest.mock('../../../../src/db/models/Channel', () => ({ __esModule: true, default: { create: async () => created } }));
jest.mock('../../../../src/config/db', () => ({ __esModule: true, default: { transaction: (cb: (t: unknown) => unknown) => Promise.resolve(cb({})) } }));
jest.mock('../../../../src/services/context/knowledgeContextResolver', () => ({
  __esModule: true,
  computeChannelRefForCreation: async () => ({ userId: 'u-1', contextId: 'ch-new' }),
  ensureKnowledgeContext: async () => ({ id: 'kc-1' }),
  collectionName: () => 'cc-u-1-ch-new-default',
}));
jest.mock('../../../../src/config/logger', () => ({ __esModule: true, logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

import { postQuery } from '../../../../src/api/controllers/v1/v1QueryController';
import { postChat } from '../../../../src/api/controllers/v1/v1ChatController';
import { createChannel, addSource } from '../../../../src/api/controllers/v1/v1WriteController';

const keyed = { keyId: 'key-1', publicKeyId: 'pub', ownerUserId: 'u-1', scopes: ['read', 'write', 'query'], allChannels: false, allowedChannelIds: ['ch-1'], rateLimitPerMinute: 60, budgetUsdMicrosPeriod: null };
const payer = { ...keyed, authMode: 'x402', keyId: 'x402', publicKeyId: 'x402' };

async function call(handler: (req: Request, res: Response, next: NextFunction) => unknown, principal: unknown, body: unknown) {
  const req = { body, params: { channelId: 'ch-1' }, principal, ip: '1.2.3.4', header: () => undefined, on: () => undefined } as unknown as Request;
  const res = {
    status() { return res; }, json() { return res; }, setHeader() { return res; }, write() { return true; },
    end() { return res; }, flushHeaders() { return undefined; }, writeHead() { return res; }, headersSent: false,
  } as unknown as Response;
  let error: unknown;
  await handler(req, res, ((e?: unknown) => { error = e; }) as NextFunction);
  return error;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRecordUsage.mockImplementation(async () => undefined);
  mockQuery.mockImplementation(async () => ({ answer: 'a', citations: [], session_id: 's', usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0 } }));
  mockAddVideoSource.mockImplementation(async () => ({ id: 'v-1', youtubeId: 'aaaaaaaaaaa', title: 'T', processingStatus: 'pending', channelId: 'ch-1', createdAt: new Date(), updatedAt: new Date() }));
});

describe.each([
  ['POST /v1/query', postQuery, { query: 'q', channel_id: 'ch-1' }],
  ['POST /v1/chat', postChat, { message: 'm', channel_id: 'ch-1' }],
  ['POST /v1/channels/{id}/sources', addSource, { type: 'video', youtube_video_id: 'aaaaaaaaaaa' }],
] as [string, (req: Request, res: Response, next: NextFunction) => unknown, unknown][])('%s', (_label, handler, body) => {
  it('stamps usage for a key', async () => {
    expect(await call(handler, keyed, body)).toBeUndefined();
    expect(mockRecordUsage).toHaveBeenCalledWith('key-1', '1.2.3.4');
  });
  it('never for an x402 principal', async () => {
    expect(await call(handler, payer, body)).toBeUndefined();
    expect(mockRecordUsage).not.toHaveBeenCalled();
  });
});

describe('POST /v1/channels', () => {
  it('a scoped key gets its allowlist row and a usage stamp', async () => {
    await call(createChannel, { ...keyed, allowedChannelIds: [] }, { title: 'T' });
    expect(mockApiKeyChannelCreate).toHaveBeenCalledWith({ apiKeyId: 'key-1', channelId: 'ch-new' }, expect.anything());
    expect(mockRecordUsage).toHaveBeenCalled();
  });
  it('an x402 principal writes no allowlist row (no key id reaches api_key_channels) and no stamp', async () => {
    await call(createChannel, { ...payer, allowedChannelIds: [] }, { title: 'T' });
    expect(mockApiKeyChannelCreate).not.toHaveBeenCalled();
    expect(mockRecordUsage).not.toHaveBeenCalled();
  });
});
