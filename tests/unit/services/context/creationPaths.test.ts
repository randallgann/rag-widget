/**
 * creationPaths.test.ts — KC-17 Task 3.
 *
 * The two creation paths whose linkage is NOT covered by an existing per-service suite:
 *   - widgetController.createWidget    -> a CHANNEL-BOUND widget must point at its CHANNEL's
 *                                         context row, never one of its own (KC-15 / F-05).
 *   - widgetService.createWidgetCentric -> a STANDALONE widget gets an origin='widget' row, and
 *                                         its qdrant_collection_name stays byte-identical (D-07).
 *
 * (Channel creation is pinned by channelService.contextIdentity.test.ts; demo creation + adoption
 * by demoWidgetService.test.ts; /v1 channel creation by v1WriteApi.test.ts.)
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';

jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

// The sentinel transaction: assertions below prove the entity insert and its linkage share it.
//
// The default export must be a REAL Sequelize instance (it never connects — `new Sequelize()`
// only builds config): the models this suite does not mock still run `Model.init` against it.
// Only `transaction` is stubbed, to run its callback inline.
const MOCK_TX = { id: 'mock-tx' };
jest.mock('../../../../src/config/db', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Sequelize } = require('sequelize');
  const instance = new Sequelize('postgres://u:p@localhost:5432/testdb', { logging: false });
  instance.transaction = (cb: any) => cb({ id: 'mock-tx' });
  return { __esModule: true, default: instance };
});

jest.mock('../../../../src/db/models/Widget', () => ({
  __esModule: true,
  default: { create: jest.fn(), findByPk: jest.fn(), findAll: jest.fn(), findOne: jest.fn() },
}));

jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: { create: jest.fn(), findByPk: jest.fn(), findOne: jest.fn() },
}));

jest.mock('../../../../src/db/models/Folder', () => ({
  __esModule: true,
  default: { findByPk: jest.fn() },
}));

jest.mock('../../../../src/db/models/KnowledgeContext', () => ({
  __esModule: true,
  default: { findByPk: jest.fn(), findOne: jest.fn(), bulkCreate: jest.fn() },
}));

jest.mock('../../../../src/db/models/ApiKey', () => ({
  __esModule: true,
  default: { findAll: jest.fn(), findOne: jest.fn(), create: jest.fn() },
}));

jest.mock('../../../../src/services/userService', () => ({
  __esModule: true,
  userService: { getUserByAuth0Id: jest.fn() },
}));

jest.mock('../../../../src/services/kernel/kernelService', () => ({
  __esModule: true,
  kernelService: { createKernelForWidget: jest.fn(), deleteKernelForWidget: jest.fn() },
}));

import Widget from '../../../../src/db/models/Widget';
import Channel from '../../../../src/db/models/Channel';
import KnowledgeContext from '../../../../src/db/models/KnowledgeContext';
import { userService } from '../../../../src/services/userService';
import { createWidget } from '../../../../src/api/controllers/widgetController';
import { widgetService } from '../../../../src/services/widget/widgetService';

type AnyMock = jest.Mock<(...args: any[]) => any>;

const mockedWidgetCreate = Widget.create as unknown as AnyMock;
const mockedChannelFindByPk = Channel.findByPk as unknown as AnyMock;
const mockedKcBulkCreate = KnowledgeContext.bulkCreate as unknown as AnyMock;
const mockedKcFindOne = KnowledgeContext.findOne as unknown as AnyMock;
const mockedKcFindByPk = KnowledgeContext.findByPk as unknown as AnyMock;
const mockedGetUserByAuth0Id = userService.getUserByAuth0Id as unknown as AnyMock;

const USER_ID = 'user-1';

beforeEach(() => {
  jest.clearAllMocks();
  mockedKcBulkCreate.mockResolvedValue([]);
  mockedKcFindByPk.mockResolvedValue(null);
});

// ===========================================================================
describe('widgetController.createWidget — the CHANNEL-BOUND path (KC-15)', () => {
  const makeRes = () => {
    const res: any = {};
    res.status = jest.fn(() => res);
    res.json = jest.fn(() => res);
    return res;
  };

  it('🔴 the new widget points at its CHANNEL\'s context row — never one of its own', async () => {
    mockedGetUserByAuth0Id.mockResolvedValue({ id: USER_ID });

    // A post-014 channel: it already HAS a registry row.
    const channelDataValues = {
      id: 'ch-1',
      name: 'The Channel',
      userId: USER_ID,
      folderId: 'f-1',
      contextId: 'ai-news-daily',
      qdrantCollectionName: 'cc-user-1-ai-news-daily-default',
      knowledgeContextId: 'kc-channel',
    };
    const channel = {
      ...channelDataValues,
      dataValues: channelDataValues,
      isNewRecord: false,
      update: jest.fn(),
    };
    mockedChannelFindByPk.mockResolvedValue(channel);

    // resolveForChannel takes the FK fast path and returns the channel's registry row...
    mockedKcFindByPk.mockResolvedValue({
      id: 'kc-channel',
      userId: USER_ID,
      contextId: 'ai-news-daily',
      origin: 'channel',
    });
    // ...and ensureKnowledgeContext finds that SAME row for the same (userId, contextId) pair.
    mockedKcFindOne.mockResolvedValue({
      id: 'kc-channel',
      userId: USER_ID,
      contextId: 'ai-news-daily',
      origin: 'channel',
    });

    mockedWidgetCreate.mockImplementation(async (attrs: any) => ({ id: 'w-1', ...attrs }));

    const req: any = {
      body: { name: 'My Widget', channelId: 'ch-1' },
      user: { userId: 'auth0|abc' },
    };
    const res = makeRes();
    await createWidget(req, res, jest.fn() as any);

    expect(res.status).toHaveBeenCalledWith(201);

    // THE ASSERTION: the widget's FK === the channel's FK. Same row, one namespace.
    const createdAttrs = mockedWidgetCreate.mock.calls[0][0] as any;
    expect(createdAttrs.knowledgeContextId).toBe('kc-channel');
    expect(createdAttrs.knowledgeContextId).toBe(channel.knowledgeContextId);
    expect(createdAttrs.channelId).toBe('ch-1');

    // The widget insert joined the transaction.
    expect(mockedWidgetCreate).toHaveBeenCalledWith(expect.anything(), { transaction: MOCK_TX });

    // T-24-13: the registry row is ensured with the CHANNEL's userId (never the caller's, if
    // they ever diverge) and NEVER a widget-slug context (that is the F-05 bug KC-15 forbids).
    expect(mockedKcBulkCreate).toHaveBeenCalledWith(
      [expect.objectContaining({
        userId: USER_ID,
        contextId: 'ai-news-daily',
        origin: 'channel',
      })],
      expect.objectContaining({ ignoreDuplicates: true, transaction: MOCK_TX }),
    );
  });

  it('403s (and creates nothing) when the caller does not own the channel', async () => {
    mockedGetUserByAuth0Id.mockResolvedValue({ id: USER_ID });
    mockedChannelFindByPk.mockResolvedValue({ id: 'ch-1', userId: 'someone-else' });

    const req: any = {
      body: { name: 'My Widget', channelId: 'ch-1' },
      user: { userId: 'auth0|abc' },
    };
    const res = makeRes();
    await createWidget(req, res, jest.fn() as any);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(mockedWidgetCreate).not.toHaveBeenCalled();
    expect(mockedKcBulkCreate).not.toHaveBeenCalled();
  });
});

// ===========================================================================
describe('widgetService.createWidgetCentric — the STANDALONE path', () => {
  it('registers an origin=widget row and keeps qdrantCollectionName byte-identical (D-07)', async () => {
    mockedKcFindOne.mockResolvedValue({
      id: 'kc-widget',
      userId: USER_ID,
      contextId: 'my-widget-abc',
      origin: 'widget',
    });
    mockedWidgetCreate.mockImplementation(async (attrs: any) => ({
      id: 'w-1',
      ...attrs,
      update: jest.fn(),
    }));

    await widgetService.createWidgetCentric(USER_ID, { name: 'My Widget' } as any);

    const createdAttrs = mockedWidgetCreate.mock.calls[0][0] as any;
    const slug: string = createdAttrs.slug;

    // The generated slug is `my-widget-{base36 timestamp}` (D-08: slug-gen unchanged).
    expect(slug).toMatch(/^my-widget-[a-z0-9]+$/);

    // 🔴 D-07: the stored name is still exactly `cc-{userId}-{slug}-default`. If this ever
    // changes shape, every existing standalone widget's vectors become unreachable.
    expect(createdAttrs.qdrantCollectionName).toBe(`cc-${USER_ID}-${slug}-default`);
    expect(createdAttrs.channelId).toBeUndefined(); // standalone

    expect(mockedWidgetCreate).toHaveBeenCalledWith(expect.anything(), { transaction: MOCK_TX });

    expect(mockedKcBulkCreate).toHaveBeenCalledWith(
      [expect.objectContaining({ userId: USER_ID, contextId: slug, origin: 'widget' })],
      expect.objectContaining({ ignoreDuplicates: true, transaction: MOCK_TX }),
    );
  });

  it('a slug colliding with an existing CHANNEL context attaches to that row — and the widget stays standalone', async () => {
    // The W4 class at CREATION time. ensureKnowledgeContext's ON CONFLICT DO NOTHING + lookup
    // returns the EXISTING (channel-origin) row. That is correct: same (userId, contextId) =
    // same Qdrant collection = one row. The widget is still standalone, so collectionNameForWidget
    // keeps honoring its STORED name — which is why name authority is keyed on channelId, not origin.
    mockedKcFindOne.mockResolvedValue({
      id: 'kc-shared',
      userId: USER_ID,
      contextId: 'collides',
      origin: 'channel',   // ← the EXISTING row's origin, not the requested 'widget'
    });
    mockedWidgetCreate.mockImplementation(async (attrs: any) => ({
      id: 'w-1',
      ...attrs,
      update: jest.fn(),
    }));

    const widget: any = await widgetService.createWidgetCentric(USER_ID, { name: 'Collides' } as any);

    // Exactly one insert attempt; the existing row wins and is SHARED.
    expect(mockedKcBulkCreate).toHaveBeenCalledTimes(1);
    expect(widget.update).toHaveBeenCalledWith(
      { knowledgeContextId: 'kc-shared' },
      { transaction: MOCK_TX },
    );
  });
});
