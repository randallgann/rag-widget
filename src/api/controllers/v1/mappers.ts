import { Request } from 'express';
import Channel from '../../../db/models/Channel';
import Video from '../../../db/models/Video';
import { problems } from '../../middlewares/problemDetails';
import { decodeCursor, CursorPayload } from '../../../utils/cursor';

/** OpenAPI Channel.status */
export type V1ChannelStatus = 'pending' | 'indexing' | 'ready' | 'error';

/** OpenAPI SourceStatus */
export type V1SourceStatus = 'queued' | 'ingesting' | 'indexing' | 'ready' | 'error';

export const SOURCE_TYPES = ['video', 'document', 'website'] as const;
export const SOURCE_STATUSES: V1SourceStatus[] = ['queued', 'ingesting', 'indexing', 'ready', 'error'];

export function mapChannelStatus(channel: Channel): V1ChannelStatus {
  if (channel.kernelStatus === 'failed' || channel.qdrantCollectionStatus === 'failed') {
    return 'error';
  }
  if (channel.qdrantCollectionStatus === 'created') {
    return 'ready';
  }
  if (channel.qdrantCollectionStatus === 'creating' || channel.kernelStatus === 'creating') {
    return 'indexing';
  }
  return 'pending';
}

export function mapChannel(channel: Channel, videoCount: number): Record<string, unknown> {
  return {
    id: channel.id,
    title: channel.name,
    status: mapChannelStatus(channel),
    source_count: videoCount,
    source_counts: {
      video: videoCount,
      document: 0, // reserved (DM1)
      website: 0   // reserved (DM1)
    },
    created_at: channel.createdAt.toISOString(),
    last_sync: channel.lastVideoRefresh ? channel.lastVideoRefresh.toISOString() : null
  };
}

/** videos.processing_status -> OpenAPI SourceStatus ('indexing' never occurs for videos) */
const VIDEO_STATUS_MAP: Record<Video['processingStatus'], V1SourceStatus> = {
  pending: 'queued',
  processing: 'ingesting',
  completed: 'ready',
  failed: 'error'
};

/** OpenAPI SourceStatus -> videos.processing_status (null = no video ever has it) */
export const SOURCE_STATUS_TO_VIDEO_STATUS: Record<V1SourceStatus, Video['processingStatus'] | null> = {
  queued: 'pending',
  ingesting: 'processing',
  indexing: null,
  ready: 'completed',
  error: 'failed'
};

export function mapVideoSource(video: Video): Record<string, unknown> {
  const status = VIDEO_STATUS_MAP[video.processingStatus] || 'queued';
  const progress = Math.max(0, Math.min(100, Math.round(video.processingProgress || 0)));
  return {
    id: video.id,
    channel_id: video.channelId,
    type: 'video',
    title: video.title,
    status,
    progress_percent: status === 'ready' ? 100 : progress,
    created_at: video.createdAt.toISOString(),
    processed_at: status === 'ready' && video.processingLastUpdated
      ? new Date(video.processingLastUpdated).toISOString()
      : null,
    error: status === 'error' ? (video.processingError || 'Processing failed') : null,
    youtube_video_id: video.youtubeId,
    url: `https://www.youtube.com/watch?v=${video.youtubeId}`,
    ...(video.durationSeconds != null && { duration_seconds: video.durationSeconds })
  };
}

export interface PaginationParams {
  limit: number;
  cursor: CursorPayload | null;
}

/**
 * Parse and validate `limit` and `cursor` query params (G4).
 * Throws 400 problem details on invalid input.
 */
export function parsePagination(req: Request): PaginationParams {
  let limit = 25;
  if (req.query.limit !== undefined) {
    limit = Number(req.query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw problems.badRequest('limit must be an integer between 1 and 100.', [
        { field: 'limit', message: 'must be an integer between 1 and 100' }
      ]);
    }
  }

  let cursor: CursorPayload | null = null;
  if (req.query.cursor !== undefined) {
    cursor = decodeCursor(String(req.query.cursor));
    if (!cursor) {
      throw problems.badRequest('cursor is not a valid pagination cursor.', [
        { field: 'cursor', message: 'invalid cursor' }
      ]);
    }
  }

  return { limit, cursor };
}
