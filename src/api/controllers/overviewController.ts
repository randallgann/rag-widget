import { Request, Response, NextFunction } from 'express';
import { Op } from 'sequelize';
import { AppError } from '../middlewares/errorHandler';
import { logger } from '../../config/logger';
import { userService } from '../../services/userService';
import Channel from '../../db/models/Channel';
import Widget from '../../db/models/Widget';
import Video from '../../db/models/Video';
import ContentSource from '../../db/models/ContentSource';
import KnowledgeContext from '../../db/models/KnowledgeContext';

/**
 * GET /api/overview (KC-20) — the unified ownership surface.
 *
 * 1. THIS ENDPOINT IS A **READER** OF THE IDENTITY MIGRATIONS 013/014 MATERIALIZED. It reads
 *    `channels.context_id` and `channels.knowledge_context_id` as STORED values. It never calls the
 *    knowledge-context resolver and never joins the folders table (D-05). Migrations 013/014 exist
 *    precisely so that read paths stop re-deriving identity: a re-derivation here would let a folder
 *    rename make this UI disagree with the live Qdrant collections — the exact leak KC-1..KC-3 closed.
 *    A channel whose identity is NULL (a row the backfill could not reach) reports `null` and warns.
 *    IT NEVER DERIVES A VALUE. Repairing such rows is the KC-19 checker's job, not this endpoint's.
 *
 * 2. COUNTS (the spec's example cannot settle this; the decision is here so plans 02/03 consume the
 *    same contract): `counts.widgets` is ALL widgets the user owns — channel-bound AND standalone —
 *    and therefore agrees with the F-04-fixed `dashboardController.widgetCount`.
 *    `counts.standaloneWidgets` is the `channelId === null` subset of that same set.
 *
 * 3. `origin` and `displayName` on knowledge_contexts are PROVENANCE and COSMETICS respectively.
 *    Routing/naming is NEVER branched on either. `displayName` is used here only as a label, falling
 *    back to the channel's own name when the registry row has none.
 *
 * `contexts[]` carries ONE ENTRY PER CHANNEL. Two channels sharing one knowledge_contexts row yield
 * two entries with the same `knowledgeContextId` — correct and intended; they are NOT de-duplicated.
 */
export const getOverview = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const user = await userService.getUserByAuth0Id(req.user.userId);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    const channels = await Channel.findAll({
      where: { userId: user.id },
      order: [['createdAt', 'ASC']]
    });

    const channelIds = channels.map(channel => channel.id);

    // The SAME ownership rule as the three F-04 sites (KC-20). Not a third variant.
    const widgets = await Widget.findAll({
      where: { [Op.or]: [{ userId: user.id }, { channelId: channelIds }] },
      order: [['createdAt', 'ASC']]
    });

    // Plain findAll + an in-TS join, not an `include` — the registry row is a lookup, not a graph walk.
    const knowledgeContexts = await KnowledgeContext.findAll({
      where: { userId: user.id }
    });
    const contextsById = new Map(knowledgeContexts.map(kc => [kc.id, kc]));

    const videoCounts = await Promise.all(
      channels.map(channel => Video.count({ where: { channelId: channel.id } }))
    );

    const standalone = widgets.filter(widget => widget.channelId == null);
    const contentSourceCounts = await Promise.all(
      standalone.map(widget => ContentSource.count({ where: { widgetId: widget.id } }))
    );

    const contexts = channels.map((channel, index) => {
      // A NULL identity means the 013/014 backfill missed this row. Report it; do not paper over it.
      if (channel.contextId == null || channel.knowledgeContextId == null) {
        logger.warn('overview: channel has unmaterialized knowledge-context identity', {
          channelId: channel.id
        });
      }

      const registryRow = channel.knowledgeContextId
        ? contextsById.get(channel.knowledgeContextId)
        : undefined;

      return {
        knowledgeContextId: channel.knowledgeContextId ?? null,
        contextId: channel.contextId ?? null,
        displayName: registryRow?.displayName ?? channel.name,
        channel: {
          id: channel.id,
          name: channel.name,
          videoCount: videoCounts[index],
          status: channel.status
        },
        widgets: widgets
          .filter(widget => widget.channelId === channel.id)
          .map(widget => ({
            id: widget.id,
            name: widget.name,
            type: 'channel-based',
            status: widget.status
          }))
      };
    });

    const standaloneWidgets = standalone.map((widget, index) => ({
      id: widget.id,
      name: widget.name,
      slug: widget.slug,
      contentSourceCount: contentSourceCounts[index]
    }));

    const counts = {
      channels: channels.length,
      widgets: widgets.length,              // ALL owned widgets — see (2) in the header.
      standaloneWidgets: standalone.length,
      videos: videoCounts.reduce((sum, n) => sum + n, 0)
    };

    return res.status(200).json({
      status: 'success',
      data: {
        contexts,
        standaloneWidgets,
        counts
      }
    });
  } catch (error) {
    logger.error('Get overview error:', error);
    next(error);
  }
};
