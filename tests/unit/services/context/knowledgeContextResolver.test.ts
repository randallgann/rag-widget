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

import Channel from '../../../../src/db/models/Channel';
import Folder from '../../../../src/db/models/Folder';
import Widget from '../../../../src/db/models/Widget';
import { logger } from '../../../../src/config/logger';
import {
  CollectionType,
  KnowledgeContextRef,
  normalizeId,
  resolveForChannel,
  resolveForWidget,
  collectionNameForWidget,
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
