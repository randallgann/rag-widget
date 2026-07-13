import { describe, it, expect, jest, beforeEach } from '@jest/globals';

// Mock all dependencies BEFORE importing the module under test.
// Factory mocks (not automocks) keep src/config/db out of the require graph.
jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

jest.mock('../../../../src/db/models/Channel', () => ({
  __esModule: true,
  default: { findByPk: jest.fn() },
}));

jest.mock('../../../../src/db/models/Folder', () => ({
  __esModule: true,
  default: { findByPk: jest.fn() },
}));

jest.mock('../../../../src/db/models/Widget', () => ({
  __esModule: true,
  default: { findByPk: jest.fn() },
}));

jest.mock('../../../../src/db/models/KnowledgeContext', () => ({
  __esModule: true,
  default: { findByPk: jest.fn(), findOne: jest.fn(), bulkCreate: jest.fn() },
}));

import Channel from '../../../../src/db/models/Channel';
import Folder from '../../../../src/db/models/Folder';
import Widget from '../../../../src/db/models/Widget';
import KnowledgeContext from '../../../../src/db/models/KnowledgeContext';
import { logger } from '../../../../src/config/logger';
import {
  CollectionType,
  KnowledgeContextRef,
  ContextOrigin,
  normalizeId,
  resolveForChannel,
  resolveForWidget,
  collectionNameForWidget,
  ensureKnowledgeContext,
  computeChannelRefForCreation,
  refForFolder,
  refForDocumentDefault,
  collectionName,
  collectionNamePrefix,
} from '../../../../src/services/context/knowledgeContextResolver';

// Typed mock shims. The bare `jest.Mock` form infers its resolved value as
// `never` under @jest/globals, which is the exact trap that breaks
// webhookController.test.ts at compile time — give the generics a real signature.
type FindByPkMock<T> = jest.Mock<(id: string) => Promise<T | null>>;
type LoggerMock = jest.Mock<(message: string, meta?: unknown) => void>;

const mockedChannelFindByPk = Channel.findByPk as unknown as FindByPkMock<Channel>;
const mockedFolderFindByPk = Folder.findByPk as unknown as FindByPkMock<Folder>;
const mockedLoggerWarn = logger.warn as unknown as LoggerMock;

// --- KC-16 registry mocks --------------------------------------------------
interface KcRow { id: string; userId: string; contextId: string; origin: ContextOrigin }
const mockedKcFindByPk = KnowledgeContext.findByPk as unknown as jest.Mock<
  (id: string) => Promise<KcRow | null>
>;
const mockedKcFindOne = KnowledgeContext.findOne as unknown as jest.Mock<
  (opts: unknown) => Promise<KcRow | null>
>;
const mockedKcBulkCreate = KnowledgeContext.bulkCreate as unknown as jest.Mock<
  (rows: unknown, opts?: unknown) => Promise<unknown[]>
>;

const kcRow = (attrs: Partial<KcRow> & { userId: string; contextId: string }): KcRow => ({
  id: 'kc-row-id',
  origin: 'channel',
  ...attrs,
});

const DEMO_ACCOUNT_ID = '00000000-0000-0000-0000-000000000001';

// --- fixture helpers -------------------------------------------------------
// The resolver's public signature takes the Sequelize model types (that is what
// 22-02/03/04 pass it). Tests feed plain objects, so cast once, here.
const makeChannel = (attrs: Partial<Channel> & { id: string; userId: string }): Channel =>
  ({ folderId: null, ...attrs } as unknown as Channel);

const makeWidget = (
  attrs: Partial<Widget> & { id: string },
): Widget =>
  ({
    userId: null,
    channelId: null,
    slug: null,
    qdrantCollectionName: null,
    ...attrs,
  } as unknown as Widget);

const makeFolder = (attrs: Partial<Folder>): Folder => (attrs as unknown as Folder);

// --- KC-09 channel fixtures ------------------------------------------------
// The B-1 hazard lives in the difference between these two builders:
//   makeFullRowChannel   -> `dataValues` HAS the identity keys (value may be null) = "loaded"
//   makeProjectedChannel -> `dataValues` LACKS them entirely                        = "never SELECTed"
// `hasOwnProperty` is the ONLY thing that can tell those apart — `!channel.contextId`
// is `true` for both, and a persist-back on the projected one destroys stored truth.
type UpdateMock = jest.Mock<(values: Record<string, unknown>) => Promise<unknown>>;
type MockChannel = Channel & { update: UpdateMock };

const withUpdate = (dataValues: Record<string, unknown>, isNewRecord = false): MockChannel => {
  const update = jest.fn() as UpdateMock;
  update.mockResolvedValue(undefined);
  return {
    ...dataValues,
    dataValues,
    isNewRecord,
    update,
  } as unknown as MockChannel;
};

/** A full row: every identity column was SELECTed (present in dataValues, possibly null). */
const makeFullRowChannel = (attrs: {
  id: string;
  userId: string;
  folderId?: string | null;
  contextId?: string | null;
  qdrantCollectionName?: string | null;
  isNewRecord?: boolean;
}): MockChannel =>
  withUpdate(
    {
      id: attrs.id,
      userId: attrs.userId,
      folderId: attrs.folderId ?? null,
      contextId: attrs.contextId ?? null,
      qdrantCollectionName: attrs.qdrantCollectionName ?? null,
    },
    attrs.isNewRecord ?? false,
  );

/** A projected row: `attributes: ['id','userId','folderId']` — identity keys ABSENT. */
const makeProjectedChannel = (attrs: {
  id: string;
  userId: string;
  folderId?: string | null;
}): MockChannel =>
  withUpdate({
    id: attrs.id,
    userId: attrs.userId,
    folderId: attrs.folderId ?? null,
  });

// --- KC-3 builders ---------------------------------------------------------
// `withUpdate` copies EXACTLY the keys handed to it into `dataValues`, so these builders
// control column PRESENCE precisely — which is the whole subject of the per-column gate.

/** Post-014 row: every identity column loaded, including the FK. */
const makeFkChannel = (attrs: {
  id: string;
  userId: string;
  folderId?: string | null;
  contextId?: string | null;
  qdrantCollectionName?: string | null;
  knowledgeContextId: string | null;
  name?: string;
}): MockChannel =>
  withUpdate({
    id: attrs.id,
    userId: attrs.userId,
    name: attrs.name ?? 'A Channel',
    folderId: attrs.folderId ?? null,
    contextId: attrs.contextId ?? null,
    qdrantCollectionName: attrs.qdrantCollectionName ?? null,
    knowledgeContextId: attrs.knowledgeContextId,
  });

/**
 * 🔴 THE NEW CLOBBER CLASS: `knowledgeContextId` IS loaded, `contextId` is NOT.
 * A gate on the instance (or on the FK column alone) would pass this and let a projected
 * read recompute from `folders` and overwrite the stored identity. Gate B must block it.
 */
const makeFkOnlyProjectedChannel = (attrs: {
  id: string;
  userId: string;
  folderId?: string | null;
  knowledgeContextId: string | null;
}): MockChannel =>
  withUpdate({
    id: attrs.id,
    userId: attrs.userId,
    folderId: attrs.folderId ?? null,
    knowledgeContextId: attrs.knowledgeContextId,
  });

type MockWidget = Widget & { update: UpdateMock };

/** A widget whose `dataValues` contains EXACTLY the keys given — presence is the point. */
const makeLoadedWidget = (dataValues: Record<string, unknown>): MockWidget => {
  const update = jest.fn() as UpdateMock;
  update.mockResolvedValue(undefined);
  return {
    ...dataValues,
    dataValues,
    isNewRecord: false,
    update,
  } as unknown as MockWidget;
};

/** A fully-loaded widget row (every column the resolver consults is present). */
const makeFullRowWidget = (attrs: {
  id: string;
  userId?: string | null;
  channelId?: string | null;
  slug?: string | null;
  qdrantCollectionName?: string | null;
  knowledgeContextId?: string | null;
  isDemo?: boolean;
  name?: string;
}): MockWidget =>
  makeLoadedWidget({
    id: attrs.id,
    name: attrs.name ?? 'A Widget',
    userId: attrs.userId ?? null,
    channelId: attrs.channelId ?? null,
    slug: attrs.slug ?? null,
    qdrantCollectionName: attrs.qdrantCollectionName ?? null,
    knowledgeContextId: attrs.knowledgeContextId ?? null,
    isDemo: attrs.isDemo ?? false,
  });

/**
 * INDEPENDENT oracle — a from-scratch TypeScript port of chat-copilot's
 * webapi/Models/Storage/QdrantCollectionName.cs `NormalizeId` + `ToString()`.
 *
 * Deliberately does NOT import from the resolver: an oracle that reuses the
 * implementation under test proves nothing. Any drift between this and the
 * resolver is an INV-KC violation and means rag-widget and chat-copilot would
 * target different Qdrant collections.
 */
const qdrantOracle = (userId: string, contextId: string, type: string): string => {
  const norm = (s: string): string =>
    s
      .split('')
      .map((c) => (/[a-zA-Z0-9]/.test(c) ? c : '-'))
      .join('');
  return `cc-${norm(userId)}-${norm(contextId)}-${norm(type)}`;
};

beforeEach(() => {
  jest.clearAllMocks();
  // Safe registry defaults. Nothing that does not LOAD the FK column ever calls findByPk,
  // so a null default cannot leak into the pre-KC-3 suites below.
  mockedKcFindByPk.mockResolvedValue(null);
  mockedKcBulkCreate.mockResolvedValue([]);
  mockedKcFindOne.mockResolvedValue(kcRow({ id: 'kc-ensured', userId: 'u1', contextId: 'ctx' }));
});

// ===========================================================================
describe('resolveForChannel (D-04)', () => {
  it('foldered channel -> folder slug, source folder-slug', async () => {
    mockedFolderFindByPk.mockResolvedValue(makeFolder({ slug: 'ai-news-daily' }));
    const channel = makeChannel({ id: 'ch-1', userId: 'u1', folderId: 'f-1' });

    const ref = await resolveForChannel(channel);

    expect(ref).toEqual({ userId: 'u1', contextId: 'ai-news-daily', source: 'folder-slug' });
    expect(mockedFolderFindByPk).toHaveBeenCalledWith('f-1');
  });

  it('folderless (legacy, F-03) channel -> channel.id, and Folder.findByPk is NOT called', async () => {
    const channel = makeChannel({ id: 'ch-1', userId: 'u1', folderId: null });

    const ref = await resolveForChannel(channel);

    expect(ref).toEqual({ userId: 'u1', contextId: 'ch-1', source: 'channel-id' });
    expect(mockedFolderFindByPk).not.toHaveBeenCalled();
  });

  it('folder row missing -> falls back to channel.id', async () => {
    mockedFolderFindByPk.mockResolvedValue(null);
    const channel = makeChannel({ id: 'ch-1', userId: 'u1', folderId: 'f-gone' });

    const ref = await resolveForChannel(channel);

    expect(ref).toEqual({ userId: 'u1', contextId: 'ch-1', source: 'channel-id' });
  });

  it('folder slug null -> falls back to channel.id', async () => {
    mockedFolderFindByPk.mockResolvedValue(makeFolder({ slug: null }));
    const channel = makeChannel({ id: 'ch-1', userId: 'u1', folderId: 'f-1' });

    const ref = await resolveForChannel(channel);

    expect(ref).toEqual({ userId: 'u1', contextId: 'ch-1', source: 'channel-id' });
  });

  it('folder slug empty string is falsy -> falls back to channel.id (Phase 23 backfill depends on this)', async () => {
    mockedFolderFindByPk.mockResolvedValue(makeFolder({ slug: '' }));
    const channel = makeChannel({ id: 'ch-1', userId: 'u1', folderId: 'f-1' });

    const ref = await resolveForChannel(channel);

    expect(ref).toEqual({ userId: 'u1', contextId: 'ch-1', source: 'channel-id' });
  });
});

// ===========================================================================
describe('KC-09 stored-first channel resolution (D-05 / STORED WINS)', () => {
  it('stored hit: returns the STORED contextId with source "stored" and NEVER queries Folder', async () => {
    const channel = makeFullRowChannel({
      id: 'ch-1',
      userId: 'u1',
      folderId: 'f-1',
      contextId: 'claude',
      qdrantCollectionName: 'cc-u1-claude-default',
    });

    const ref = await resolveForChannel(channel);

    expect(ref).toEqual({ userId: 'u1', contextId: 'claude', source: 'stored' });
    // Success criterion 3: the whole point of KC-2 — zero folder reads on the hot path.
    expect(mockedFolderFindByPk).not.toHaveBeenCalled();
    expect(channel.update).not.toHaveBeenCalled();
  });

  it('🔴 B-1 PROJECTION SAFETY: a channel loaded WITHOUT the identity columns returns the computed ref and NEVER persists', async () => {
    mockedFolderFindByPk.mockResolvedValue(makeFolder({ slug: 'claude' }));
    const channel = makeProjectedChannel({ id: 'ch-1', userId: 'u1', folderId: 'f-1' });

    // `contextId` is absent from dataValues — exactly what `attributes: ['id','userId','folderId']` yields.
    expect(Object.prototype.hasOwnProperty.call(channel.dataValues, 'contextId')).toBe(false);

    const ref = await resolveForChannel(channel);

    expect(ref).toEqual({ userId: 'u1', contextId: 'claude', source: 'folder-slug' });
    expect(channel.update).not.toHaveBeenCalled();
    expect(mockedLoggerWarn).toHaveBeenCalledWith(
      '[knowledge-context] channel loaded without identity columns; skipping persist-back',
      expect.objectContaining({ channelId: 'ch-1' }),
    );
  });

  it('🔴 B-1 THE DATA-LOSS SCENARIO: projected AND drifted (folder renamed) — computed ref returned, stored truth NOT overwritten', async () => {
    // The DB row still stores contextId='claude' (where the vectors physically live), but the
    // folder was renamed to 'claude-2'. This instance was loaded WITHOUT the identity columns,
    // so the resolver cannot see the stored value. It must therefore write NOTHING — persisting
    // 'claude-2' here would destroy the only record of where the vectors are.
    mockedFolderFindByPk.mockResolvedValue(makeFolder({ slug: 'claude-2' }));
    const channel = makeProjectedChannel({ id: 'ch-1', userId: 'u1', folderId: 'f-1' });

    const ref = await resolveForChannel(channel);

    expect(ref.contextId).toBe('claude-2'); // pre-KC-2 behavior for this request — no regression
    expect(channel.update).not.toHaveBeenCalled(); // stored 'claude' survives in the DB
  });

  it('full-row drift (folder renamed under a stored channel): the STORED value wins and nothing is written', async () => {
    // Folder slug is now 'claude-2'; stored identity says 'claude'. The vectors are in
    // cc-u1-claude-default, so 'claude' is the only correct answer. And because the fast path
    // never reads the folder, the rename is not even visible here — by construction.
    mockedFolderFindByPk.mockResolvedValue(makeFolder({ slug: 'claude-2' }));
    const channel = makeFullRowChannel({
      id: 'ch-1',
      userId: 'u1',
      folderId: 'f-1',
      contextId: 'claude',
      qdrantCollectionName: 'cc-u1-claude-default',
    });

    const ref = await resolveForChannel(channel);

    expect(ref).toEqual({ userId: 'u1', contextId: 'claude', source: 'stored' });
    expect(channel.update).not.toHaveBeenCalled();
    expect(mockedFolderFindByPk).not.toHaveBeenCalled();
  });

  it('SC-5 hand-corrupted row (stored columns disagree with each other): logs context-drift, returns the STORED contextId, writes nothing', async () => {
    const channel = makeFullRowChannel({
      id: 'ch-1',
      userId: 'u1',
      folderId: 'f-1',
      contextId: 'claude',
      qdrantCollectionName: 'cc-u1-claude-2-default', // hand-edited: no longer derivable from contextId
    });

    const ref = await resolveForChannel(channel);

    expect(ref).toEqual({ userId: 'u1', contextId: 'claude', source: 'stored' });
    expect(mockedLoggerWarn).toHaveBeenCalledWith(
      'context-drift',
      expect.objectContaining({
        channelId: 'ch-1',
        stored: 'cc-u1-claude-2-default',
        computed: 'cc-u1-claude-default',
        resolution: 'stored-wins',
      }),
    );
    expect(channel.update).not.toHaveBeenCalled(); // never "repair" a drifted row at runtime (D-07)
    expect(mockedFolderFindByPk).not.toHaveBeenCalled(); // zero extra queries
  });

  it('no drift warning when the two stored columns agree', async () => {
    const channel = makeFullRowChannel({
      id: 'ch-1',
      userId: 'u1',
      folderId: 'f-1',
      contextId: 'claude',
      qdrantCollectionName: 'cc-u1-claude-default',
    });

    await resolveForChannel(channel);

    expect(mockedLoggerWarn).not.toHaveBeenCalledWith('context-drift', expect.anything());
  });

  it('lazy persist on a GENUINE loaded-null: foldered channel persists both columns exactly once', async () => {
    mockedFolderFindByPk.mockResolvedValue(makeFolder({ slug: 'ai-news-daily' }));
    const channel = makeFullRowChannel({ id: 'ch-1', userId: 'u1', folderId: 'f-1', contextId: null });

    const ref = await resolveForChannel(channel);

    expect(ref).toEqual({ userId: 'u1', contextId: 'ai-news-daily', source: 'folder-slug' });
    expect(channel.update).toHaveBeenCalledTimes(1);
    expect(channel.update).toHaveBeenCalledWith({
      contextId: 'ai-news-daily',
      qdrantCollectionName: 'cc-u1-ai-news-daily-default',
    });
  });

  it('lazy persist on a GENUINE loaded-null: folderless channel persists the channel-id variant (F-03)', async () => {
    const channel = makeFullRowChannel({ id: 'ch-1', userId: 'u1', folderId: null, contextId: null });

    const ref = await resolveForChannel(channel);

    expect(ref).toEqual({ userId: 'u1', contextId: 'ch-1', source: 'channel-id' });
    expect(channel.update).toHaveBeenCalledWith({
      contextId: 'ch-1',
      qdrantCollectionName: 'cc-u1-ch-1-default',
    });
  });

  it('empty-string folder slug on a loaded-null row -> channel.id (mirrors the SQL NULLIF in migration 013)', async () => {
    mockedFolderFindByPk.mockResolvedValue(makeFolder({ slug: '' }));
    const channel = makeFullRowChannel({ id: 'ch-1', userId: 'u1', folderId: 'f-1', contextId: null });

    const ref = await resolveForChannel(channel);

    expect(ref).toEqual({ userId: 'u1', contextId: 'ch-1', source: 'channel-id' });
    expect(channel.update).toHaveBeenCalledWith({
      contextId: 'ch-1',
      qdrantCollectionName: 'cc-u1-ch-1-default',
    });
  });

  it('an empty-string stored contextId is NOT a stored hit — it falls through to compute', async () => {
    mockedFolderFindByPk.mockResolvedValue(makeFolder({ slug: 'ai-news-daily' }));
    const channel = makeFullRowChannel({ id: 'ch-1', userId: 'u1', folderId: 'f-1', contextId: '' });

    const ref = await resolveForChannel(channel);

    expect(ref).toEqual({ userId: 'u1', contextId: 'ai-news-daily', source: 'folder-slug' });
  });

  it('persist-back failure is NON-FATAL: the computed ref is still returned', async () => {
    mockedFolderFindByPk.mockResolvedValue(makeFolder({ slug: 'ai-news-daily' }));
    const channel = makeFullRowChannel({ id: 'ch-1', userId: 'u1', folderId: 'f-1', contextId: null });
    channel.update.mockRejectedValue(new Error('db is down'));

    const ref = await resolveForChannel(channel);

    expect(ref).toEqual({ userId: 'u1', contextId: 'ai-news-daily', source: 'folder-slug' });
    expect(mockedLoggerWarn).toHaveBeenCalledWith(
      '[knowledge-context] failed to persist channel identity',
      expect.objectContaining({ channelId: 'ch-1' }),
    );
  });

  it('an unsaved instance (isNewRecord) is never persisted to', async () => {
    const channel = makeFullRowChannel({
      id: 'ch-1',
      userId: 'u1',
      folderId: null,
      contextId: null,
      isNewRecord: true,
    });

    const ref = await resolveForChannel(channel);

    expect(ref).toEqual({ userId: 'u1', contextId: 'ch-1', source: 'channel-id' });
    expect(channel.update).not.toHaveBeenCalled();
  });

  it('a channel-bound widget resolving through a STORED channel carries the stored contextId (source is re-labelled channel-of-widget)', async () => {
    const widget = makeWidget({ id: 'w-1', channelId: 'ch-1', userId: 'widget-owner' });
    mockedChannelFindByPk.mockResolvedValue(
      makeFullRowChannel({
        id: 'ch-1',
        userId: 'channel-owner',
        folderId: 'f-1',
        contextId: 'claude',
        qdrantCollectionName: 'cc-channel-owner-claude-default',
      }),
    );

    const ref = await resolveForWidget(widget);

    expect(ref).toEqual({
      userId: 'channel-owner',
      contextId: 'claude',
      source: 'channel-of-widget',
    });
    expect(mockedFolderFindByPk).not.toHaveBeenCalled();
  });
});

// ===========================================================================
describe('resolveForWidget (D-04 + RULE 1: widget.userId authoritative, no override)', () => {
  it('channel-bound widget, foldered channel -> the CHANNEL userId + folder slug (F-02/F-05 fix)', async () => {
    // widget.userId deliberately DIFFERS from channel.userId — the channel must win.
    const widget = makeWidget({ id: 'w-1', channelId: 'ch-1', userId: 'widget-owner', slug: 'my-widget' });
    mockedChannelFindByPk.mockResolvedValue(makeChannel({ id: 'ch-1', userId: 'channel-owner', folderId: 'f-1' }));
    mockedFolderFindByPk.mockResolvedValue(makeFolder({ slug: 'ai-news-daily' }));

    const ref = await resolveForWidget(widget);

    expect(ref).toEqual({
      userId: 'channel-owner',
      contextId: 'ai-news-daily',
      source: 'channel-of-widget',
    });
    expect(ref.userId).not.toBe('widget-owner');
  });

  it('channel-bound widget, folderless channel -> channel userId + channel.id', async () => {
    const widget = makeWidget({ id: 'w-1', channelId: 'ch-1', userId: 'widget-owner' });
    mockedChannelFindByPk.mockResolvedValue(makeChannel({ id: 'ch-1', userId: 'channel-owner', folderId: null }));

    const ref = await resolveForWidget(widget);

    expect(ref).toEqual({
      userId: 'channel-owner',
      contextId: 'ch-1',
      source: 'channel-of-widget',
    });
  });

  it('channel-bound widget whose channel row is MISSING -> throws naming widget id and channel id', async () => {
    const widget = makeWidget({ id: 'w-1', channelId: 'ch-gone', userId: 'u1' });
    mockedChannelFindByPk.mockResolvedValue(null);

    await expect(resolveForWidget(widget)).rejects.toThrow('Channel not found for widget w-1: ch-gone');
  });

  it('standalone widget with slug -> widget.userId + widget.slug; no model lookups occur', async () => {
    const widget = makeWidget({ id: 'w-1', channelId: null, userId: 'u1', slug: 'my-widget' });

    const ref = await resolveForWidget(widget);

    expect(ref).toEqual({ userId: 'u1', contextId: 'my-widget', source: 'widget-slug' });
    expect(mockedChannelFindByPk).not.toHaveBeenCalled();
    expect(mockedFolderFindByPk).not.toHaveBeenCalled();
  });

  it('standalone widget without slug -> widget.id, source widget-id', async () => {
    const widget = makeWidget({ id: 'w-1', channelId: null, userId: 'u1', slug: null });

    const ref = await resolveForWidget(widget);

    expect(ref).toEqual({ userId: 'u1', contextId: 'w-1', source: 'widget-id' });
  });

  it('unadopted demo widget -> widget.id, and the collection name matches what demoWidgetService persists today', async () => {
    const widget = makeWidget({
      id: 'w-demo',
      channelId: null,
      userId: DEMO_ACCOUNT_ID,
      slug: null,
    });

    const ref = await resolveForWidget(widget);

    expect(ref).toEqual({ userId: DEMO_ACCOUNT_ID, contextId: 'w-demo', source: 'widget-id' });
    expect(collectionName(ref, 'default')).toBe(
      'cc-00000000-0000-0000-0000-000000000001-w-demo-default',
    );
  });

  it('standalone widget with NO userId -> THROWS (RULE 1)', async () => {
    const widget = makeWidget({ id: 'w-1', channelId: null, userId: null, slug: 'my-widget' });

    await expect(resolveForWidget(widget)).rejects.toThrow(
      'Widget w-1 must have a userId for context resolution',
    );
  });

  it('the null-userId throw fires ONLY on the standalone branch — a channel-bound widget with null userId still resolves', async () => {
    const widget = makeWidget({ id: 'w-1', channelId: 'ch-1', userId: null });
    mockedChannelFindByPk.mockResolvedValue(makeChannel({ id: 'ch-1', userId: 'channel-owner', folderId: null }));

    const ref = await resolveForWidget(widget);

    expect(ref).toEqual({ userId: 'channel-owner', contextId: 'ch-1', source: 'channel-of-widget' });
  });
});

// ===========================================================================
describe('collectionNameForWidget (RULE 2 — stored-column precedence)', () => {
  it('SC-5 ADOPTED-DEMO REGRESSION (the D-07 trap): stored cc-{DEMO_ACCOUNT_ID}-... wins over the recomputed name', async () => {
    // adoptDemoContent re-keys widget.userId but deliberately never touches
    // qdrantCollectionName. Recomputing here would query an EMPTY collection and
    // silently lose the user's adopted demo content.
    const widget = makeWidget({
      id: 'w-demo',
      channelId: null,
      slug: null,
      userId: 'adopting-user-uuid',
      qdrantCollectionName: 'cc-00000000-0000-0000-0000-000000000001-w-demo-default',
    });

    const result = await collectionNameForWidget(widget, 'default');

    expect(result).toBe('cc-00000000-0000-0000-0000-000000000001-w-demo-default');
    expect(result).not.toContain('adopting-user-uuid');
    expect(mockedLoggerWarn).toHaveBeenCalledWith(
      'context-drift',
      expect.objectContaining({
        widgetId: 'w-demo',
        stored: 'cc-00000000-0000-0000-0000-000000000001-w-demo-default',
        computed: 'cc-adopting-user-uuid-w-demo-default',
      }),
    );
  });

  it('standalone widget whose stored name AGREES with computed -> returns it, no context-drift warning', async () => {
    const widget = makeWidget({
      id: 'w-1',
      channelId: null,
      userId: 'u1',
      slug: 'my-widget',
      qdrantCollectionName: 'cc-u1-my-widget-default',
    });

    const result = await collectionNameForWidget(widget, 'default');

    expect(result).toBe('cc-u1-my-widget-default');
    expect(mockedLoggerWarn).not.toHaveBeenCalledWith('context-drift', expect.anything());
  });

  it('standalone widget with a null stored name -> returns the computed name (fallback)', async () => {
    const widget = makeWidget({ id: 'w-1', channelId: null, userId: 'u1', slug: 'my-widget' });

    const result = await collectionNameForWidget(widget, 'default');

    expect(result).toBe('cc-u1-my-widget-default');
  });

  it('SC-4: channel-bound widget with a STALE stored name -> the CHANNEL collection wins (stored loses), logs context-drift', async () => {
    const widget = makeWidget({
      id: 'w-1',
      channelId: 'ch-1',
      userId: 'u1',
      slug: 'widget-slug',
      qdrantCollectionName: 'cc-u1-widget-slug-default', // the F-05 bug: no data ever lived here
    });
    mockedChannelFindByPk.mockResolvedValue(makeChannel({ id: 'ch-1', userId: 'u2', folderId: 'f-1' }));
    mockedFolderFindByPk.mockResolvedValue(makeFolder({ slug: 'ai-news-daily' }));

    const result = await collectionNameForWidget(widget, 'default');

    expect(result).toBe('cc-u2-ai-news-daily-default');
    expect(mockedLoggerWarn).toHaveBeenCalledWith(
      'context-drift',
      expect.objectContaining({
        widgetId: 'w-1',
        stored: 'cc-u1-widget-slug-default',
        computed: 'cc-u2-ai-news-daily-default',
        resolution: 'channel-authoritative',
      }),
    );
  });

  it('channel-bound widget with a null stored name -> the channel computed name, no throw', async () => {
    const widget = makeWidget({ id: 'w-1', channelId: 'ch-1', userId: 'u1' });
    mockedChannelFindByPk.mockResolvedValue(makeChannel({ id: 'ch-1', userId: 'u2', folderId: null }));

    const result = await collectionNameForWidget(widget, 'default');

    expect(result).toBe('cc-u2-ch-1-default');
  });

  it('memory sibling is derived from the STORED prefix so the (default, memory) pair stays coherent', async () => {
    const widget = makeWidget({
      id: 'w-1',
      channelId: null,
      userId: 'u1',
      slug: 'my-widget',
      qdrantCollectionName: 'cc-u1-my-widget-default',
    });

    const result = await collectionNameForWidget(widget, 'memory');

    expect(result).toBe('cc-u1-my-widget-memory');
  });

  it('adopted-demo memory sibling is derived from the stored DEMO prefix, not the adopting user', async () => {
    const widget = makeWidget({
      id: 'w-demo',
      channelId: null,
      slug: null,
      userId: 'adopting-user-uuid',
      qdrantCollectionName: 'cc-00000000-0000-0000-0000-000000000001-w-demo-default',
    });

    const result = await collectionNameForWidget(widget, 'memory');

    expect(result).toBe('cc-00000000-0000-0000-0000-000000000001-w-demo-memory');
    expect(result).not.toContain('adopting-user-uuid');
  });

  it('KC-11 shield still holds after the KC-2 channel changes: an adopted demo widget reads from the STORED demo collection (default AND memory)', async () => {
    // This is the test that catches a future "simplification" of the precedence rules — e.g.
    // overriding widgets.qdrant_collection_name with collectionNameForWidget's answer in
    // transcriptMemoryService.updateWidgetQdrantStatus, or making resolveForWidget stored-first.
    const widget = makeWidget({
      id: 'w-demo',
      channelId: null,
      slug: null,
      userId: 'adopting-user-uuid',
      qdrantCollectionName: `cc-${DEMO_ACCOUNT_ID}-w-demo-default`,
    });

    await expect(collectionNameForWidget(widget, 'default')).resolves.toBe(
      `cc-${DEMO_ACCOUNT_ID}-w-demo-default`,
    );
    await expect(collectionNameForWidget(widget, 'memory')).resolves.toBe(
      `cc-${DEMO_ACCOUNT_ID}-w-demo-memory`,
    );
    // ...while resolveForWidget (the INGEST path) still recomputes against the adopting user.
    // That divergence is real, deliberate, and carried forward to KC-3 — asserted here so it
    // cannot be "fixed" silently in either direction.
    const ingestRef = await resolveForWidget(widget);
    expect(collectionName(ingestRef, 'default')).toBe('cc-adopting-user-uuid-w-demo-default');
  });

  it('standalone widget with NO userId and no stored name -> throws (delegates to resolveForWidget)', async () => {
    const widget = makeWidget({ id: 'w-1', channelId: null, userId: null });

    await expect(collectionNameForWidget(widget, 'default')).rejects.toThrow(
      'Widget w-1 must have a userId for context resolution',
    );
  });

  it('standalone widget with NO userId but WITH a stored name -> STILL throws (resolveForWidget runs first; deliberate)', async () => {
    const widget = makeWidget({
      id: 'w-1',
      channelId: null,
      userId: null,
      qdrantCollectionName: 'cc-someone-w-1-default',
    });

    await expect(collectionNameForWidget(widget, 'default')).rejects.toThrow(
      'Widget w-1 must have a userId for context resolution',
    );
  });
});

// ===========================================================================
describe('refForFolder / refForDocumentDefault', () => {
  it('refForFolder is sync and returns a folder-slug ref', () => {
    expect(refForFolder('u1', 'my-folder')).toEqual({
      userId: 'u1',
      contextId: 'my-folder',
      source: 'folder-slug',
    });
  });

  it('refForDocumentDefault is sync and returns the literal default contextId', () => {
    expect(refForDocumentDefault('u1')).toEqual({
      userId: 'u1',
      contextId: 'default',
      source: 'document-default',
    });
  });
});

// ===========================================================================
describe('collectionName / collectionNamePrefix', () => {
  const ref: KnowledgeContextRef = { userId: 'u1', contextId: 'ctx', source: 'folder-slug' };

  it('builds the default collection name', () => {
    expect(collectionName(ref, 'default')).toBe('cc-u1-ctx-default');
  });

  it('builds the memory collection name', () => {
    expect(collectionName(ref, 'memory')).toBe('cc-u1-ctx-memory');
  });

  it('builds the prefix with no trailing type', () => {
    expect(collectionNamePrefix(ref)).toBe('cc-u1-ctx');
  });
});

// ===========================================================================
describe('INV-KC byte-parity with chat-copilot QdrantCollectionName.ToString()', () => {
  const cases: Array<{ label: string; userId: string; contextId: string }> = [
    {
      label: 'UUID userId + folder slug',
      userId: '42e73aa9-1f2b-4c3d-9e8f-0a1b2c3d4e5f',
      contextId: 'ai-news-strategy-daily',
    },
    {
      label: 'UUID userId + widget slug with base36 suffix',
      userId: '42e73aa9-1f2b-4c3d-9e8f-0a1b2c3d4e5f',
      contextId: 'my-widget-lz4k9x',
    },
    {
      label: 'UUID userId + raw channel-UUID contextId (legacy F-03 branch)',
      userId: '88707cd5-1f2b-4c3d-9e8f-0a1b2c3d4e5f',
      contextId: 'cc29b8c3-cf24-499e-b85d-4bef4934b5ed',
    },
    {
      label: 'UUID userId + the literal document-default contextId',
      userId: 'c05c61eb-65e4-4223-915a-fe72b0c9ece1',
      contextId: 'default',
    },
    {
      label: 'demo account userId + widget id',
      userId: DEMO_ACCOUNT_ID,
      contextId: 'w-demo',
    },
  ];

  const types: CollectionType[] = ['default', 'memory'];

  cases.forEach(({ label, userId, contextId }) => {
    types.forEach((type) => {
      it(`is byte-identical to the oracle: ${label} [${type}]`, () => {
        const ref: KnowledgeContextRef = { userId, contextId, source: 'folder-slug' };
        expect(collectionName(ref, type)).toBe(qdrantOracle(userId, contextId, type));
      });
    });
  });

  it('D-07 no-rename proof: normalizeId is the identity for every id shape that exists today', () => {
    cases.forEach(({ userId, contextId }) => {
      expect(normalizeId(userId)).toBe(userId);
      expect(normalizeId(contextId)).toBe(contextId);
    });
    expect(normalizeId('default')).toBe('default');
    expect(normalizeId('memory')).toBe('memory');
  });

  it('divergence case: non-alphanumeric characters each become a single dash, matching the oracle', () => {
    expect(normalizeId('a_b.c')).toBe('a-b-c');

    const ref: KnowledgeContextRef = { userId: 'u1', contextId: 'a_b.c', source: 'widget-slug' };
    expect(collectionName(ref, 'default')).toBe(qdrantOracle('u1', 'a_b.c', 'default'));
    expect(collectionName(ref, 'default')).toBe('cc-u1-a-b-c-default');
  });

  it('normalizeId maps EVERY non-alphanumeric char to a dash (per-char, no collapsing)', () => {
    expect(normalizeId('a  b')).toBe('a--b');
    expect(normalizeId('Ab9')).toBe('Ab9');
    expect(normalizeId('')).toBe('');
  });
});

// ===========================================================================
// KC-17 — FK-FIRST RESOLUTION
// ===========================================================================
describe('KC-17 resolveForChannel: the FK is the fast path', () => {
  it('★ SC-2 FK FAST PATH: a loaded, set FK resolves from the registry row and issues ZERO folder queries', async () => {
    mockedKcFindByPk.mockResolvedValue(
      kcRow({ id: 'kc-1', userId: 'u1', contextId: 'claude', origin: 'channel' }),
    );
    const channel = makeFkChannel({
      id: 'ch-1',
      userId: 'u1',
      folderId: 'f-1',
      contextId: 'claude',
      qdrantCollectionName: 'cc-u1-claude-default',
      knowledgeContextId: 'kc-1',
    });

    const ref = await resolveForChannel(channel);

    expect(ref).toEqual({ userId: 'u1', contextId: 'claude', source: 'fk', origin: 'channel' });
    expect(mockedKcFindByPk).toHaveBeenCalledWith('kc-1');
    expect(mockedFolderFindByPk).not.toHaveBeenCalled(); // SC-2
    expect(channel.update).not.toHaveBeenCalled();
  });

  it('W-1 DANGLING FK (row deleted under a live channel): warns and falls through to stored — never TypeErrors on the hot chat path', async () => {
    mockedKcFindByPk.mockResolvedValue(null); // FK set, row gone
    const channel = makeFkChannel({
      id: 'ch-1',
      userId: 'u1',
      folderId: 'f-1',
      contextId: 'claude',
      qdrantCollectionName: 'cc-u1-claude-default',
      knowledgeContextId: 'kc-gone',
    });

    const ref = await resolveForChannel(channel);

    expect(ref).toEqual({ userId: 'u1', contextId: 'claude', source: 'stored' });
    expect(mockedLoggerWarn).toHaveBeenCalledWith(
      '[knowledge-context] channel FK points at a missing knowledge_contexts row; falling back',
      expect.objectContaining({ channelId: 'ch-1', knowledgeContextId: 'kc-gone' }),
    );
  });

  it('FK loaded-NULL but a stored contextId exists -> returns stored and persists ONLY the FK forward', async () => {
    mockedKcFindOne.mockResolvedValue(kcRow({ id: 'kc-9', userId: 'u1', contextId: 'claude' }));
    const channel = makeFkChannel({
      id: 'ch-1',
      userId: 'u1',
      folderId: 'f-1',
      contextId: 'claude',
      qdrantCollectionName: 'cc-u1-claude-default',
      knowledgeContextId: null,
    });

    const ref = await resolveForChannel(channel);

    expect(ref).toEqual({ userId: 'u1', contextId: 'claude', source: 'stored' });
    expect(mockedKcBulkCreate).toHaveBeenCalledWith(
      [expect.objectContaining({ userId: 'u1', contextId: 'claude', origin: 'channel' })],
      expect.objectContaining({ ignoreDuplicates: true }),
    );
    // ONLY the FK — the stored identity columns are not rewritten.
    expect(channel.update).toHaveBeenCalledWith({ knowledgeContextId: 'kc-9' });
    expect(mockedFolderFindByPk).not.toHaveBeenCalled();
  });

  it('both identity columns loaded-NULL -> computes, and persists contextId + collection name + FK', async () => {
    mockedFolderFindByPk.mockResolvedValue(makeFolder({ slug: 'ai-news-daily' }));
    mockedKcFindOne.mockResolvedValue(kcRow({ id: 'kc-new', userId: 'u1', contextId: 'ai-news-daily' }));
    const channel = makeFkChannel({
      id: 'ch-1',
      userId: 'u1',
      folderId: 'f-1',
      contextId: null,
      knowledgeContextId: null,
    });

    const ref = await resolveForChannel(channel);

    expect(ref).toEqual({ userId: 'u1', contextId: 'ai-news-daily', source: 'folder-slug' });
    expect(channel.update).toHaveBeenCalledWith({
      contextId: 'ai-news-daily',
      qdrantCollectionName: 'cc-u1-ai-news-daily-default',
      knowledgeContextId: 'kc-new',
    });
  });

  it('DRIFT: the FK row disagrees with the stored contextId -> STORED WINS, logs context-drift, writes nothing (D-05/D-07)', async () => {
    // The vectors are physically in the collection the STORED name points at. Repairing a
    // drifted row at runtime is a human's decision; Plan 03 reports this as CHANNEL_DRIFT.
    mockedKcFindByPk.mockResolvedValue(kcRow({ id: 'kc-1', userId: 'u1', contextId: 'b' }));
    const channel = makeFkChannel({
      id: 'ch-1',
      userId: 'u1',
      folderId: 'f-1',
      contextId: 'a',
      qdrantCollectionName: 'cc-u1-a-default',
      knowledgeContextId: 'kc-1',
    });

    const ref = await resolveForChannel(channel);

    expect(ref).toEqual({ userId: 'u1', contextId: 'a', source: 'stored' });
    expect(mockedLoggerWarn).toHaveBeenCalledWith(
      'context-drift',
      expect.objectContaining({ channelId: 'ch-1', fk: 'b', stored: 'a', resolution: 'stored-wins' }),
    );
    expect(channel.update).not.toHaveBeenCalled();
    expect(mockedKcBulkCreate).not.toHaveBeenCalled();
  });
});

// ===========================================================================
describe('🔴 KC-17 persistContextForward: the gate is PER-COLUMN, not per-instance', () => {
  it('🔴 GATE B — THE NEW CLOBBER CLASS: FK loaded, contextId NOT loaded -> computes, returns, and writes NOTHING AT ALL', async () => {
    // This instance would pass any INSTANCE-level gate ("is knowledgeContextId loaded? yes").
    // But `contextId` was never SELECTed, so we do not know what is stored — and the computed
    // answer here is derived from `folders`, which may have been renamed. Writing ANY of it
    // (including the FK, which would then point at a row derived behind the stored column's
    // back) is the KC-2 folder-rename clobber wearing a new hat.
    mockedFolderFindByPk.mockResolvedValue(makeFolder({ slug: 'claude-2' }));
    const channel = makeFkOnlyProjectedChannel({
      id: 'ch-1',
      userId: 'u1',
      folderId: 'f-1',
      knowledgeContextId: null,
    });

    expect(Object.prototype.hasOwnProperty.call(channel.dataValues, 'knowledgeContextId')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(channel.dataValues, 'contextId')).toBe(false);

    const ref = await resolveForChannel(channel);

    expect(ref).toEqual({ userId: 'u1', contextId: 'claude-2', source: 'folder-slug' });
    expect(channel.update).not.toHaveBeenCalled();        // not contextId, not the collection name...
    expect(mockedKcBulkCreate).not.toHaveBeenCalled();    // ...and not even a registry row.
  });

  it('🔴 GATE B (W-2): FK + contextId loaded but folderId NOT loaded -> writes nothing (the compute consulted a column it never read)', async () => {
    // Without folderId in derivedFrom this row would read `folderId === undefined`, fall to
    // contextId = channel.id, and persist that PLUS an FK pointing at the wrong registry row.
    const channel = withUpdate({
      id: 'ch-1',
      userId: 'u1',
      contextId: null,
      qdrantCollectionName: null,
      knowledgeContextId: null,
    }) as MockChannel;

    const ref = await resolveForChannel(channel);

    expect(ref).toEqual({ userId: 'u1', contextId: 'ch-1', source: 'channel-id' });
    expect(channel.update).not.toHaveBeenCalled();
    expect(mockedKcBulkCreate).not.toHaveBeenCalled();
  });

  it('✅ THE KC-2 HEAL SURVIVES: contextId loaded-NULL but FK NOT loaded -> writes contextId + collection name, and NOT the FK', async () => {
    mockedFolderFindByPk.mockResolvedValue(makeFolder({ slug: 'ai-news-daily' }));
    // makeFullRowChannel is the pre-KC-3 projection: no knowledge_context_id column at all.
    const channel = makeFullRowChannel({ id: 'ch-1', userId: 'u1', folderId: 'f-1', contextId: null });

    await resolveForChannel(channel);

    expect(channel.update).toHaveBeenCalledWith({
      contextId: 'ai-news-daily',
      qdrantCollectionName: 'cc-u1-ai-news-daily-default',
    });
    const written = channel.update.mock.calls[0][0];
    expect(Object.prototype.hasOwnProperty.call(written, 'knowledgeContextId')).toBe(false);
    // Gate A dropped the FK key, so no registry row is minted from a read that cannot store it.
    expect(mockedKcBulkCreate).not.toHaveBeenCalled();
  });

  it('neither identity column loaded -> no update, no registry write', async () => {
    mockedFolderFindByPk.mockResolvedValue(makeFolder({ slug: 'claude' }));
    const channel = makeProjectedChannel({ id: 'ch-1', userId: 'u1', folderId: 'f-1' });

    await resolveForChannel(channel);

    expect(channel.update).not.toHaveBeenCalled();
    expect(mockedKcBulkCreate).not.toHaveBeenCalled();
  });

  it('a widget whose dataValues LACKS slug -> Gate B blocks the FK write (it would point at the WRONG row)', async () => {
    // A widget projected without `slug` computes contextId = widget.id. If that were persisted,
    // a slugged widget would be FK'd to a namespace it does not own.
    const widget = makeLoadedWidget({
      id: 'w-1',
      userId: 'u1',
      channelId: null,
      knowledgeContextId: null,
      qdrantCollectionName: null,
    });

    const ref = await resolveForWidget(widget);

    expect(ref).toEqual({ userId: 'u1', contextId: 'w-1', source: 'widget-id' });
    expect(widget.update).not.toHaveBeenCalled();
    expect(mockedKcBulkCreate).not.toHaveBeenCalled();
  });
});

// ===========================================================================
describe('KC-18 resolveForWidget: the FK replaces channelId as the RESOLUTION input', () => {
  it('★ a loaded, set FK resolves from the registry row and NEVER reads widget.channelId', async () => {
    mockedKcFindByPk.mockResolvedValue(
      kcRow({ id: 'kc-1', userId: 'u-owner', contextId: 'ai-news-daily', origin: 'channel' }),
    );

    // A channelId getter that THROWS: any read of it inside resolveForWidget fails the test.
    // (collectionNameForWidget reads channelId BY DESIGN — see the name-authority suite. This
    // assertion is deliberately scoped to resolveForWidget only.)
    const dataValues: Record<string, unknown> = {
      id: 'w-1',
      userId: 'u1',
      slug: 'my-widget',
      knowledgeContextId: 'kc-1',
      channelId: 'ch-1',
    };
    const widget = {
      ...dataValues,
      dataValues,
      isNewRecord: false,
      update: jest.fn(),
      get channelId(): string {
        throw new Error('resolveForWidget must not read widget.channelId on the FK path (KC-18)');
      },
    } as unknown as Widget;

    const ref = await resolveForWidget(widget);

    expect(ref).toEqual({
      userId: 'u-owner',
      contextId: 'ai-news-daily',
      source: 'fk',
      origin: 'channel',
    });
    expect(mockedChannelFindByPk).not.toHaveBeenCalled();
    expect(mockedFolderFindByPk).not.toHaveBeenCalled();
  });

  it('W-1 dangling widget FK -> warns and falls through to the legacy heal path', async () => {
    mockedKcFindByPk.mockResolvedValue(null);
    const widget = makeFullRowWidget({ id: 'w-1', userId: 'u1', slug: 'my-widget', knowledgeContextId: 'kc-gone' });

    const ref = await resolveForWidget(widget);

    expect(ref).toEqual({ userId: 'u1', contextId: 'my-widget', source: 'widget-slug' });
    expect(mockedLoggerWarn).toHaveBeenCalledWith(
      '[knowledge-context] widget FK points at a missing knowledge_contexts row; falling back',
      expect.objectContaining({ widgetId: 'w-1', knowledgeContextId: 'kc-gone' }),
    );
  });

  it('LEGACY HEAL: FK-less channel-bound widget delegates to its channel AND persists the CHANNEL row forward (never one of its own)', async () => {
    mockedChannelFindByPk.mockResolvedValue(
      makeFkChannel({
        id: 'ch-1',
        userId: 'channel-owner',
        folderId: 'f-1',
        contextId: 'claude',
        qdrantCollectionName: 'cc-channel-owner-claude-default',
        knowledgeContextId: 'kc-1',
        name: 'The Channel',
      }),
    );
    mockedKcFindByPk.mockResolvedValue(
      kcRow({ id: 'kc-1', userId: 'channel-owner', contextId: 'claude', origin: 'channel' }),
    );
    mockedKcFindOne.mockResolvedValue(
      kcRow({ id: 'kc-1', userId: 'channel-owner', contextId: 'claude', origin: 'channel' }),
    );
    const widget = makeFullRowWidget({
      id: 'w-1',
      userId: 'widget-owner',
      channelId: 'ch-1',
      knowledgeContextId: null,
    });

    const ref = await resolveForWidget(widget);

    expect(ref).toMatchObject({
      userId: 'channel-owner',
      contextId: 'claude',
      source: 'channel-of-widget',
    });
    // KC-15: it points at the CHANNEL's namespace, with the CHANNEL's userId.
    expect(mockedKcBulkCreate).toHaveBeenCalledWith(
      [expect.objectContaining({ userId: 'channel-owner', contextId: 'claude', origin: 'channel' })],
      expect.objectContaining({ ignoreDuplicates: true }),
    );
    expect(widget.update).toHaveBeenCalledWith({ knowledgeContextId: 'kc-1' });
  });

  it('LEGACY HEAL: FK-less standalone widget persists an origin=widget row forward', async () => {
    mockedKcFindOne.mockResolvedValue(kcRow({ id: 'kc-w', userId: 'u1', contextId: 'my-widget', origin: 'widget' }));
    const widget = makeFullRowWidget({ id: 'w-1', userId: 'u1', slug: 'my-widget', knowledgeContextId: null });

    await resolveForWidget(widget);

    expect(mockedKcBulkCreate).toHaveBeenCalledWith(
      [expect.objectContaining({ userId: 'u1', contextId: 'my-widget', origin: 'widget' })],
      expect.objectContaining({ ignoreDuplicates: true }),
    );
    expect(widget.update).toHaveBeenCalledWith({ knowledgeContextId: 'kc-w' });
  });

  it('LEGACY HEAL: an FK-less DEMO widget registers with origin=demo', async () => {
    mockedKcFindOne.mockResolvedValue(
      kcRow({ id: 'kc-d', userId: DEMO_ACCOUNT_ID, contextId: 'w-demo', origin: 'demo' }),
    );
    const widget = makeFullRowWidget({
      id: 'w-demo',
      userId: DEMO_ACCOUNT_ID,
      isDemo: true,
      knowledgeContextId: null,
    });

    await resolveForWidget(widget);

    expect(mockedKcBulkCreate).toHaveBeenCalledWith(
      [expect.objectContaining({ userId: DEMO_ACCOUNT_ID, contextId: 'w-demo', origin: 'demo' })],
      expect.objectContaining({ ignoreDuplicates: true }),
    );
  });
});

// ===========================================================================
// 🔴 THE SHIELD. The two tests below are the reason this phase can be shipped.
// ===========================================================================
describe('🔴 collectionNameForWidget: name authority is keyed on the WIDGET, never on ref.origin', () => {
  it('🔴 SHIELD 1 — ADOPTED DEMO WIDGET through the FK: the STORED demo collection name wins (default AND memory)', async () => {
    // Post-KC-17 the FK says (adopting user, widget.id). The vectors are still physically in
    // cc-{DEMO_ACCOUNT_ID}-{id}-default, and the stored column is the ONLY record of that.
    // Recomputing would query an empty collection and silently lose the user's content (D-07).
    mockedKcFindByPk.mockResolvedValue(
      kcRow({ id: 'kc-1', userId: 'adopting-user-uuid', contextId: 'w-demo', origin: 'widget' }),
    );
    const widget = makeFullRowWidget({
      id: 'w-demo',
      userId: 'adopting-user-uuid',
      channelId: null,
      slug: null,
      knowledgeContextId: 'kc-1',
      qdrantCollectionName: `cc-${DEMO_ACCOUNT_ID}-w-demo-default`,
    });

    await expect(collectionNameForWidget(widget, 'default')).resolves.toBe(
      `cc-${DEMO_ACCOUNT_ID}-w-demo-default`,
    );
    await expect(collectionNameForWidget(widget, 'memory')).resolves.toBe(
      `cc-${DEMO_ACCOUNT_ID}-w-demo-memory`,
    );
  });

  it('🔴🔴 SHIELD 2 — THE W4 SLUG-COLLISION CLASS: a STANDALONE widget sitting on an origin=CHANNEL row still gets its STORED name', async () => {
    // Migration 014 seeds exactly this: a standalone widget whose slug equals one of the same
    // user's channel context_ids attaches to that channel's row. The row's origin is 'channel',
    // but the WIDGET is standalone. If the name-authority partition were keyed on `ref.origin`,
    // this widget would take the channel branch, DISCARD its stored name, and its vectors would
    // be orphaned. If this test fails, the partition was keyed on origin. Do not "fix" it by
    // changing the expectation.
    mockedKcFindByPk.mockResolvedValue(
      kcRow({ id: 'kc-shared', userId: 'u1', contextId: 'claude', origin: 'channel' }),
    );
    const widget = makeFullRowWidget({
      id: 'w-1',
      userId: 'u1',
      channelId: null, // ← STANDALONE. This, not `origin`, is the partition key.
      slug: 'claude',
      knowledgeContextId: 'kc-shared',
      qdrantCollectionName: 'cc-u1-something-else-default',
    });

    const result = await collectionNameForWidget(widget, 'default');

    expect(result).toBe('cc-u1-something-else-default');
    expect(result).not.toBe('cc-u1-claude-default'); // what an origin-keyed partition would return
  });

  it('CHANNEL-BOUND through the FK: the CHANNEL name wins over a stale stored widget-slug name (F-02/F-05 stays fixed)', async () => {
    mockedKcFindByPk.mockResolvedValue(
      kcRow({ id: 'kc-1', userId: 'u2', contextId: 'ai-news-daily', origin: 'channel' }),
    );
    const widget = makeFullRowWidget({
      id: 'w-1',
      userId: 'u1',
      channelId: 'ch-1', // ← CHANNEL-BOUND
      slug: 'widget-slug',
      knowledgeContextId: 'kc-1',
      qdrantCollectionName: 'cc-u1-widget-slug-default', // the F-05 bug: no data ever lived here
    });

    const result = await collectionNameForWidget(widget, 'default');

    expect(result).toBe('cc-u2-ai-news-daily-default');
    expect(mockedLoggerWarn).toHaveBeenCalledWith(
      'context-drift',
      expect.objectContaining({ widgetId: 'w-1', resolution: 'channel-authoritative' }),
    );
  });

  it('PRESENCE CAVEAT: FK present but channelId NOT loaded -> assumes standalone (stored-wins) and warns about the missing projection', async () => {
    mockedKcFindByPk.mockResolvedValue(
      kcRow({ id: 'kc-1', userId: 'u1', contextId: 'ctx', origin: 'channel' }),
    );
    const widget = makeLoadedWidget({
      id: 'w-1',
      userId: 'u1',
      slug: 'my-widget',
      knowledgeContextId: 'kc-1',
      qdrantCollectionName: 'cc-u1-stored-default',
      // channelId deliberately ABSENT from dataValues
    });

    const result = await collectionNameForWidget(widget, 'default');

    // Conservative: identical to the pre-phase answer for an unloaded channelId.
    expect(result).toBe('cc-u1-stored-default');
    expect(mockedLoggerWarn).toHaveBeenCalledWith(
      '[knowledge-context] collectionNameForWidget: channelId not loaded; assuming standalone',
      expect.objectContaining({ widgetId: 'w-1' }),
    );
  });
});

// ===========================================================================
describe('ensureKnowledgeContext (T-24-11: ON CONFLICT DO NOTHING, never findOrCreate)', () => {
  it('bulkCreates with ignoreDuplicates then LOOKS UP the row — a unique violation must never abort the caller transaction', async () => {
    mockedKcFindOne.mockResolvedValue(kcRow({ id: 'kc-1', userId: 'u1', contextId: 'claude' }));

    const row = await ensureKnowledgeContext({
      userId: 'u1',
      contextId: 'claude',
      origin: 'channel',
      displayName: 'Claude',
    });

    expect(mockedKcBulkCreate).toHaveBeenCalledWith(
      [{ userId: 'u1', contextId: 'claude', origin: 'channel', displayName: 'Claude' }],
      expect.objectContaining({ ignoreDuplicates: true }),
    );
    expect(row.id).toBe('kc-1');
  });

  it('passes the transaction through to BOTH statements (creation paths need this)', async () => {
    const t = { id: 'tx' } as never;
    mockedKcFindOne.mockResolvedValue(kcRow({ id: 'kc-1', userId: 'u1', contextId: 'claude' }));

    await ensureKnowledgeContext({ userId: 'u1', contextId: 'claude', origin: 'channel' }, t);

    expect(mockedKcBulkCreate).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ transaction: t }),
    );
    expect(mockedKcFindOne).toHaveBeenCalledWith(expect.objectContaining({ transaction: t }));
  });

  it('an EXISTING row of a different origin wins and is SHARED (one namespace, one row) — never a second insert', async () => {
    // The W4 collision: a standalone widget whose slug equals a channel context_id of the same
    // user. ON CONFLICT DO NOTHING absorbs the insert; the lookup returns the CHANNEL's row.
    mockedKcFindOne.mockResolvedValue(
      kcRow({ id: 'kc-shared', userId: 'u1', contextId: 'claude', origin: 'channel' }),
    );

    const row = await ensureKnowledgeContext({ userId: 'u1', contextId: 'claude', origin: 'widget' });

    expect(row.id).toBe('kc-shared');
    expect(row.origin).toBe('channel'); // the existing row, not the requested origin
    expect(mockedKcBulkCreate).toHaveBeenCalledTimes(1);
  });

  it('throws if the follow-up lookup finds nothing (the row vanished — a real error, not a fallback)', async () => {
    mockedKcFindOne.mockResolvedValue(null);

    await expect(
      ensureKnowledgeContext({ userId: 'u1', contextId: 'claude', origin: 'channel' }),
    ).rejects.toThrow(/knowledge context/i);
  });
});

// ===========================================================================
describe('computeChannelRefForCreation (exported for the transactional creation paths)', () => {
  it('resolves the folder slug inside the caller transaction', async () => {
    const t = { id: 'tx' } as never;
    mockedFolderFindByPk.mockResolvedValue(makeFolder({ slug: 'ai-news-daily' }));
    const channel = makeChannel({ id: 'ch-1', userId: 'u1', folderId: 'f-1' });

    const ref = await computeChannelRefForCreation(channel, t);

    expect(ref).toEqual({ userId: 'u1', contextId: 'ai-news-daily', source: 'folder-slug' });
    expect(mockedFolderFindByPk).toHaveBeenCalledWith('f-1', { transaction: t });
  });

  it('folderless channel -> channel.id, with no folder query at all (D-04 / F-03)', async () => {
    const channel = makeChannel({ id: 'ch-1', userId: 'u1', folderId: null });

    const ref = await computeChannelRefForCreation(channel);

    expect(ref).toEqual({ userId: 'u1', contextId: 'ch-1', source: 'channel-id' });
    expect(mockedFolderFindByPk).not.toHaveBeenCalled();
  });
});
