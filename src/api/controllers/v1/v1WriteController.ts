import { Request, Response, NextFunction } from 'express';
import Channel from '../../../db/models/Channel';
import ApiKeyChannel from '../../../db/models/ApiKeyChannel';
import { authorizeChannelAccess, requireScope } from '../../../services/programmaticApiKey/authorization';
import { programmaticApiKeyService } from '../../../services/programmaticApiKey/programmaticApiKeyService';
import { v1IngestionService } from '../../../services/v1/v1IngestionService';
import { problems, ProblemFieldError } from '../../middlewares/problemDetails';
import { mapChannel, mapVideoSource, SOURCE_TYPES } from './mappers';
import { logger } from '../../../config/logger';
import {
  computeChannelRefForCreation,
  ensureKnowledgeContext,
  collectionName,
} from '../../../services/context/knowledgeContextResolver';
import sequelize from '../../../config/db';
import { parseYouTubeUrl } from '../../../services/youtube/urlResolver';
import { isSynthesizedPrincipal, type ProgrammaticPrincipal } from '../../../types/programmaticApi';

const MAX_TITLE_LENGTH = 255;

/** Stamp the key's last use. A synthesized principal (R1, F13) has no key row to stamp. */
function recordUsageQuietly(principal: ProgrammaticPrincipal, ip?: string): void {
  if (isSynthesizedPrincipal(principal)) return;
  programmaticApiKeyService.recordUsage(principal.keyId, ip).catch(err => {
    logger.warn(`Failed to record key usage: ${err.message}`);
  });
}

export function validateCreateChannelBody(body: unknown): { title: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const errors: ProblemFieldError[] = [];

  if (typeof b.title !== 'string' || b.title.trim().length === 0) {
    errors.push({ field: 'title', message: 'title is required' });
  } else if (b.title.trim().length > MAX_TITLE_LENGTH) {
    errors.push({ field: 'title', message: `title must be at most ${MAX_TITLE_LENGTH} characters` });
  }

  if (errors.length > 0) {
    throw problems.badRequest('Request body failed validation.', errors);
  }
  return { title: (b.title as string).trim() };
}

interface CreateVideoSourceBody {
  type: 'video';
  youtube_video_id: string;
}

function validateCreateSourceBody(body: unknown): CreateVideoSourceBody {
  const b = (body ?? {}) as Record<string, unknown>;

  if (typeof b.type !== 'string' || !(SOURCE_TYPES as readonly string[]).includes(b.type)) {
    throw problems.badRequest('Request body failed validation.', [
      { field: 'type', message: `type must be one of: ${SOURCE_TYPES.join(', ')}` }
    ]);
  }

  // DM1: document and website are reserved contract surface — they parse as
  // valid types but are not processed yet.
  if (b.type !== 'video') {
    throw problems.notImplemented(
      `Source type '${b.type}' is reserved and not yet processed. Only 'video' is available.`
    );
  }

  // T1: a single video may also be given as a YouTube URL. Channel, handle and playlist
  // URLs expand into many videos and are priced, so they go through the collections API.
  if ((typeof b.youtube_video_id !== 'string' || b.youtube_video_id.length === 0) && typeof b.url === 'string') {
    const parsed = parseYouTubeUrl(b.url);
    if (parsed.kind === 'video') {
      return { type: 'video', youtube_video_id: parsed.videoId };
    }
    throw problems.badRequest(
      parsed.kind === 'invalid'
        ? `url is not a supported YouTube video URL (${parsed.reason}).`
        : 'channel, handle and playlist URLs are ingested through POST /v1/collections/{id}/sources.',
      [{ field: 'url', message: parsed.kind === 'invalid' ? parsed.reason : `a ${parsed.kind} URL is not a single video` }]
    );
  }

  if (typeof b.youtube_video_id !== 'string' || b.youtube_video_id.length === 0) {
    throw problems.badRequest('Request body failed validation.', [
      { field: 'youtube_video_id', message: 'youtube_video_id (or url) is required for type video' }
    ]);
  }

  return { type: 'video', youtube_video_id: b.youtube_video_id };
}

/**
 * POST /v1/channels (scope: write) — create an empty channel owned by the
 * key's owner (User-as-tenant, B4). Unlike the dashboard flow this does NOT
 * import a YouTube channel's catalog; it creates a bare Source container per
 * the /v1 contract. For allowlist-scoped keys the new channel is added to
 * the creating key's allowlist — otherwise the key could create a channel
 * it can never see or ingest into.
 */
export const createChannel = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const principal = req.principal!;
    requireScope(principal, 'write');
    const { title } = validateCreateChannelBody(req.body);

    // KC-17: the channel row, its knowledge_contexts registry row, the FK, and the key's
    // allowlist entry all commit together — or none of them do. A /v1-created channel with a
    // NULL FK would fail the KC-19 invariant, and an allowlist entry for a rolled-back channel
    // would grant a key access to a row that does not exist.
    //
    // A /v1 channel is always folderless (no folderId), so computeChannelRefForCreation yields
    // `contextId = channel.id` (D-04 / F-03) with ZERO folder queries. No /v1 contract change:
    // the response body is still mapChannel(channel, 0).
    const channel = await sequelize.transaction(async (t) => {
      const created = await Channel.create({
        name: title,
        userId: principal.ownerUserId,
        status: 'active',
        channelType: 'public',
        config: { createdVia: 'v1', totalProcessed: 0, processingStatus: 'idle' }
      }, { transaction: t });

      const ref = await computeChannelRefForCreation(created, t);
      const kc = await ensureKnowledgeContext(
        { userId: ref.userId, contextId: ref.contextId, origin: 'channel', displayName: created.name },
        t,
      );

      await created.update({
        contextId: ref.contextId,
        qdrantCollectionName: collectionName(ref, 'default'),
        knowledgeContextId: kc.id,
      }, { transaction: t });

      if (!principal.allChannels && !isSynthesizedPrincipal(principal)) {
        await ApiKeyChannel.create(
          { apiKeyId: principal.keyId, channelId: created.id },
          { transaction: t },
        );
      }

      return created;
    });

    if (!principal.allChannels) {
      // Only after the commit — never mutate in-memory principal state a rollback could orphan.
      principal.allowedChannelIds.push(channel.id);
    }

    recordUsageQuietly(principal, req.ip);
    res.status(201).json(mapChannel(channel, 0));
  } catch (error) {
    next(error);
  }
};

/**
 * POST /v1/channels/{channelId}/sources (scope: write) — add a source and
 * begin background ingestion via the existing video pipeline. Charged at the
 * ingest rate since Issue #34 P3 (402 when the balance is short). Returns 202
 * with the Source in `queued` state; progress surfaces asynchronously on
 * GET /v1/sources/{sourceId}. Reserved types (document, website) -> 501.
 */
export const addSource = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const principal = req.principal!;
    const channel = await authorizeChannelAccess(principal, req.params.channelId, 'write');
    const body = validateCreateSourceBody(req.body);

    const video = await v1IngestionService.addVideoSource(principal, channel, body.youtube_video_id);

    recordUsageQuietly(principal, req.ip);
    res.status(202).json(mapVideoSource(video));
  } catch (error) {
    next(error);
  }
};
