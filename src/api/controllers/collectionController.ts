import { Request, Response, NextFunction } from 'express';
import { Op, fn, col } from 'sequelize';
import { AppError } from '../middlewares/errorHandler';
import { userService } from '../../services/userService';
import Channel from '../../db/models/Channel';
import IngestJob from '../../db/models/IngestJob';
import TokenTransaction from '../../db/models/TokenTransaction';
import { videoCountsByChannel } from './v1/v1ChannelController';
import { microsToUsdString } from '../../services/pricing/pricingService';
import { logger } from '../../config/logger';

/**
 * The flat-fee row v1QueryService.chargeFlatFee writes for each charged collection query.
 * token_transactions has no channel_id, so this description is the only link (issue #14 §2.3).
 */
const QUERY_DESCRIPTION_PREFIX = 'v1 collection query ';

interface CollectionIngest {
  status: string;
  videosAccepted: number;
  videosCompleted: number;
  videosFailed: number;
  jobCount: number;
  updatedAt: Date;
}

interface JobRollup {
  latest: IngestJob;
  jobCount: number;
  priceMicros: number;
  creditedMicros: number;
}

/** Charged query count per collection id: exact description match, never LIKE. */
async function chargedQueryCounts(userId: string, collectionIds: string[]): Promise<Map<string, number>> {
  if (collectionIds.length === 0) {
    return new Map();
  }
  const rows = await TokenTransaction.findAll({
    attributes: ['description', [fn('COUNT', col('id')), 'count']],
    where: {
      userId,
      transactionType: 'consumption',
      ingestJobId: null,
      description: { [Op.in]: collectionIds.map(id => `${QUERY_DESCRIPTION_PREFIX}${id}`) }
    },
    group: ['description'],
    raw: true
  }) as unknown as Array<{ description: string; count: string }>;
  return new Map(rows.map(row => [
    row.description.slice(QUERY_DESCRIPTION_PREFIX.length),
    parseInt(row.count, 10) || 0
  ]));
}

/** Jobs grouped per collection: the newest job plus money summed across all of them. */
async function jobRollups(collectionIds: string[]): Promise<Map<string, JobRollup>> {
  const rollups = new Map<string, JobRollup>();
  if (collectionIds.length === 0) {
    return rollups;
  }
  const jobs = await IngestJob.findAll({
    where: { channelId: { [Op.in]: collectionIds } },
    order: [['createdAt', 'DESC']]
  });
  for (const job of jobs) {
    const price = Number(job.priceUsdMicros) || 0;
    const credited = Number(job.creditedUsdMicros) || 0;
    const rollup = rollups.get(job.channelId);
    if (rollup) {
      rollup.jobCount += 1;
      rollup.priceMicros += price;
      rollup.creditedMicros += credited;
    } else {
      // jobs arrive newest first, so the first one seen is the latest
      rollups.set(job.channelId, { latest: job, jobCount: 1, priceMicros: price, creditedMicros: credited });
    }
  }
  return rollups;
}

/**
 * Get the API collections (channels rows with kind = 'collection') of the authenticated user
 * @route GET /api/collections
 */
export const getUserCollections = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }

    const user = await userService.getUserByAuth0Id(req.user.userId);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    const collections = await Channel.findAll({
      where: { userId: user.id, kind: 'collection' },
      order: [['createdAt', 'DESC']]
    });

    const ids = collections.map(c => c.id);
    const [sources, jobs, queries] = await Promise.all([
      videoCountsByChannel(ids),
      jobRollups(ids),
      chargedQueryCounts(user.id, ids)
    ]);

    const formatted = collections.map(collection => {
      const rollup = jobs.get(collection.id);
      const ingest: CollectionIngest | null = rollup
        ? {
          status: rollup.latest.status,
          videosAccepted: rollup.latest.videosAccepted,
          videosCompleted: rollup.latest.videosCompleted,
          videosFailed: rollup.latest.videosFailed,
          jobCount: rollup.jobCount,
          updatedAt: rollup.latest.updatedAt
        }
        : null;
      const price = rollup?.priceMicros ?? 0;
      const credited = rollup?.creditedMicros ?? 0;
      return {
        id: collection.id,
        title: collection.name,
        createdAt: collection.createdAt,
        sourcesCount: sources.get(collection.id) ?? 0,
        ingest,
        price_usd: microsToUsdString(price),
        price_usd_micros: price,
        credited_usd: microsToUsdString(credited),
        credited_usd_micros: credited,
        queryCount: queries.get(collection.id) ?? 0
      };
    });

    return res.status(200).json({
      status: 'success',
      data: { collections: formatted }
    });
  } catch (error) {
    logger.error('Get user collections error:', error);
    next(error);
  }
};
