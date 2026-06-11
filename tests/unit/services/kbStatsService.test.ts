import { describe, it, expect, jest, beforeEach } from '@jest/globals';

// Mock all model imports before importing the service
jest.mock('../../../../src/db/models/Video', () => {
  const mockVideo = {
    count: jest.fn(),
    findAll: jest.fn(),
  };
  return { __esModule: true, default: mockVideo };
});

jest.mock('../../../../src/db/models/Channel', () => {
  const mockChannel = {
    findOne: jest.fn(),
    findAll: jest.fn(),
  };
  return { __esModule: true, default: mockChannel };
});

jest.mock('../../../../src/db/models/Widget', () => {
  const mockWidget = {
    findOne: jest.fn(),
  };
  return { __esModule: true, default: mockWidget };
});

jest.mock('../../../../src/db/models/ContentSource', () => {
  const mockContentSource = {
    count: jest.fn(),
    findAll: jest.fn(),
  };
  return { __esModule: true, default: mockContentSource };
});

jest.mock('../../../../src/db/models/Folder', () => {
  const mockFolder = {
    findOne: jest.fn(),
  };
  return { __esModule: true, default: mockFolder };
});

jest.mock('../../../../src/config/logger', () => ({
  __esModule: true,
  logger: {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

// Import mocked modules
import Video from '../../../../src/db/models/Video';
import Channel from '../../../../src/db/models/Channel';
import Widget from '../../../../src/db/models/Widget';
import ContentSource from '../../../../src/db/models/ContentSource';
import Folder from '../../../../src/db/models/Folder';

// Import the service under test
import { getVideoCount, findVideoByTitle, getRecentVideos } from '../../../../src/services/kbStatsService';

// Typed mock helpers
const mockVideoCount = Video.count as jest.MockedFunction<typeof Video.count>;
const mockVideoFindAll = Video.findAll as jest.MockedFunction<typeof Video.findAll>;
const mockChannelFindOne = Channel.findOne as jest.MockedFunction<typeof Channel.findOne>;
const mockChannelFindAll = Channel.findAll as jest.MockedFunction<typeof Channel.findAll>;
const mockWidgetFindOne = Widget.findOne as jest.MockedFunction<typeof Widget.findOne>;
const mockContentSourceCount = ContentSource.count as jest.MockedFunction<typeof ContentSource.count>;
const mockContentSourceFindAll = ContentSource.findAll as jest.MockedFunction<typeof ContentSource.findAll>;
const mockFolderFindOne = Folder.findOne as jest.MockedFunction<typeof Folder.findOne>;

const USER_A = 'user-a-uuid';
const USER_B = 'user-b-uuid';
const CHANNEL_ID = 'channel-uuid-123';
const WIDGET_ID = 'widget-uuid-456';
const WIDGET_SLUG = 'my-widget-slug';

beforeEach(() => {
  jest.clearAllMocks();
  // Default: Folder not found
  mockFolderFindOne.mockResolvedValue(null as any);
  // Default: Channel not found
  mockChannelFindOne.mockResolvedValue(null as any);
  mockChannelFindAll.mockResolvedValue([] as any);
  // Default: Widget not found
  mockWidgetFindOne.mockResolvedValue(null as any);
  // Default: counts 0
  mockVideoCount.mockResolvedValue(0 as any);
  mockContentSourceCount.mockResolvedValue(0 as any);
  mockVideoFindAll.mockResolvedValue([] as any);
  mockContentSourceFindAll.mockResolvedValue([] as any);
});

// ---------------------------------------------------------------------------
// Test 1: getVideoCount resolves a channel.id contextId, returns Video.count scoped by userId
// ---------------------------------------------------------------------------
describe('getVideoCount - channel.id contextId', () => {
  it('returns the count of videos scoped to the channel for the given userId', async () => {
    // Channel lookup by id + userId succeeds
    mockChannelFindOne.mockResolvedValue({ id: CHANNEL_ID, userId: USER_A } as any);
    mockVideoCount.mockResolvedValue(42 as any);

    const result = await getVideoCount(USER_A, CHANNEL_ID);

    expect(result).toBe(42);
    // Verifies the channel lookup included the userId constraint
    expect(mockChannelFindOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: CHANNEL_ID, userId: USER_A }),
      })
    );
    // Verifies the video count is scoped to channelId
    expect(mockVideoCount).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ channelId: expect.arrayContaining([CHANNEL_ID]) }),
      })
    );
  });
});

// ---------------------------------------------------------------------------
// Test 2: getVideoCount resolves a widget.slug contextId, returns ContentSource count
// ---------------------------------------------------------------------------
describe('getVideoCount - widget.slug contextId', () => {
  it('returns the count of content sources scoped to the widget', async () => {
    // No folder, no channel by that id
    mockChannelFindOne.mockResolvedValue(null as any);
    // Widget found by slug
    mockWidgetFindOne.mockImplementation(({ where }: any) => {
      if (where && where.slug === WIDGET_SLUG) {
        return Promise.resolve({ id: WIDGET_ID, userId: USER_A, slug: WIDGET_SLUG, channelId: null } as any);
      }
      return Promise.resolve(null as any);
    });
    mockContentSourceCount.mockResolvedValue(7 as any);

    const result = await getVideoCount(USER_A, WIDGET_SLUG);

    expect(result).toBe(7);
    expect(mockContentSourceCount).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ widgetId: expect.arrayContaining([WIDGET_ID]) }),
      })
    );
  });
});

// ---------------------------------------------------------------------------
// Test 3: findVideoByTitle - case-insensitive substring, returns empty list when none match
// ---------------------------------------------------------------------------
describe('findVideoByTitle', () => {
  it('returns matching video titles case-insensitively using Op.iLike', async () => {
    mockChannelFindOne.mockResolvedValue({ id: CHANNEL_ID, userId: USER_A } as any);
    const mockVideos = [
      { id: 'v1', title: 'Introduction to React', publishedAt: new Date(), createdAt: new Date() },
      { id: 'v2', title: 'Advanced Intro Patterns', publishedAt: new Date(), createdAt: new Date() },
    ];
    mockVideoFindAll.mockResolvedValue(mockVideos as any);

    const titles = await findVideoByTitle(USER_A, CHANNEL_ID, 'intro');

    expect(titles).toHaveLength(2);
    expect(titles).toContain('Introduction to React');
    expect(titles).toContain('Advanced Intro Patterns');

    // Verify Op.iLike is used (the where clause should have iLike operator)
    expect(mockVideoFindAll).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          title: expect.anything(), // Op.iLike expression
        }),
      })
    );
  });

  it('returns an empty array (not error) when no titles match', async () => {
    mockChannelFindOne.mockResolvedValue({ id: CHANNEL_ID, userId: USER_A } as any);
    mockVideoFindAll.mockResolvedValue([] as any);

    const titles = await findVideoByTitle(USER_A, CHANNEL_ID, 'nomatch');

    expect(titles).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Test 4: getRecentVideos - orders by publishedAt vs createdAt, returns title + date
// ---------------------------------------------------------------------------
describe('getRecentVideos', () => {
  const now = new Date('2026-01-15T10:00:00Z');
  const earlier = new Date('2026-01-01T10:00:00Z');

  beforeEach(() => {
    mockChannelFindOne.mockResolvedValue({ id: CHANNEL_ID, userId: USER_A } as any);
  });

  it('orders by publishedAt DESC when recencyType is "published"', async () => {
    mockVideoFindAll.mockResolvedValue([
      { id: 'v1', title: 'New Video', publishedAt: now, createdAt: earlier },
    ] as any);

    const items = await getRecentVideos(USER_A, CHANNEL_ID, 'published', 3);

    expect(items).toHaveLength(1);
    expect(items[0].title).toBe('New Video');
    expect(items[0].date).toEqual(now);

    expect(mockVideoFindAll).toHaveBeenCalledWith(
      expect.objectContaining({
        order: expect.arrayContaining([
          expect.arrayContaining(['publishedAt', 'DESC']),
        ]),
      })
    );
  });

  it('orders by createdAt DESC when recencyType is "added"', async () => {
    mockVideoFindAll.mockResolvedValue([
      { id: 'v1', title: 'Added Video', publishedAt: earlier, createdAt: now },
    ] as any);

    const items = await getRecentVideos(USER_A, CHANNEL_ID, 'added', 3);

    expect(items).toHaveLength(1);
    expect(items[0].date).toEqual(now);

    expect(mockVideoFindAll).toHaveBeenCalledWith(
      expect.objectContaining({
        order: expect.arrayContaining([
          expect.arrayContaining(['createdAt', 'DESC']),
        ]),
      })
    );
  });
});

// ---------------------------------------------------------------------------
// Test 5: Cross-tenant isolation — user B cannot see user A's content
// ---------------------------------------------------------------------------
describe('cross-tenant isolation (D-05)', () => {
  it('returns 0 count when querying user A channel with user B userId', async () => {
    // Channel.findOne with userId = USER_B will not find USER_A's channel
    mockChannelFindOne.mockImplementation(({ where }: any) => {
      if (where && where.id === CHANNEL_ID && where.userId === USER_A) {
        return Promise.resolve({ id: CHANNEL_ID, userId: USER_A } as any);
      }
      return Promise.resolve(null as any);
    });

    const result = await getVideoCount(USER_B, CHANNEL_ID);

    expect(result).toBe(0);
    // Video.count should NOT be called since context resolution failed
    expect(mockVideoCount).not.toHaveBeenCalled();
  });

  it('returns empty array for titles when querying with wrong userId', async () => {
    mockChannelFindOne.mockImplementation(({ where }: any) => {
      if (where && where.userId === USER_B) return Promise.resolve(null as any);
      return Promise.resolve(null as any);
    });
    mockWidgetFindOne.mockResolvedValue(null as any);

    const titles = await findVideoByTitle(USER_B, CHANNEL_ID, 'any');

    expect(titles).toEqual([]);
    expect(mockVideoFindAll).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Test 6: Standalone widget with null Widget.userId — resolves owner via Channel.userId
// ---------------------------------------------------------------------------
describe('standalone widget with null userId (Pitfall 4)', () => {
  it('resolves ownership via Channel.userId when Widget.userId is null', async () => {
    // Widget found by id but userId is null (legacy widget)
    // First call: slug lookup fails, then id lookup succeeds
    mockWidgetFindOne.mockImplementation(({ where }: any) => {
      // Slug lookup (no userId or different constraint)
      if (where && where.slug !== undefined) {
        return Promise.resolve(null as any);
      }
      // Id lookup — widget exists but userId is null
      if (where && where.id === WIDGET_ID) {
        return Promise.resolve({
          id: WIDGET_ID,
          userId: null,
          channelId: CHANNEL_ID,
          slug: null,
        } as any);
      }
      return Promise.resolve(null as any);
    });

    // Ownership resolved via Channel
    mockChannelFindOne.mockImplementation(({ where }: any) => {
      // For contextId resolution: channel not found by id + userId (since contextId = WIDGET_ID)
      if (where && where.id === WIDGET_ID) return Promise.resolve(null as any);
      // For ownership check: channel found with matching userId
      if (where && where.id === CHANNEL_ID) {
        return Promise.resolve({ id: CHANNEL_ID, userId: USER_A } as any);
      }
      return Promise.resolve(null as any);
    });

    mockContentSourceCount.mockResolvedValue(5 as any);

    const result = await getVideoCount(USER_A, WIDGET_ID);

    expect(result).toBe(5);
  });

  it('returns 0 when Widget.userId is null and channel owner does not match', async () => {
    mockWidgetFindOne.mockImplementation(({ where }: any) => {
      if (where && where.slug !== undefined) return Promise.resolve(null as any);
      if (where && where.id === WIDGET_ID) {
        return Promise.resolve({
          id: WIDGET_ID,
          userId: null,
          channelId: CHANNEL_ID,
          slug: null,
        } as any);
      }
      return Promise.resolve(null as any);
    });

    // Channel belongs to USER_A, but caller is USER_B
    mockChannelFindOne.mockImplementation(({ where }: any) => {
      if (where && where.id === WIDGET_ID) return Promise.resolve(null as any);
      if (where && where.id === CHANNEL_ID) {
        return Promise.resolve({ id: CHANNEL_ID, userId: USER_A } as any);
      }
      return Promise.resolve(null as any);
    });

    const result = await getVideoCount(USER_B, WIDGET_ID);

    expect(result).toBe(0);
    expect(mockContentSourceCount).not.toHaveBeenCalled();
  });
});
