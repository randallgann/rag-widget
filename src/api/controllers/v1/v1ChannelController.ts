import { Request, Response, NextFunction } from 'express';
import { Op, fn, col } from 'sequelize';
import Channel from '../../../db/models/Channel';
import Video from '../../../db/models/Video';
import { authorizeChannelAccess, requireScope } from '../../../services/programmaticApiKey/authorization';
import { problems } from '../../middlewares/problemDetails';
import { encodeCursor } from '../../../utils/cursor';
import {
  mapChannel,
  mapVideoSource,
  parsePagination,
  SOURCE_TYPES,
  SOURCE_STATUSES,
  SOURCE_STATUS_TO_VIDEO_STATUS,
  V1SourceStatus
} from './mappers';

/** Keyset condition for ORDER BY created_at DESC, id DESC */
const keysetBefore = (cursor: { createdAt: string; id: string }) => ({
  [Op.or]: [
    { createdAt: { [Op.lt]: new Date(cursor.createdAt) } },
    {
      createdAt: new Date(cursor.createdAt),
      id: { [Op.lt]: cursor.id }
    }
  ]
});

const emptyPage = (res: Response): void => {
  res.json({ data: [], pagination: { next_cursor: null, has_more: false } });
};

export async function videoCountsByChannel(channelIds: string[]): Promise<Map<string, number>> {
  if (channelIds.length === 0) {
    return new Map();
  }
  const rows = await Video.findAll({
    attributes: ['channelId', [fn('COUNT', col('id')), 'count']],
    where: { channelId: { [Op.in]: channelIds } },
    group: ['channel_id'],
    raw: true
  }) as unknown as Array<{ channelId: string; count: string }>;
  return new Map(rows.map(row => [row.channelId, parseInt(row.count, 10)]));
}

/**
 * A keyset-paginated list of the channels rows of one kind the calling key can see
 * (scope: read). GET /v1/channels lists kind='channel' and GET /v1/collections lists
 * kind='collection' (T1 ruling 2), so a collection never appears as a channel.
 */
export const listChannelsOfKind = (
  kind: 'channel' | 'collection',
  map: (channel: Channel, videoCount: number) => Record<string, unknown>
) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    const principal = req.principal!;
    requireScope(principal, 'read');
    const { limit, cursor } = parsePagination(req);

    if (!principal.allChannels && principal.allowedChannelIds.length === 0) {
      return emptyPage(res);
    }

    const where: Record<string | symbol, unknown> = { userId: principal.ownerUserId, kind };
    if (!principal.allChannels) {
      where.id = { [Op.in]: principal.allowedChannelIds };
    }
    if (cursor) {
      Object.assign(where, keysetBefore(cursor));
    }

    const channels = await Channel.findAll({
      where,
      order: [['createdAt', 'DESC'], ['id', 'DESC']],
      limit: limit + 1
    });

    const hasMore = channels.length > limit;
    const page = channels.slice(0, limit);
    const counts = await videoCountsByChannel(page.map(c => c.id));

    const last = page[page.length - 1];
    res.json({
      data: page.map(channel => map(channel, counts.get(channel.id) || 0)),
      pagination: {
        next_cursor: hasMore && last
          ? encodeCursor({ createdAt: last.createdAt.toISOString(), id: last.id })
          : null,
        has_more: hasMore
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /v1/channels — channels the calling key is scoped to (scope: read). Plain
 * channels only; collections are listed by GET /v1/collections.
 */
export const listChannels = listChannelsOfKind('channel', mapChannel);

/**
 * GET /v1/channels/{channelId} (scope: read). Not filtered by kind: a collection id
 * still resolves here (T1 ruling 2, contract unchanged).
 */
export const getChannel = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const principal = req.principal!;
    const channel = await authorizeChannelAccess(principal, req.params.channelId, 'read');
    const counts = await videoCountsByChannel([channel.id]);
    res.json(mapChannel(channel, counts.get(channel.id) || 0));
  } catch (error) {
    next(error);
  }
};

/**
 * GET /v1/channels/{channelId}/sources (scope: read).
 * Video sources today; `document` and `website` are reserved (DM1) and
 * filter to an empty page.
 */
export const listChannelSources = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const principal = req.principal!;
    const channel = await authorizeChannelAccess(principal, req.params.channelId, 'read');
    const { limit, cursor } = parsePagination(req);

    const typeFilter = req.query.type !== undefined ? String(req.query.type) : undefined;
    if (typeFilter !== undefined && !(SOURCE_TYPES as readonly string[]).includes(typeFilter)) {
      throw problems.badRequest(`type must be one of: ${SOURCE_TYPES.join(', ')}.`, [
        { field: 'type', message: `must be one of: ${SOURCE_TYPES.join(', ')}` }
      ]);
    }

    const statusFilter = req.query.status !== undefined ? String(req.query.status) as V1SourceStatus : undefined;
    if (statusFilter !== undefined && !SOURCE_STATUSES.includes(statusFilter)) {
      throw problems.badRequest(`status must be one of: ${SOURCE_STATUSES.join(', ')}.`, [
        { field: 'status', message: `must be one of: ${SOURCE_STATUSES.join(', ')}` }
      ]);
    }

    // Reserved source types have no rows yet
    if (typeFilter && typeFilter !== 'video') {
      return emptyPage(res);
    }

    const where: Record<string | symbol, unknown> = { channelId: channel.id };
    if (statusFilter) {
      const videoStatus = SOURCE_STATUS_TO_VIDEO_STATUS[statusFilter];
      if (!videoStatus) {
        // 'indexing' never occurs for video sources
        return emptyPage(res);
      }
      where.processingStatus = videoStatus;
    }
    if (cursor) {
      Object.assign(where, keysetBefore(cursor));
    }

    const videos = await Video.findAll({
      where,
      order: [['createdAt', 'DESC'], ['id', 'DESC']],
      limit: limit + 1
    });

    const hasMore = videos.length > limit;
    const page = videos.slice(0, limit);
    const last = page[page.length - 1];

    res.json({
      data: page.map(mapVideoSource),
      pagination: {
        next_cursor: hasMore && last
          ? encodeCursor({ createdAt: last.createdAt.toISOString(), id: last.id })
          : null,
        has_more: hasMore
      }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /v1/sources/{sourceId} (scope: read).
 */
export const getSource = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const principal = req.principal!;
    requireScope(principal, 'read');

    let video: Video | null = null;
    try {
      video = await Video.findByPk(req.params.sourceId);
    } catch (_error) {
      // Malformed UUIDs make Postgres throw on the cast — treat as not found
      video = null;
    }

    if (!video) {
      throw problems.notFound(`Source '${req.params.sourceId}' does not exist.`);
    }

    try {
      await authorizeChannelAccess(principal, video.channelId, 'read');
    } catch (error) {
      // A source in a foreign channel must be indistinguishable from a
      // nonexistent one; allowlist denials stay 403
      if (error instanceof Error && (error as { status?: number }).status === 404) {
        throw problems.notFound(`Source '${req.params.sourceId}' does not exist.`);
      }
      throw error;
    }

    res.json(mapVideoSource(video));
  } catch (error) {
    next(error);
  }
};
