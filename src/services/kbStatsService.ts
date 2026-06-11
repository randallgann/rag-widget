import { Op } from 'sequelize';
import Video from '../db/models/Video';
import Channel from '../db/models/Channel';
import Widget from '../db/models/Widget';
import ContentSource from '../db/models/ContentSource';
import Folder from '../db/models/Folder';
import { logger } from '../config/logger';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ChannelScope {
  kind: 'channel';
  channelIds: string[];
}

interface WidgetScope {
  kind: 'widget';
  widgetIds: string[];
}

type ResolvedScope = ChannelScope | WidgetScope | null;

export interface RecentVideoItem {
  title: string;
  date: Date;
}

// ---------------------------------------------------------------------------
// Private: contextId resolution chain (RESEARCH Finding 6, Pitfall 2, Pitfall 4)
//
// contextId may be: folder.slug, channel.id, widget.slug, or widget.id
// Every branch MUST include userId constraint to prevent cross-tenant leaks (D-05, T-20-05)
// ---------------------------------------------------------------------------

async function resolveContext(userId: string, contextId: string): Promise<ResolvedScope> {
  // Step 1: Try Folder.findOne({ slug: contextId }) — folders are userId-scoped
  const folder = await Folder.findOne({ where: { slug: contextId, userId } });
  if (folder) {
    const channels = await Channel.findAll({ where: { folderId: folder.id, userId } });
    if (channels.length > 0) {
      return { kind: 'channel', channelIds: channels.map((c) => c.id) };
    }
    // Folder found but no channels — return empty channel scope (zero results)
    return { kind: 'channel', channelIds: [] };
  }

  // Step 2: Try Channel.findOne({ id: contextId, userId }) — direct channel UUID
  const channel = await Channel.findOne({ where: { id: contextId, userId } });
  if (channel) {
    return { kind: 'channel', channelIds: [channel.id] };
  }

  // Step 3: Try Widget.findOne({ slug: contextId, userId })
  const widgetBySlug = await Widget.findOne({ where: { slug: contextId, userId } });
  if (widgetBySlug) {
    return { kind: 'widget', widgetIds: [widgetBySlug.id] };
  }

  // Step 4: Try Widget.findOne({ id: contextId }) — standalone widget; userId may be null (Pitfall 4)
  const widgetById = await Widget.findOne({ where: { id: contextId } });
  if (widgetById) {
    // Security: resolve and verify ownership (T-20-06)
    const widgetUserId = await resolveWidgetOwner(widgetById);
    if (widgetUserId !== userId) {
      logger.warn('kbStatsService: contextId widget ownership mismatch', {
        contextId,
        resolvedOwner: widgetUserId,
        requestedUserId: userId,
      });
      return null;
    }
    return { kind: 'widget', widgetIds: [widgetById.id] };
  }

  return null;
}

/**
 * Resolve the effective userId for a Widget row.
 * When Widget.userId is null (legacy channel-backed widget), look up via Channel.userId.
 * When no channel either, try ContentSource.userId as a fallback.
 */
async function resolveWidgetOwner(widget: Widget): Promise<string | null> {
  if (widget.userId) {
    return widget.userId;
  }

  // Fallback via channelId → Channel.userId
  if (widget.channelId) {
    const ownerChannel = await Channel.findOne({ where: { id: widget.channelId } });
    if (ownerChannel) {
      return ownerChannel.userId;
    }
  }

  // Fallback via ContentSource.userId
  const sampleSource = await ContentSource.findAll({
    where: { widgetId: widget.id },
    attributes: ['userId'],
    limit: 1,
  });
  if (sampleSource.length > 0) {
    return sampleSource[0].userId;
  }

  return null;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Returns the number of videos (channel scope) or content sources (widget scope)
 * available for the given (userId, contextId) pair.
 * Returns 0 when the contextId cannot be resolved or the userId does not match.
 */
export async function getVideoCount(userId: string, contextId: string): Promise<number> {
  try {
    const scope = await resolveContext(userId, contextId);
    if (!scope) {
      return 0;
    }

    if (scope.kind === 'channel') {
      if (scope.channelIds.length === 0) return 0;
      const count = await Video.count({ where: { channelId: scope.channelIds } });
      return typeof count === 'number' ? count : 0;
    }

    // widget scope
    if (scope.widgetIds.length === 0) return 0;
    const count = await ContentSource.count({ where: { widgetId: scope.widgetIds } });
    return typeof count === 'number' ? count : 0;
  } catch (error: any) {
    logger.error('kbStatsService.getVideoCount error:', error);
    return 0;
  }
}

/**
 * Case-insensitive substring title match (D-10).
 * Uses Sequelize Op.iLike parameterized — NEVER raw sequelize.query() with interpolation.
 * Returns matched title strings; returns empty array (not error) when none match.
 */
export async function findVideoByTitle(
  userId: string,
  contextId: string,
  titleQuery: string,
  limit = 20
): Promise<string[]> {
  try {
    const scope = await resolveContext(userId, contextId);
    if (!scope) {
      return [];
    }

    const titles: string[] = [];

    if (scope.kind === 'channel') {
      if (scope.channelIds.length === 0) return [];

      const videos = await Video.findAll({
        where: {
          channelId: scope.channelIds,
          title: { [Op.iLike]: `%${titleQuery}%` },
        },
        attributes: ['id', 'title', 'publishedAt', 'createdAt'],
        limit,
      });
      titles.push(...videos.map((v) => v.title).filter(Boolean));
    } else {
      // widget scope — search ContentSource.title
      if (scope.widgetIds.length === 0) return [];

      const sources = await ContentSource.findAll({
        where: {
          widgetId: scope.widgetIds,
          title: { [Op.iLike]: `%${titleQuery}%` },
        },
        attributes: ['id', 'title', 'createdAt'],
        limit,
      });
      titles.push(...sources.map((s) => s.title).filter(Boolean));
    }

    return titles;
  } catch (error: any) {
    logger.error('kbStatsService.findVideoByTitle error:', error);
    return [];
  }
}

/**
 * Returns recent videos/content ordered by recencyType (D-11):
 *   'published' → Video.publishedAt DESC (most recently published)
 *   'added'     → Video.createdAt DESC (most recently added to library)
 *
 * Each item carries { title, date } where date is the relevant timestamp.
 */
export async function getRecentVideos(
  userId: string,
  contextId: string,
  recencyType: 'published' | 'added' = 'published',
  limit = 3
): Promise<RecentVideoItem[]> {
  try {
    const scope = await resolveContext(userId, contextId);
    if (!scope) {
      return [];
    }

    const dateField = recencyType === 'added' ? 'createdAt' : 'publishedAt';

    if (scope.kind === 'channel') {
      if (scope.channelIds.length === 0) return [];

      const videos = await Video.findAll({
        where: { channelId: scope.channelIds },
        attributes: ['id', 'title', 'publishedAt', 'createdAt'],
        order: [[dateField, 'DESC']],
        limit,
      });

      return videos.map((v) => ({
        title: v.title,
        date: dateField === 'publishedAt' ? (v.publishedAt ?? v.createdAt) : v.createdAt,
      }));
    }

    // widget scope — use ContentSource.createdAt for both recency types
    if (scope.widgetIds.length === 0) return [];

    const sources = await ContentSource.findAll({
      where: { widgetId: scope.widgetIds },
      attributes: ['id', 'title', 'createdAt'],
      order: [['createdAt', 'DESC']],
      limit,
    });

    return sources.map((s) => ({
      title: s.title,
      date: s.createdAt,
    }));
  } catch (error: any) {
    logger.error('kbStatsService.getRecentVideos error:', error);
    return [];
  }
}
